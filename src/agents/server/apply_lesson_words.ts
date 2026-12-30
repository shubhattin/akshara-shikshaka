import { Effect } from 'effect';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import { agent_chats, text_lesson_words, text_lessons } from '~/db/schema';
import { dbTransaction, type DbTransaction } from '~/effect/database';
import { BadRequestError, ConflictError, NotFoundError } from '~/effect/errors';
import { CACHE, invalidateAndRefreshCache } from '~/util/cache.server/cache_loaders';
import { LESSON_WORD_MEANING_MAX_LENGTH } from '~/util/lesson_word_limits';
import { recordChatLessonApplied } from './chat_lessons';
import { crossLessonMatch, selectCrossLessonWords } from './lessons';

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

type NewWord = { word: string; text_en: string };
type SavedWord = {
  id: number;
  word: string;
  order: number;
  image_id: number | null;
  audio_id: number | null;
};
type WordToSave = Omit<AppliedLessonWord, 'id'> & { id: number | null };

const nfc = (word: string) => word.trim().normalize('NFC');

const prepareWords = Effect.fn('agents.prepare_lesson_words')(function* (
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
  words: readonly NewWord[],
  existing: readonly SavedWord[],
  mode: 'append' | 'replace'
): WordToSave[] {
  const added = (word: NewWord, order: number): WordToSave => ({
    ...word,
    id: null,
    order,
    image_id: null,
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
    return {
      ...added(word, index + 1),
      id: row.id,
      // a word saved twice in the lesson keeps whichever media either had
      image_id: same.find(({ image_id }) => image_id !== null)?.image_id ?? null,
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

/**
 * Save the words an admin picked from a proposal to the lesson: all of it or nothing. The lesson is
 * locked meanwhile (like the editor's save, `updateTextLesson`), so the two never interleave.
 */
export const applyLessonWords = Effect.fn('agents.apply_lesson_words')(function* (
  input: ApplyLessonWordsInput
) {
  const { lessonId, mode = 'append', expectedRevision, chatId } = input;
  const words = yield* prepareWords(input.words);

  const outcome = yield* dbTransaction('agents.apply_lesson_words', async (tx) => {
    const [lesson] = await tx
      .select({
        id: text_lessons.id,
        lang_id: text_lessons.lang_id,
        revision: text_lessons.revision
      })
      .from(text_lessons)
      .where(eq(text_lessons.id, lessonId))
      .for('update');
    if (!lesson) return { ok: false as const, reason: 'not_found' as const };
    if (expectedRevision !== undefined && lesson.revision !== expectedRevision) {
      return { ok: false as const, reason: 'conflict' as const };
    }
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
    if (chat && chat.agent_kind !== 'word_creator') {
      return { ok: false as const, reason: 'wrong_agent_kind' as const };
    }
    if (chat && chat.focus_lesson_id !== null && chat.focus_lesson_id !== lessonId) {
      return { ok: false as const, reason: 'other_lesson' as const };
    }

    const existing = await tx
      .select({
        id: text_lesson_words.id,
        word: text_lesson_words.word,
        order: text_lesson_words.order,
        image_id: text_lesson_words.image_id,
        audio_id: text_lesson_words.audio_id
      })
      .from(text_lesson_words)
      .where(eq(text_lesson_words.text_lesson_id, lessonId))
      .orderBy(asc(text_lesson_words.order), asc(text_lesson_words.id));

    const bare = planWords(words, existing, mode);
    const planned =
      (input.reuseCrossLessonMedia ?? true) ? await withReusedMedia(tx, lesson, bare) : bare;
    const kept = new Set(planned.flatMap(({ id }) => id ?? []));
    const removedIds =
      mode === 'replace' ? existing.flatMap(({ id }) => (kept.has(id) ? [] : [id])) : [];
    const saved = await saveWords(tx, lessonId, planned, removedIds);

    // nothing to add (every word is there already) leaves the lesson as it is
    let { revision } = lesson;
    if (planned.length > 0 || removedIds.length > 0) {
      // `updated_at` is set by the column's `$onUpdate`
      const [updated] = await tx
        .update(text_lessons)
        .set({ revision: sql`${text_lessons.revision} + 1` })
        .where(eq(text_lessons.id, lessonId))
        .returning({ revision: text_lessons.revision });
      revision = updated!.revision;
    }
    if (chat) await recordChatLessonApplied(tx, { chatId: chat.id, lessonId });
    const plannedWords = new Set(planned.map(({ word }) => word));
    return {
      ok: true as const,
      revision,
      saved,
      removed_count: removedIds.length,
      skipped_words: words.map(({ word }) => word).filter((word) => !plannedWords.has(word))
    };
  });

  if (!outcome.ok) {
    switch (outcome.reason) {
      case 'not_found':
        return yield* Effect.fail(
          NotFoundError.make({ resource: 'text_lesson', message: 'Lesson not found' })
        );
      case 'wrong_agent_kind':
        return yield* Effect.fail(
          BadRequestError.make({ message: 'Only Word Creator chats can apply lesson words' })
        );
      case 'other_lesson':
        return yield* Effect.fail(
          BadRequestError.make({ message: 'This chat works on another lesson' })
        );
      case 'conflict':
        return yield* Effect.fail(
          ConflictError.make({
            message:
              'Lesson was modified elsewhere (e.g. in the editor or another tab). Reload to see the latest words before applying.'
          })
        );
    }
  }

  yield* invalidateAndRefreshCache({
    cache: CACHE.lessons.text_lesson_info,
    params: { lesson_id: lessonId }
  });

  const { saved, ...rest } = outcome;
  return {
    applied: true as const,
    lesson_id: lessonId,
    /** Pass as `expectedRevision` of the next save */
    revision: rest.revision,
    added_count: saved.filter(({ status }) => status === 'added').length,
    /** Words the lesson had that `replace` dropped */
    removed_count: rest.removed_count,
    /** Already in the lesson, so not added again (append) */
    skipped_words: rest.skipped_words,
    /** Images and audios copied from other lessons */
    reused_media_count: saved.reduce(
      (sum, word) => sum + Number(word.reused_image) + Number(word.reused_audio),
      0
    ),
    /** The words written, in lesson order */
    words: saved
  };
});
