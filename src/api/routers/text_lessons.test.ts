import { Effect, Layer } from 'effect';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import * as schema from '~/db/schema';
import { BackgroundWork } from '~/effect/background';
import { Database } from '~/effect/database';
import { RedisClient } from '~/effect/redis';
import { LESSON_WORD_MEANING_MAX_LENGTH } from '~/util/lesson_word_limits';
import {
  addTextLesson,
  deleteTextLesson,
  text_lessons_router,
  updateTextLesson
} from './text_lessons';

const LESSON_UUID = '11111111-1111-4111-8111-111111111111';

type Query = { sql: string; params: unknown[] };
/** Rows by a piece of the statement; the first piece found answers, nothing found is no rows. */
type Answers = readonly (readonly [piece: string, rows: unknown[][]])[];

const run = async <A, E>(
  effect: Effect.Effect<A, E, Database | RedisClient | BackgroundWork>,
  answers: Answers
) => {
  const queries: Query[] = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params });
      return { rows: answers.find(([piece]) => sql.includes(piece))?.[1] ?? [] };
    },
    { schema }
  );
  const query = <T>(_operation: string, body: (client: never) => T | PromiseLike<T>) =>
    // SAFETY: the proxy driver has the same Postgres query builder; only its transport differs.
    Effect.promise(async () => await body(db as never));
  const services = Layer.mergeAll(
    Layer.succeed(Database)({ run: query, transaction: query }),
    Layer.succeed(RedisClient)({
      get: () => Effect.succeed(null),
      set: () => Effect.succeed('OK'),
      del: () => Effect.succeed(0)
    }),
    // the refresh of the learners' cache is not what is tested here
    Layer.succeed(BackgroundWork)({ enqueue: () => Effect.void })
  );
  const exit = await Effect.runPromise(
    effect.pipe(
      Effect.match({
        onSuccess: (value) => ({ value, error: undefined }),
        onFailure: (error) => ({ value: undefined, error })
      }),
      Effect.provide(services)
    )
  );
  return { ...exit, queries };
};

const word = (order: number, over: { id?: number; word?: string; text_en?: string } = {}) => ({
  word: `w${order}`,
  text_en: `m${order}`,
  order,
  image_id: null,
  audio_id: null,
  ...over
});
const lesson_info = { id: 7, uuid: LESSON_UUID, audio_id: null };
const isWrite = ({ sql }: Query) => /^\s*(insert|update|delete)/i.test(sql);

/** Lesson 7 at revision 4 with words 1, 2 and 3; a new word gets id 10. */
const saved: Answers = [
  ['for update', [[4]]],
  ['insert into "text_lesson_words"', [[10, 2]]],
  ['update "text_lessons"', [[5]]],
  ['from "text_lesson_words"', [[1], [2], [3]]]
];

describe('updateTextLesson', () => {
  it('locks the lesson, bumps its revision and returns it', async () => {
    const { value, queries } = await run(
      updateTextLesson({
        lesson_info: { ...lesson_info, expected_revision: 4 },
        words: [word(1, { id: 1 })]
      }),
      saved
    );
    expect(value).toEqual({ updated: true, revision: 5, word_ids: [1] });
    expect(queries[0]?.sql).toMatch(/from "text_lessons".*for update$/);
    const update = queries.find(({ sql }) => sql.startsWith('update "text_lessons"'));
    expect(update?.sql).toContain('"revision" = "text_lessons"."revision" + 1');
    expect(update?.sql).toContain('"updated_at" =');
  });

  it('refuses a save made from an older revision, writing nothing', async () => {
    const { error, queries } = await run(
      updateTextLesson({
        lesson_info: { ...lesson_info, expected_revision: 3 },
        words: [word(1, { id: 1 })]
      }),
      saved
    );
    expect(error).toMatchObject({
      _tag: 'ConflictError',
      message: expect.stringMatching(/modified elsewhere.*Reload/)
    });
    expect(queries.filter(isWrite)).toEqual([]);
  });

  it('saves without a check when no revision is given', async () => {
    const { value } = await run(updateTextLesson({ lesson_info, words: [] }), saved);
    expect(value).toMatchObject({ revision: 5, word_ids: [] });
  });

  it('answers not found for a lesson that is gone', async () => {
    const { error, queries } = await run(
      updateTextLesson({ lesson_info: { ...lesson_info, expected_revision: 4 }, words: [] }),
      []
    );
    expect(error).toMatchObject({ _tag: 'NotFoundError' });
    expect(queries.filter(isWrite)).toEqual([]);
  });

  it('numbers the words 1, 2, 3, … whatever orders they come with', async () => {
    const { value, queries } = await run(
      updateTextLesson({
        lesson_info,
        words: [word(9, { id: 3 }), word(4, { id: 1 }), word(4, { word: 'new' })]
      }),
      saved
    );
    // 4, 4 (as listed), 9
    const updated = queries.find(({ sql }) => /UPDATE "text_lesson_words"/.test(sql));
    expect(updated?.params).toEqual(
      [[1, 'w4', 'm4', 1, null, null], [3, 'w9', 'm9', 3, null, null], 7].flat()
    );
    const inserted = queries.find(({ sql }) => sql.startsWith('insert'));
    expect(inserted?.params).toEqual(expect.arrayContaining(['new', 2]));
    // and the one left out is deleted
    const deleted = queries.findIndex(({ sql }) => sql.startsWith('delete'));
    expect(queries[deleted]?.params).toEqual([2, 7]);
    // after the pictures being made for it are let go of (no clash of their unique index)
    const detached = queries.filter(({ sql }) => sql.startsWith('update "word_image_jobs"'));
    expect(detached).toHaveLength(2);
    for (const query of detached) {
      expect(query.params).toEqual(expect.arrayContaining([null, false, 2]));
      expect(queries.indexOf(query)).toBeLessThan(deleted);
    }
    expect(value?.word_ids).toEqual([1, 10, 3]);
  });

  it('adds a word again when its id is no longer in the lesson', async () => {
    const { value, queries } = await run(
      updateTextLesson({
        lesson_info,
        words: [word(1, { id: 1 }), word(2, { id: 99, word: 'back' }), word(3, { id: 3 })]
      }),
      saved
    );
    const inserted = queries.find(({ sql }) => sql.startsWith('insert'));
    expect(inserted?.params).toContain('back');
    expect(inserted?.params).not.toContain(99);
    expect(value?.word_ids).toEqual([1, 10, 3]);
  });

  it('refuses the same word twice', async () => {
    const { error, queries } = await run(
      updateTextLesson({ lesson_info, words: [word(1, { id: 1 }), word(2, { id: 1 })] }),
      saved
    );
    expect(error).toMatchObject({ _tag: 'BadRequestError' });
    expect(queries).toEqual([]);
  });
});

describe('deleteTextLesson', () => {
  it('lets go of the pictures being made for its words, which go with it', async () => {
    const { value, queries } = await run(deleteTextLesson({ id: 7, uuid: LESSON_UUID }), [
      ['from "text_lesson_words"', [[1], [2]]],
      ['from "text_lessons"', [[7, null]]]
    ]);
    expect(value).toEqual({ deleted: true });
    const statements = queries.filter(isWrite).map(({ sql }) => sql.split(' set ')[0]);
    expect(statements).toEqual([
      'update "word_image_jobs"',
      'update "word_image_jobs"',
      expect.stringContaining('delete from "text_lessons"')
    ]);
    expect(queries.find(isWrite)?.params).toEqual(expect.arrayContaining([1, 2]));
  });
});

describe('English meaning', () => {
  const longest = 'x'.repeat(LESSON_WORD_MEANING_MAX_LENGTH);
  const add = (words: ReturnType<typeof word>[]) =>
    addTextLesson({
      lesson_info: { lang_id: 2, base_word_script_id: 1, audio_id: null, text: 'क' },
      text_key: 'ka',
      words
    });

  it.each([
    ['too long', `${longest}x`, /longer than 100/],
    ['empty', '   ', /needs an English meaning/]
  ])('refuses one %s, on add and on update', async (_why, text_en, message) => {
    const words = [word(1, { text_en })];
    for (const { error, queries } of [
      await run(add(words), saved),
      await run(updateTextLesson({ lesson_info, words }), saved)
    ]) {
      expect(error).toMatchObject({
        _tag: 'BadRequestError',
        message: expect.stringMatching(message)
      });
      expect(queries).toEqual([]);
    }
  });

  it('takes the longest one, trimmed, and numbers the words of a new lesson', async () => {
    const lessonRow = [8, LESSON_UUID, 2, 1, 'क', 'ka', null, null, null, null, null, 1];
    const { value, queries } = await run(
      add([word(5, { text_en: ` ${longest} ` }), word(5, { word: 'second' })]),
      [['insert into "text_lessons"', [lessonRow]]]
    );
    expect(value).toMatchObject({ id: 8, uuid: LESSON_UUID });
    const inserted = queries.find(({ sql }) => sql.startsWith('insert into "text_lesson_words"'));
    expect(inserted?.params).toEqual(expect.arrayContaining(['w5', longest, 1, 'second', 2]));
  });

  it('is limited by the routes too', async () => {
    // SAFETY: the routes only read the user's role before they check their input.
    const caller = text_lessons_router.createCaller({ user: { role: 'admin' } } as never);
    await expect(
      caller.update_text_lesson({
        lesson_info,
        words: [word(1, { text_en: `${longest}x` })]
      })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});
