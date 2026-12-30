import { Effect } from 'effect';
import { and, asc, desc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import { lesson_categories, text_lesson_words, text_lessons } from '~/db/schema';
import {
  hasDictCandidates,
  type FocusLessonContext,
  type LessonCandidates,
  type LessonContext
} from '~/agents/lesson_focus';
import type { WordCrossLessonMatch } from '~/agents/word_creator/schemas';
import { dbRun, type DbTransaction } from '~/effect/database';
import {
  compactFindWordsResponse,
  DictClient,
  formatCompactCandidatesForPrompt
} from '~/effect/dict';
import { NotFoundError, type DictError } from '~/effect/errors';
import { reportSwallowedEffect } from '~/effect/posthog_error';

const lessonNotFound = () =>
  NotFoundError.make({ resource: 'text_lesson', message: 'Lesson not found' });

const lessonColumns = {
  id: text_lessons.id,
  uuid: text_lessons.uuid,
  text: text_lessons.text,
  text_key: text_lessons.text_key,
  lang_id: text_lessons.lang_id,
  base_word_script_id: text_lessons.base_word_script_id,
  category_id: text_lessons.category_id,
  category_name: lesson_categories.name,
  revision: text_lessons.revision
};

/** Which lesson a chat is about: for titles and links, without its words. */
export const findLessonSummary = Effect.fn('agents.find_lesson_summary')(function* (
  lessonId: number
) {
  const [lesson] = yield* dbRun('agents.find_lesson_summary', (client) =>
    client
      .select(lessonColumns)
      .from(text_lessons)
      .leftJoin(lesson_categories, eq(lesson_categories.id, text_lessons.category_id))
      .where(eq(text_lessons.id, lessonId))
      .limit(1)
  );
  if (!lesson) return yield* Effect.fail(lessonNotFound());
  return lesson;
});

/** Lessons with their words, as the agent and the proposal card read them; missing ids are left out. */
export const getLessonsForAgent = Effect.fn('agents.get_lessons')(function* (
  ids: readonly number[]
) {
  if (ids.length === 0) return [];
  const [lessons, words] = yield* Effect.all(
    [
      dbRun('agents.get_lessons', (client) =>
        client
          .select(lessonColumns)
          .from(text_lessons)
          .leftJoin(lesson_categories, eq(lesson_categories.id, text_lessons.category_id))
          .where(inArray(text_lessons.id, [...ids]))
      ),
      dbRun('agents.get_lesson_words', (client) =>
        client
          .select({
            lesson_id: text_lesson_words.text_lesson_id,
            id: text_lesson_words.id,
            word: text_lesson_words.word,
            text_en: text_lesson_words.text_en,
            image_id: text_lesson_words.image_id,
            audio_id: text_lesson_words.audio_id
          })
          .from(text_lesson_words)
          .where(inArray(text_lesson_words.text_lesson_id, [...ids]))
          .orderBy(asc(text_lesson_words.order), asc(text_lesson_words.id))
      )
    ],
    { concurrency: 'unbounded' }
  );
  return lessons.map((lesson) => ({
    ...lesson,
    existing_words: words
      .filter((word) => word.lesson_id === lesson.id)
      .map(({ lesson_id: _lesson, image_id, audio_id, ...word }) => ({
        ...word,
        has_image: image_id !== null,
        has_audio: audio_id !== null
      }))
  }));
});

export const getLessonForAgent = Effect.fn('agents.get_lesson')(function* (lessonId: number) {
  const [lesson] = yield* getLessonsForAgent([lessonId]);
  if (!lesson) return yield* Effect.fail(lessonNotFound());
  return lesson;
});

/** Words per lesson from the dictionary; the prompt shows about 100 characters of each. */
export const DICT_CANDIDATES_LIMIT = 30;

type Prefetched = LessonCandidates & Pick<FocusLessonContext, 'prefetched_candidates'>;
const NO_CANDIDATES: Prefetched = {};

/** Not worth a report: the admin has to set the key, or the akṣara is not one it can search. */
const isExpected = (error: DictError) =>
  error.reason === 'NOT_CONFIGURED' || error.reason === 'TOOL_ERROR';

/**
 * The dictionary's words for a lesson's akṣara (kept in Redis for a day, so later turns read the
 * same block). Never fails: without the dictionary the agent is told why, and can say so.
 */
export const prefetchLessonCandidates = Effect.fn('agents.prefetch_lesson_candidates')(function* (
  lesson: Pick<LessonContext, 'text' | 'lang_id'>
) {
  if (!hasDictCandidates(lesson)) return NO_CANDIDATES;
  const dict = yield* DictClient;
  return yield* dict
    .findWordsByAkshara({
      q: lesson.text,
      mode: 'prefer_prefix',
      limit: DICT_CANDIDATES_LIMIT,
      with_nominative: true
    })
    .pipe(
      Effect.map((response): Prefetched => ({
        prefetched_candidates: response,
        prefetched_candidates_text: formatCompactCandidatesForPrompt(
          compactFindWordsResponse(response)
        )
      })),
      Effect.catch((error) =>
        (isExpected(error)
          ? Effect.void
          : reportSwallowedEffect(error, 'agents.prefetch_lesson_candidates')
        ).pipe(Effect.as<Prefetched>({ prefetch_error: error.message }))
      )
    );
});

/** A focused chat's lesson, its words now and the dictionary's candidates. */
export const loadFocusLesson = Effect.fn('agents.load_focus_lesson')(function* (lessonId: number) {
  const { id, text, lang_id, base_word_script_id, category_name, revision, existing_words } =
    yield* getLessonForAgent(lessonId);
  const context: FocusLessonContext = {
    id,
    text,
    lang_id,
    base_word_script_id,
    category_name,
    revision,
    existing_words,
    ...(yield* prefetchLessonCandidates({ text, lang_id }))
  };
  return context;
});

// ---------------------------------------------------------------- the same word in other lessons

type CrossLessonWord = WordCrossLessonMatch & { word: string };

/**
 * Rows of the language's lessons having one of these words, newest first: of the other lessons
 * than `lessonId`, or of every lesson without it.
 */
export const selectCrossLessonWords = (
  client: DbTransaction,
  input: { langId: number; lessonId?: number; words: readonly string[] }
) =>
  client
    .select({
      lesson_id: text_lessons.id,
      lesson_text: text_lessons.text,
      word_id: text_lesson_words.id,
      word: text_lesson_words.word,
      text_en: text_lesson_words.text_en,
      image_id: text_lesson_words.image_id,
      audio_id: text_lesson_words.audio_id
    })
    .from(text_lesson_words)
    .innerJoin(text_lessons, eq(text_lessons.id, text_lesson_words.text_lesson_id))
    .where(
      and(
        eq(text_lessons.lang_id, input.langId),
        input.lessonId === undefined ? undefined : ne(text_lessons.id, input.lessonId),
        // both spellings: SQL `normalize()` needs a UTF8 database, which a local one may not be
        inArray(text_lesson_words.word, [
          ...new Set(input.words.flatMap((word) => [word.normalize('NFC'), word.normalize('NFD')]))
        ])
      )
    )
    .orderBy(desc(text_lesson_words.id));

const meaningKey = (text_en: string) => text_en.trim().toLowerCase();

/**
 * The same word elsewhere, preferring one with the same meaning (a picture is drawn of the
 * meaning), then one with media. Its image and audio are each the first available in that order, so
 * the card shows exactly what applying would reuse.
 */
export function crossLessonMatch(
  rows: readonly CrossLessonWord[],
  wanted: { word: string; text_en: string }
): WordCrossLessonMatch | null {
  const word = wanted.word.normalize('NFC');
  const rank = (row: CrossLessonWord) =>
    (meaningKey(row.text_en) === meaningKey(wanted.text_en) ? 4 : 0) +
    (row.image_id === null ? 0 : 2) +
    (row.audio_id === null ? 0 : 1);
  const same = rows
    .filter((row) => row.word.normalize('NFC') === word)
    .sort((a, b) => rank(b) - rank(a));
  const [best] = same;
  if (!best) return null;
  return {
    lesson_id: best.lesson_id,
    lesson_text: best.lesson_text,
    word_id: best.word_id,
    text_en: best.text_en,
    image_id: same.find((row) => row.image_id !== null)?.image_id ?? null,
    audio_id: same.find((row) => row.audio_id !== null)?.audio_id ?? null
  };
}

/** `crossLessonMatch` of each word found elsewhere, by NFC word. */
export const findCrossLessonMatches = Effect.fn('agents.cross_lesson_matches')(function* (
  lesson: Pick<LessonContext, 'id' | 'lang_id'>,
  words: readonly { word: string; text_en: string }[]
) {
  const wanted = words
    .map(({ word, text_en }) => ({ word: word.trim().normalize('NFC'), text_en }))
    .filter(({ word }) => word !== '');
  const matches = new Map<string, WordCrossLessonMatch>();
  if (wanted.length === 0) return matches;
  const rows = yield* dbRun('agents.cross_lesson_matches', (client) =>
    selectCrossLessonWords(client, {
      langId: lesson.lang_id,
      lessonId: lesson.id,
      words: wanted.map(({ word }) => word)
    })
  );
  for (const item of wanted) {
    const match = crossLessonMatch(rows, item);
    if (match) matches.set(item.word, match);
  }
  return matches;
});

// ---------------------------------------------------------------- picker

const escapeLike = (text: string) => text.replace(/[\\%_]/g, '\\$&');

/** Lessons for the Start Chat picker and `@` mentions, in lesson order (an exact text first). */
export const listLessonsForPicker = Effect.fn('agents.list_lessons_for_picker')(function* (input: {
  /** Part of the lesson's text or key (`kA`), of its category's name, or its id */
  search?: string;
  langId?: number;
  categoryId?: number;
  limit?: number;
}) {
  const search = input.search?.trim().normalize('NFC') ?? '';
  const pattern = `%${escapeLike(search)}%`;
  return yield* dbRun('agents.list_lessons_for_picker', (client) => {
    const wordCount = client.$count(
      text_lesson_words,
      eq(text_lesson_words.text_lesson_id, text_lessons.id)
    );
    return client
      .select({
        id: text_lessons.id,
        text: text_lessons.text,
        text_key: text_lessons.text_key,
        lang_id: text_lessons.lang_id,
        base_word_script_id: text_lessons.base_word_script_id,
        category_id: text_lessons.category_id,
        category_name: lesson_categories.name,
        order: text_lessons.order,
        word_count: wordCount
      })
      .from(text_lessons)
      .leftJoin(lesson_categories, eq(lesson_categories.id, text_lessons.category_id))
      .where(
        and(
          input.langId === undefined ? undefined : eq(text_lessons.lang_id, input.langId),
          input.categoryId === undefined
            ? undefined
            : eq(text_lessons.category_id, input.categoryId),
          search === ''
            ? undefined
            : or(
                ilike(text_lessons.text, pattern),
                ilike(text_lessons.text_key, pattern),
                ilike(lesson_categories.name, pattern),
                eq(sql`${text_lessons.id}::text`, search.replace(/^#/, ''))
              )
        )
      )
      .orderBy(
        desc(sql`${text_lessons.text} = ${search} or ${text_lessons.text_key} = ${search}`),
        asc(text_lessons.lang_id),
        asc(lesson_categories.order),
        asc(text_lessons.order),
        asc(text_lessons.id)
      )
      .limit(input.limit ?? 50);
  });
});
