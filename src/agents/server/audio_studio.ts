import { Effect } from 'effect';
import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { PROJECT_S3_ALIAS } from '~/constants';
import {
  audio_assets,
  image_assets,
  lesson_categories,
  text_lesson_words,
  text_lessons
} from '~/db/schema';
import { dbRun, dbTransaction, type DbTransaction } from '~/effect/database';
import { BadRequestError, ConflictError, NotFoundError } from '~/effect/errors';
import { reportSwallowedEffect } from '~/effect/posthog_error';
import { ObjectStorage, type AudioUploadFormat } from '~/effect/storage';
import { get_lang_from_id, lang_list_obj } from '~/state/lang_list';
import { lockLesson, refreshLessonCache } from './apply_lesson_words';
import { carryProposalsOver } from './image_jobs';
import { selectCrossLessonWords } from './lessons';

/**
 * The audio of lessons: what each varṇa and word has, and putting recordings on them. Every write
 * locks its lessons first (several in id order) and bumps their revision, like any other save.
 * Whatever saves or discards an uploaded file locks its key before anything else.
 */

// ---------------------------------------------------------------- files and descriptions

const TEXT_KEY_MAX_LENGTH = 48;

/** A fresh key of an audio file, readable but only of characters that are safe in one. */
export function buildAudioS3Key<F extends AudioUploadFormat | 'opus'>(
  input: { text_key: string; lang_id?: number | null },
  format: F
) {
  const safeKey =
    input.text_key.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, TEXT_KEY_MAX_LENGTH) || 'audio';
  // typed as always found, but the id comes from the browser
  const lang: string | undefined = input.lang_id ? get_lang_from_id(input.lang_id) : undefined;
  const langPart = lang ? `${lang}_` : '';
  return `${PROJECT_S3_ALIAS}/audio_assets/${safeKey}_${langPart}${crypto.randomUUID()}.${format}` as const;
}

export const buildRecordedAudioS3Key = (input: {
  text_key: string;
  lang_id?: number | null;
  format: AudioUploadFormat;
}) => buildAudioS3Key(input, input.format);

const audio_s3_key_pattern = new RegExp(
  `^${PROJECT_S3_ALIAS}/audio_assets/[a-zA-Z0-9._-]+\\.(webm|wav|m4a|ogg|opus)$`
);

/** Refuses a key (sent back by the browser) that is not one of an audio file. */
export const assertValidAudioS3Key = (s3_key: string) =>
  audio_s3_key_pattern.test(s3_key) && !s3_key.includes('..')
    ? Effect.void
    : Effect.fail(BadRequestError.make({ message: 'Not a key of an audio file' }));

/** `audio_assets.description` is a `varchar(150)`. */
export const AUDIO_DESCRIPTION_MAX_LENGTH = 150;

/** "text (key)", cut to what the column takes. */
export const buildAudioDescription = (input: { text: string; text_key: string }): string =>
  Array.from(`${input.text.trim()} (${input.text_key.trim()})`)
    .slice(0, AUDIO_DESCRIPTION_MAX_LENGTH)
    .join('');

/**
 * Lock an uploaded file until the transaction ends, so that saving and discarding it take turns.
 * Always the first lock taken (before lessons, in id order), so two requests cannot deadlock.
 */
export async function lockAudioKey(tx: DbTransaction, s3Key: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${s3Key}))`);
}

const findAudioByKey = (client: DbTransaction, s3_key: string) =>
  client
    .select({ id: audio_assets.id })
    .from(audio_assets)
    .where(eq(audio_assets.s3_key, s3_key))
    .limit(1);

/**
 * Record an uploaded file, its key locked, as an audio; null when it is recorded already (a request
 * sent twice).
 */
export async function insertRecordedAudio(
  tx: DbTransaction,
  values: { s3_key: string; description: string; lang_id?: number | null }
) {
  const [saved] = await findAudioByKey(tx, values.s3_key);
  if (saved) return null;
  const [audio] = await tx
    .insert(audio_assets)
    .values({ ...values, type: 'recorded' })
    .returning({ id: audio_assets.id });
  if (!audio) throw new Error('Insert returned no row');
  return audio;
}

export const recordingSavedAlready = () =>
  ConflictError.make({ message: 'This recording is saved already' });

/**
 * Delete an uploaded recording that could not be saved. Best-effort, and only when no audio has
 * the file: the key comes from the browser, and a repeated or half-failed request may name a
 * recording that is in use, or that another request is saving right now: that one is waited for.
 * When it cannot be told, the file stays.
 */
export const discardRecording = Effect.fn('audio_studio.discard_recording')(
  function* (s3_key: string) {
    const [saved] = yield* dbTransaction('audio_studio.find_by_key', async (tx) => {
      await lockAudioKey(tx, s3_key);
      return findAudioByKey(tx, s3_key);
    });
    if (saved) return;
    const storage = yield* ObjectStorage;
    yield* storage.deleteAssetFile(s3_key);
  },
  (effect, s3_key) =>
    effect.pipe(
      Effect.catch((error) =>
        reportSwallowedEffect(error, 'audio_studio.discard_recording', { s3_key })
      )
    )
);

// ---------------------------------------------------------------- overview

type AudioType = (typeof audio_assets.$inferSelect)['type'];

export type AudioStudioItem = {
  /** `lesson:<lesson_id>` or `word:<word_id>` */
  key: string;
  kind: 'lesson' | 'word';
  lesson_id: number;
  lesson_text: string;
  lesson_text_key: string;
  lesson_revision: number;
  lang_id: number;
  base_word_script_id: number;
  category_id: number | null;
  category_name: string | null;
  word_id: number | null;
  /** The lesson's varṇa, or the word */
  text: string;
  /** The word's meaning; null for a varṇa */
  text_en: string | null;
  /** The word's picture */
  image_s3_key: string | null;
  audio_id: number | null;
  audio_s3_key: string | null;
  audio_type: AudioType | null;
  audio_description: string | null;
  audio_updated_at: Date | null;
};

const audioColumns = {
  audio_id: audio_assets.id,
  audio_s3_key: audio_assets.s3_key,
  audio_type: audio_assets.type,
  audio_description: audio_assets.description,
  audio_updated_at: audio_assets.updated_at
};

/** Varṇas and words of each language that has lessons, by the audio they have. */
const loadLanguageCounts = Effect.fn('audio_studio.languages')(function* () {
  const columns = { lang_id: text_lessons.lang_id, audio_type: audio_assets.type, count: count() };
  const counted = yield* Effect.all(
    [
      dbRun('audio_studio.count_lessons', (client) =>
        client
          .select(columns)
          .from(text_lessons)
          .leftJoin(audio_assets, eq(audio_assets.id, text_lessons.audio_id))
          .groupBy(text_lessons.lang_id, audio_assets.type)
      ),
      dbRun('audio_studio.count_words', (client) =>
        client
          .select(columns)
          .from(text_lesson_words)
          .innerJoin(text_lessons, eq(text_lessons.id, text_lesson_words.text_lesson_id))
          .leftJoin(audio_assets, eq(audio_assets.id, text_lesson_words.audio_id))
          .groupBy(text_lessons.lang_id, audio_assets.type)
      )
    ],
    { concurrency: 'unbounded' }
  );
  const languages = new Map<
    number,
    {
      lang_id: number;
      total_items: number;
      missing_count: number;
      recorded_count: number;
      ai_count: number;
    }
  >();
  for (const { lang_id, audio_type, count: items } of counted.flat()) {
    const language = languages.get(lang_id) ?? {
      lang_id,
      total_items: 0,
      missing_count: 0,
      recorded_count: 0,
      ai_count: 0
    };
    language.total_items += items;
    if (audio_type === null) language.missing_count += items;
    else if (audio_type === 'recorded') language.recorded_count += items;
    else language.ai_count += items;
    languages.set(lang_id, language);
  }
  return [...languages.values()].sort((a, b) => a.lang_id - b.lang_id);
});

const loadStudioRows = Effect.fn('audio_studio.rows')(function* (langId: number) {
  const [lessons, words] = yield* Effect.all(
    [
      dbRun('audio_studio.lessons', (client) =>
        client
          .select({
            lesson_id: text_lessons.id,
            lesson_text: text_lessons.text,
            lesson_text_key: text_lessons.text_key,
            lesson_revision: text_lessons.revision,
            lang_id: text_lessons.lang_id,
            base_word_script_id: text_lessons.base_word_script_id,
            category_id: lesson_categories.id,
            category_name: lesson_categories.name,
            category_order: lesson_categories.order,
            ...audioColumns
          })
          .from(text_lessons)
          .leftJoin(lesson_categories, eq(lesson_categories.id, text_lessons.category_id))
          .leftJoin(audio_assets, eq(audio_assets.id, text_lessons.audio_id))
          .where(eq(text_lessons.lang_id, langId))
          .orderBy(
            sql`${lesson_categories.order} asc nulls last`,
            // categories of the same order do not interleave
            sql`${lesson_categories.id} asc nulls last`,
            sql`${text_lessons.order} asc nulls last`,
            asc(text_lessons.id)
          )
      ),
      dbRun('audio_studio.words', (client) =>
        client
          .select({
            lesson_id: text_lesson_words.text_lesson_id,
            word_id: text_lesson_words.id,
            text: text_lesson_words.word,
            text_en: text_lesson_words.text_en,
            image_s3_key: image_assets.s3_key,
            ...audioColumns
          })
          .from(text_lesson_words)
          .innerJoin(text_lessons, eq(text_lessons.id, text_lesson_words.text_lesson_id))
          .leftJoin(audio_assets, eq(audio_assets.id, text_lesson_words.audio_id))
          .leftJoin(image_assets, eq(image_assets.id, text_lesson_words.image_id))
          .where(eq(text_lessons.lang_id, langId))
          .orderBy(asc(text_lesson_words.order), asc(text_lesson_words.id))
      )
    ],
    { concurrency: 'unbounded' }
  );
  return { lessons, words };
});

type StudioCategory = {
  /** null: lessons without a category */
  id: number | null;
  name: string;
  order: number | null;
  total: number;
  missing: number;
  recorded: number;
  ai: number;
};

/** Everything that can have an audio in one language, in lesson order: each varṇa, then its words. */
export const getAudioStudioOverview = Effect.fn('audio_studio.overview')(function* (input?: {
  lang_id?: number;
}) {
  const languages = yield* loadLanguageCounts();
  const byDefault =
    languages.find(({ lang_id }) => lang_id === lang_list_obj.Sanskrit) ?? languages[0];
  const lang_id = input?.lang_id ?? byDefault?.lang_id ?? lang_list_obj.Sanskrit;
  const { lessons, words } = yield* loadStudioRows(lang_id);

  const wordsByLesson = new Map<number, typeof words>();
  for (const word of words) {
    const ofLesson = wordsByLesson.get(word.lesson_id);
    if (ofLesson) ofLesson.push(word);
    else wordsByLesson.set(word.lesson_id, [word]);
  }
  const categories = new Map<number | null, StudioCategory>();
  const items: AudioStudioItem[] = [];
  for (const { category_order, ...lesson } of lessons) {
    const category = categories.get(lesson.category_id) ?? {
      id: lesson.category_id,
      name: lesson.category_name ?? 'Uncategorized',
      order: category_order,
      total: 0,
      missing: 0,
      recorded: 0,
      ai: 0
    };
    categories.set(lesson.category_id, category);
    const ofLesson: AudioStudioItem[] = [
      {
        ...lesson,
        key: `lesson:${lesson.lesson_id}`,
        kind: 'lesson',
        word_id: null,
        text: lesson.lesson_text,
        text_en: null,
        image_s3_key: null
      },
      ...(wordsByLesson.get(lesson.lesson_id) ?? []).map((word) => ({
        ...lesson,
        ...word,
        key: `word:${word.word_id}`,
        kind: 'word' as const
      }))
    ];
    for (const { audio_type } of ofLesson) {
      category.total += 1;
      if (audio_type === null) category.missing += 1;
      else if (audio_type === 'recorded') category.recorded += 1;
      else category.ai += 1;
    }
    items.push(...ofLesson);
  }
  return { lang_id, languages, categories: [...categories.values()], items };
});

// ---------------------------------------------------------------- putting audio on a varṇa or word

export const audio_target_schema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('lesson'), lesson_id: z.int().positive() }),
  z.object({
    kind: z.literal('word'),
    word_id: z.int().positive(),
    lesson_id: z.int().positive()
  })
]);
export type AudioTarget = z.infer<typeof audio_target_schema>;

export const attach_recorded_audio_schema = z.object({
  target: audio_target_schema,
  s3_key: z.string().min(1).max(300),
  text: z.string().trim().min(1).max(150),
  text_key: z.string().trim().min(1).max(150),
  /** The audio always takes its lesson's language */
  lang_id: z.int().positive().nullable().optional(),
  /** For words: also put it on the same word in the language where it has no audio (default) */
  reuse_same_word: z.boolean().optional()
});

export const attach_existing_audio_schema = z.object({
  target: audio_target_schema,
  /** An `audio_assets.id`, or null to take the audio off */
  audio_id: z.int().positive().nullable()
});

const lessonMissing = () =>
  NotFoundError.make({ resource: 'text_lesson', message: 'Lesson not found' });
const wordMissing = () =>
  NotFoundError.make({ resource: 'text_lesson_word', message: 'Word not found in this lesson' });

type WordTarget = Extract<AudioTarget, { kind: 'word' }>;

async function findTargetWord(tx: DbTransaction, target: WordTarget) {
  const [word] = await tx
    .select({
      id: text_lesson_words.id,
      word: text_lesson_words.word,
      lang_id: text_lessons.lang_id
    })
    .from(text_lesson_words)
    .innerJoin(text_lessons, eq(text_lessons.id, text_lesson_words.text_lesson_id))
    .where(
      and(
        eq(text_lesson_words.id, target.word_id),
        eq(text_lesson_words.text_lesson_id, target.lesson_id)
      )
    );
  return word;
}

type FoundWord = NonNullable<Awaited<ReturnType<typeof findTargetWord>>>;

/** The same word in the language's lessons, the target's too, where it has no audio. */
async function findUnvoicedSameWords(tx: DbTransaction, word: FoundWord) {
  const rows = await selectCrossLessonWords(tx, {
    langId: word.lang_id,
    words: [word.word.trim()]
  });
  return rows.filter((row) => row.audio_id === null && row.word_id !== word.id);
}

/** Lock lessons until the transaction ends, in id order: two such saves never wait on each other. */
const lockLessonsInOrder = (tx: DbTransaction, lessonIds: ReadonlySet<number>) =>
  tx
    .select({ id: text_lessons.id, lang_id: text_lessons.lang_id })
    .from(text_lessons)
    .where(
      inArray(
        text_lessons.id,
        [...lessonIds].sort((a, b) => a - b)
      )
    )
    .orderBy(asc(text_lessons.id))
    .for('update');

/**
 * Save a locked lesson whose audio changed: its new revision (and own audio, if given). Its words
 * stay the same, so proposals made for the revision before still fit it.
 */
async function bumpLesson(
  tx: DbTransaction,
  lessonId: number,
  own: { audio_id?: number | null } = {}
) {
  const [lesson] = await tx
    .update(text_lessons)
    .set({ ...own, revision: sql`${text_lessons.revision} + 1` })
    .where(eq(text_lessons.id, lessonId))
    .returning({ revision: text_lessons.revision });
  if (!lesson) throw new Error(`Locked lesson ${lessonId} is gone`);
  await carryProposalsOver(tx, { lessonId, revision: lesson.revision });
  return lesson.revision;
}

type RecordedAudioInput = z.infer<typeof attach_recorded_audio_schema>;

/** The target and the words like it, with all their lessons locked. */
async function lockRecordingTargets(
  tx: DbTransaction,
  { target, reuse_same_word = true }: Pick<RecordedAudioInput, 'target' | 'reuse_same_word'>
) {
  const lessonIds = new Set([target.lesson_id]);
  if (target.kind === 'word' && reuse_same_word) {
    const word = await findTargetWord(tx, target);
    if (!word) return { ok: false as const, error: wordMissing() };
    for (const { lesson_id } of await findUnvoicedSameWords(tx, word)) lessonIds.add(lesson_id);
  }
  const locked = await lockLessonsInOrder(tx, lessonIds);
  const lesson = locked.find(({ id }) => id === target.lesson_id);
  if (!lesson) return { ok: false as const, error: lessonMissing() };
  if (target.kind === 'lesson') return { ok: true as const, lesson, word: null, sameWords: [] };

  // read again: until the lessons were locked, their words could still change
  const word = await findTargetWord(tx, target);
  if (!word) return { ok: false as const, error: wordMissing() };
  const lockedIds = new Set(locked.map(({ id }) => id));
  const sameWords = reuse_same_word
    ? (await findUnvoicedSameWords(tx, word)).filter(({ lesson_id }) => lockedIds.has(lesson_id))
    : [];
  return { ok: true as const, lesson, word, sameWords };
}

/** Save an uploaded recording and put it on a varṇa or word: all of it, or the file goes too. */
export const attachRecordedAudio = Effect.fn('audio_studio.attach_recorded')(function* (
  input: RecordedAudioInput
) {
  const { s3_key } = input;
  // before anything may delete the file: other files are not ours to touch
  yield* assertValidAudioS3Key(s3_key);
  const description = buildAudioDescription(input);

  const save = dbTransaction('audio_studio.attach_recorded', async (tx) => {
    await lockAudioKey(tx, s3_key);
    const targets = await lockRecordingTargets(tx, input);
    if (!targets.ok) return targets;
    const { lesson, word, sameWords } = targets;
    const audio = await insertRecordedAudio(tx, { s3_key, description, lang_id: lesson.lang_id });
    if (!audio) return { ok: false as const, error: recordingSavedAlready() };

    if (word) {
      const wordIds = [word.id, ...sameWords.map(({ word_id }) => word_id)];
      await tx
        .update(text_lesson_words)
        .set({ audio_id: audio.id })
        .where(inArray(text_lesson_words.id, wordIds));
    }
    const revision = await bumpLesson(tx, lesson.id, word ? {} : { audio_id: audio.id });
    const otherLessonIds = new Set(sameWords.map(({ lesson_id }) => lesson_id));
    otherLessonIds.delete(lesson.id);
    for (const lessonId of otherLessonIds) await bumpLesson(tx, lessonId);
    return {
      ok: true as const,
      lessonIds: [lesson.id, ...otherLessonIds],
      result: {
        audio_id: audio.id,
        s3_key,
        description,
        type: 'recorded' as const,
        lesson_id: lesson.id,
        revision,
        /** Other words that got it too */
        also_attached_count: sameWords.length
      }
    };
  });
  const saved = yield* save.pipe(
    Effect.flatMap((outcome) =>
      outcome.ok ? Effect.succeed(outcome) : Effect.fail(outcome.error)
    ),
    Effect.tapError(() => discardRecording(s3_key))
  );
  yield* Effect.forEach(saved.lessonIds, refreshLessonCache, { concurrency: 4, discard: true });
  return saved.result;
});

/** Put an audio of the library on a varṇa or word, or take its audio off. */
export const attachExistingAudio = Effect.fn('audio_studio.attach_existing')(function* (
  input: z.infer<typeof attach_existing_audio_schema>
) {
  const { target, audio_id } = input;
  const outcome = yield* dbTransaction('audio_studio.attach_existing', async (tx) => {
    if (audio_id !== null) {
      // Locked before the lesson, the order deleting an audio takes them in; it cannot be deleted
      // until this is saved.
      const [audio] = await tx
        .select({ id: audio_assets.id })
        .from(audio_assets)
        .where(eq(audio_assets.id, audio_id))
        .for('key share');
      if (!audio) {
        return {
          ok: false as const,
          error: NotFoundError.make({ resource: 'audio_asset', message: 'Audio not found' })
        };
      }
    }
    const lesson = await lockLesson(tx, target.lesson_id);
    if (!lesson) return { ok: false as const, error: lessonMissing() };
    if (target.kind === 'word') {
      const [word] = await tx
        .update(text_lesson_words)
        .set({ audio_id })
        .where(
          and(
            eq(text_lesson_words.id, target.word_id),
            eq(text_lesson_words.text_lesson_id, lesson.id)
          )
        )
        .returning({ id: text_lesson_words.id });
      if (!word) return { ok: false as const, error: wordMissing() };
    }
    const revision = await bumpLesson(tx, lesson.id, target.kind === 'lesson' ? { audio_id } : {});
    return { ok: true as const, revision };
  });
  if (!outcome.ok) return yield* Effect.fail(outcome.error);
  yield* refreshLessonCache(target.lesson_id);
  return {
    updated: true as const,
    lesson_id: target.lesson_id,
    revision: outcome.revision,
    audio_id
  };
});
