import { Effect } from 'effect';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import { agent_chats, text_lesson_words, text_lessons } from '~/db/schema';
import { dbTransaction, type DbTransaction } from '~/effect/database';
import { BadRequestError, ConflictError, NotFoundError } from '~/effect/errors';
import { reportSwallowedEffect } from '~/effect/posthog_error';
import { CACHE, invalidateAndRefreshCache } from '~/util/cache.server/cache_loaders';
import { LESSON_WORD_MEANING_MAX_LENGTH } from '~/util/lesson_word_limits';
import { recordChatLessonApplied } from './chat_lessons';
import { detachJobsOfDeletedWords } from './image_jobs';
import { crossLessonMatch, selectCrossLessonWords } from './lessons';
import { settleWordBatchItemsOnSave } from './word_batch_settle';

export type ApplyLessonWordsInput = {
  lessonId: number;
  /** The words the admin picked, in the order they should have; meanings may be edited */
  words: readonly { word: string; text_en: string }[];
  /** `append` (default) keeps the lesson's words and adds the new ones; `replace` drops the rest */
  mode?: 'append' | 'replace';
  /** `text_lessons.revision` the admin saw; refused when the lesson moved on */
  expectedRevision?: number;
  /** The chat that proposed them */
  chatId?: string;
  /** Who applies them: the reviewer of the batch items this settles */
  userId?: string;
  /** Give words without an image or audio those the same word has in another lesson (default) */
  reuseCrossLessonMedia?: boolean;
};

export type AppliedLessonWord = {
  id: number;
  word: string;
  text_en: string;
  order: number;
  image_id: number | null;
  audio_id: number | null;
  /** `kept`: already in the lesson, saved again with its media (replace only) */
  status: 'added' | 'kept';
  /** The media was copied from another lesson just now */
  reused_image: boolean;
  reused_audio: boolean;
};

export type NewLessonWord = {
  word: string;
  text_en: string;
  /** A picture made for this word (a letter plaque); one the word already has is kept */
  image_id?: number | null;
};
type SavedWord = {
  id: number;
  word: string;
  order: number;
  image_id: number | null;
  audio_id: number | null;
  text_en?: string;
};
type WordToSave = Omit<AppliedLessonWord, 'id'> & { id: number | null };

const nfc = (word: string) => word.trim().normalize('NFC');

/** The words as they are saved (NFC, trimmed), in the same order; refused when one cannot be. */
export const prepareLessonWords = Effect.fn('agents.prepare_lesson_words')(function* (
  input: ApplyLessonWordsInput['words']
) {
  const words = input.map(({ word, text_en }) => ({ word: nfc(word), text_en: text_en.trim() }));
  const refuse = (message: string) => Effect.fail(BadRequestError.make({ message }));
  if (words.length === 0) return yield* refuse('Pick at least one word to apply');
  const seen = new Set<string>();
  for (const { word, text_en } of words) {
    if (word === '') return yield* refuse('A word is blank');
    if (text_en === '') return yield* refuse(`"${word}" needs an English meaning`);
    if (text_en.length > LESSON_WORD_MEANING_MAX_LENGTH) {
      return yield* refuse(
        `The English meaning of "${word}" is longer than ${LESSON_WORD_MEANING_MAX_LENGTH} characters`
      );
    }
    if (seen.has(word)) return yield* refuse(`"${word}" was sent twice`);
    seen.add(word);
  }
  return words;
});

/** The rows to write, before media of other lessons is added. */
function planWords(
  words: readonly NewLessonWord[],
  existing: readonly SavedWord[],
  mode: 'append' | 'replace',
  preserveExistingMeanings = false
): WordToSave[] {
  const added = ({ word, text_en, image_id }: NewLessonWord, order: number): WordToSave => ({
    word,
    text_en,
    id: null,
    order,
    image_id: image_id ?? null,
    audio_id: null,
    status: 'added',
    reused_image: false,
    reused_audio: false
  });
  if (mode === 'append') {
    const present = new Set(existing.map(({ word }) => nfc(word)));
    const last = Math.max(0, ...existing.map(({ order }) => order));
    return words
      .filter(({ word }) => !present.has(word))
      .map((word, index) => added(word, last + index + 1));
  }
  return words.map((word, index) => {
    const same = existing.filter((row) => nfc(row.word) === word.word);
    const [row] = same;
    if (!row) return added(word, index + 1);
    const keptMeaning =
      preserveExistingMeanings && row.text_en?.trim() ? row.text_en.trim() : word.text_en;
    return {
      ...added(word, index + 1),
      id: row.id,
      text_en: keptMeaning,
      // a word saved twice in the lesson keeps whichever media either had
      image_id: same.find(({ image_id }) => image_id !== null)?.image_id ?? word.image_id ?? null,
      audio_id: same.find(({ audio_id }) => audio_id !== null)?.audio_id ?? null,
      status: 'kept'
    };
  });
}

/** Fill missing images and audios from the same words in the language's other lessons. */
async function withReusedMedia(
  tx: DbTransaction,
  lesson: { id: number; lang_id: number },
  planned: readonly WordToSave[]
): Promise<WordToSave[]> {
  const lacking = planned.filter((word) => word.image_id === null || word.audio_id === null);
  if (lacking.length === 0) return [...planned];
  const rows = await selectCrossLessonWords(tx, {
    langId: lesson.lang_id,
    lessonId: lesson.id,
    words: lacking.map(({ word }) => word)
  });
  return planned.map((word) => {
    const match = crossLessonMatch(rows, word);
    if (!match) return word;
    const image_id = word.image_id ?? match.image_id;
    const audio_id = word.audio_id ?? match.audio_id;
    return {
      ...word,
      image_id,
      audio_id,
      reused_image: image_id !== word.image_id,
      reused_audio: audio_id !== word.audio_id
    };
  });
}

async function saveWords(
  tx: DbTransaction,
  lessonId: number,
  planned: readonly WordToSave[],
  removedIds: readonly number[]
): Promise<AppliedLessonWord[]> {
  if (removedIds.length > 0) {
    await detachJobsOfDeletedWords(tx, removedIds);
    await tx.delete(text_lesson_words).where(inArray(text_lesson_words.id, [...removedIds]));
  }
  const columns = ({ word, text_en, order, image_id, audio_id }: WordToSave) => ({
    word,
    text_en,
    order,
    image_id,
    audio_id
  });
  const idByOrder = new Map<number, number>();
  for (const word of planned) {
    if (word.id === null) continue;
    await tx.update(text_lesson_words).set(columns(word)).where(eq(text_lesson_words.id, word.id));
    idByOrder.set(word.order, word.id);
  }
  const added = planned.filter(({ id }) => id === null);
  if (added.length > 0) {
    const inserted = await tx
      .insert(text_lesson_words)
      .values(added.map((word) => ({ ...columns(word), text_lesson_id: lessonId })))
      .returning({ id: text_lesson_words.id, order: text_lesson_words.order });
    for (const { id, order } of inserted) idByOrder.set(order, id);
  }
  return planned.flatMap((word) => {
    const id = idByOrder.get(word.order);
    return id === undefined ? [] : [{ ...word, id }];
  });
}

type LockedLesson = { id: number; lang_id: number; revision: number };

/**
 * The lesson, locked until the transaction ends (like the editor's save, `updateTextLesson`), so no
 * two saves of its words interleave. Take this lock before that of any batch item.
 */
export async function lockLesson(
  tx: DbTransaction,
  lessonId: number
): Promise<LockedLesson | undefined> {
  const [lesson] = await tx
    .select({
      id: text_lessons.id,
      lang_id: text_lessons.lang_id,
      revision: text_lessons.revision
    })
    .from(text_lessons)
    .where(eq(text_lessons.id, lessonId))
    .for('update');
  return lesson;
}

/** Why the chat the words came from cannot apply them to this lesson, if it cannot. */
function chatRefusal(
  chat: Pick<typeof agent_chats.$inferSelect, 'agent_kind' | 'focus_lesson_id'>,
  lessonId: number
): string | null {
  if (chat.agent_kind !== 'word_creator') return 'Only Word Creator chats can apply lesson words';
  return chat.focus_lesson_id !== null && chat.focus_lesson_id !== lessonId
    ? 'This chat works on another lesson'
    : null;
}

/**
 * Save prepared words to a locked lesson, with everything that follows from it: its revision, the
 * chat's link and the batch items of the lesson. Refuses (writing nothing) only for the chat.
 */
export async function saveWordsToLockedLesson(
  tx: DbTransaction,
  lesson: LockedLesson,
  input: {
    words: readonly NewLessonWord[];
    mode: 'append' | 'replace';
    reuseCrossLessonMedia: boolean;
    /** Keep the lesson's existing hand-written `text_en` on kept rows in replace mode (bulk/auto accept). */
    preserveExistingMeanings?: boolean;
    chatId?: string;
    userId?: string;
    /** The word batch item the words were accepted from */
    batchItemId?: number;
  }
) {
  const { words, mode, chatId, batchItemId } = input;
  const lessonId = lesson.id;
  // a chat deleted meanwhile has nothing left to link; the words are still the admin's pick
  const [chat] =
    chatId === undefined
      ? []
      : await tx
          .select({
            id: agent_chats.id,
            agent_kind: agent_chats.agent_kind,
            focus_lesson_id: agent_chats.focus_lesson_id
          })
          .from(agent_chats)
          .where(eq(agent_chats.id, chatId))
          .limit(1);
  const refused = chat ? chatRefusal(chat, lessonId) : null;
  if (refused) return { ok: false as const, error: BadRequestError.make({ message: refused }) };

  const existing = await tx
    .select({
      id: text_lesson_words.id,
      word: text_lesson_words.word,
      order: text_lesson_words.order,
      image_id: text_lesson_words.image_id,
      audio_id: text_lesson_words.audio_id,
      text_en: text_lesson_words.text_en
    })
    .from(text_lesson_words)
    .where(eq(text_lesson_words.text_lesson_id, lessonId))
    .orderBy(asc(text_lesson_words.order), asc(text_lesson_words.id));

  const bare = planWords(words, existing, mode, input.preserveExistingMeanings ?? false);
  const planned = input.reuseCrossLessonMedia ? await withReusedMedia(tx, lesson, bare) : bare;
  const kept = new Set(planned.flatMap(({ id }) => id ?? []));
  const removedIds =
    mode === 'replace' ? existing.flatMap(({ id }) => (kept.has(id) ? [] : [id])) : [];
  const saved = await saveWords(tx, lessonId, planned, removedIds);

  // nothing to add (every word is there already) leaves the lesson as it is
  const changed = planned.length > 0 || removedIds.length > 0;
  let { revision } = lesson;
  if (changed) {
    // `updated_at` is set by the column's `$onUpdate`
    const [updated] = await tx
      .update(text_lessons)
      .set({ revision: sql`${text_lessons.revision} + 1` })
      .where(eq(text_lessons.id, lessonId))
      .returning({ revision: text_lessons.revision });
    revision = updated!.revision;
  }
  if (chat) await recordChatLessonApplied(tx, { chatId: chat.id, lessonId });
  let from: { itemId: number } | { chatId: string } | null = null;
  if (batchItemId !== undefined) from = { itemId: batchItemId };
  else if (chat) from = { chatId: chat.id };
  if (from || changed) {
    await settleWordBatchItemsOnSave(tx, {
      lessonId,
      revision,
      wordIds: saved.map(({ id }) => id),
      userId: input.userId ?? null,
      from,
      supersedeOthers: changed
    });
  }
  const plannedWords = new Set(planned.map(({ word }) => word));
  return {
    ok: true as const,
    result: {
      applied: true as const,
      lesson_id: lessonId,
      /** Pass as `expectedRevision` of the next save */
      revision,
      added_count: saved.filter(({ status }) => status === 'added').length,
      /** Words the lesson had that `replace` dropped */
      removed_count: removedIds.length,
      /** Already in the lesson, so not added again (append) */
      skipped_words: words.map(({ word }) => word).filter((word) => !plannedWords.has(word)),
      /** Images and audios copied from other lessons */
      reused_media_count: saved.reduce(
        (sum, word) => sum + Number(word.reused_image) + Number(word.reused_audio),
        0
      ),
      /** The words written, in lesson order */
      words: saved
    }
  };
}

/** After the save commits: learners read the lesson from the cache (never fail a committed save). */
export const refreshLessonCache = (lessonId: number) =>
  invalidateAndRefreshCache({
    cache: CACHE.lessons.text_lesson_info,
    params: { lesson_id: lessonId }
  }).pipe(
    Effect.catch((error) =>
      reportSwallowedEffect(error, 'lessons.cache_refresh', { lesson_id: lessonId })
    )
  );

/** Save the words an admin picked from a proposal to the lesson: all of it or nothing. */
export const applyLessonWords = Effect.fn('agents.apply_lesson_words')(function* (
  input: ApplyLessonWordsInput
) {
  const { lessonId, expectedRevision } = input;
  const words = yield* prepareLessonWords(input.words);

  const outcome = yield* dbTransaction('agents.apply_lesson_words', async (tx) => {
    const lesson = await lockLesson(tx, lessonId);
    if (!lesson) {
      return {
        ok: false as const,
        error: NotFoundError.make({ resource: 'text_lesson', message: 'Lesson not found' })
      };
    }
    if (expectedRevision !== undefined && lesson.revision !== expectedRevision) {
      return {
        ok: false as const,
        error: ConflictError.make({
          message:
            'Lesson was modified elsewhere (e.g. in the editor or another tab). Reload to see the latest words before applying.'
        })
      };
    }
    return await saveWordsToLockedLesson(tx, lesson, {
      words,
      mode: input.mode ?? 'append',
      reuseCrossLessonMedia: input.reuseCrossLessonMedia ?? true,
      chatId: input.chatId,
      userId: input.userId
    });
  });
  if (!outcome.ok) return yield* Effect.fail(outcome.error);
  yield* refreshLessonCache(lessonId);
  return outcome.result;
});
