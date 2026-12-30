import { Effect, Layer } from 'effect';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import * as schema from '~/db/schema';
import { BackgroundWork } from '~/effect/background';
import { Database } from '~/effect/database';
import { RedisError } from '~/effect/errors';
import { RedisClient } from '~/effect/redis';
import { LESSON_WORD_MEANING_MAX_LENGTH } from '~/util/lesson_word_limits';
import { applyLessonWords, type ApplyLessonWordsInput } from './apply_lesson_words';

type Query = { sql: string; params: unknown[] };
type Row = (string | number | null)[];

/** Lesson 7 (Sanskrit) at revision 4; the rows are positional, columns in select order. */
const run = async (
  input: Partial<ApplyLessonWordsInput>,
  db_rows: {
    lesson?: Row[];
    chat?: Row[];
    /** id, word, order, image_id, audio_id, text_en? */
    existing?: Row[];
    /** lesson_id, lesson_text, word_id, word, text_en, image_id, audio_id */
    elsewhere?: Row[];
    failCache?: boolean;
  } = {}
) => {
  const queries: Query[] = [];
  const deleted: string[] = [];
  let nextId = 100;
  const rowsFor = ({ sql, params }: Query): Row[] => {
    if (sql.includes('for update')) return db_rows.lesson ?? [[7, 2, 4]];
    if (sql.includes('from "agent_chats"')) return db_rows.chat ?? [];
    if (sql.includes('inner join "text_lessons"')) return db_rows.elsewhere ?? [];
    if (sql.startsWith('insert into "text_lesson_words"')) {
      const orders = params.filter((_, index) => index % 7 === 3);
      return orders.map((order) => [nextId++, Number(order)]);
    }
    if (sql.startsWith('update "text_lessons"')) return [[5]];
    if (sql.startsWith('select') && sql.includes('from "text_lesson_words"')) {
      return db_rows.existing ?? [];
    }
    return [];
  };
  const db = drizzle(
    async (sql, params) => {
      const query = { sql, params };
      queries.push(query);
      return { rows: rowsFor(query) };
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
      del: (key) =>
        db_rows.failCache
          ? Effect.fail(RedisError.make({ operation: 'del', cause: new Error('redis down') }))
          : Effect.sync(() => deleted.push(String(key)))
    }),
    Layer.succeed(BackgroundWork)({ enqueue: () => Effect.void })
  );
  const outcome = await Effect.runPromise(
    applyLessonWords({
      lessonId: 7,
      words: [{ word: 'कथा', text_en: 'story' }],
      ...input
    }).pipe(
      Effect.match({
        onSuccess: (value) => ({ value, error: undefined }),
        onFailure: (error) => ({ value: undefined, error })
      }),
      Effect.provide(services)
    )
  );
  const find = (start: string) => queries.filter(({ sql }) => sql.startsWith(start));
  return { ...outcome, queries, deleted, find };
};

const isWrite = ({ sql }: Query) => /^\s*(insert|update|delete)/i.test(sql);

describe('append', () => {
  it('adds the new words after the last one and bumps the revision', async () => {
    const { value, find, queries, deleted } = await run(
      {
        expectedRevision: 4,
        words: [
          { word: ' कथा ', text_en: ' story ' },
          { word: 'कपिः', text_en: 'monkey' },
          { word: 'करः', text_en: 'hand' }
        ]
      },
      {
        existing: [
          [1, 'कपिः', 2, 9, null],
          [2, 'कमलम्', 5, null, null]
        ]
      }
    );
    expect(queries[0]?.sql).toMatch(/from "text_lessons".*for update$/);
    expect(value).toMatchObject({
      applied: true,
      lesson_id: 7,
      revision: 5,
      added_count: 2,
      removed_count: 0,
      skipped_words: ['कपिः'],
      reused_media_count: 0
    });
    expect(value?.words.map(({ id, word, text_en, order }) => [id, word, text_en, order])).toEqual([
      [100, 'कथा', 'story', 6],
      [101, 'करः', 'hand', 7]
    ]);
    expect(find('delete')).toEqual([]);
    const [bump] = find('update "text_lessons"');
    expect(bump?.sql).toContain('"revision" = "text_lessons"."revision" + 1');
    expect(bump?.sql).toContain('"updated_at" =');
    expect(deleted).toEqual(['text_lesson_info_v2:7']);
  });

  it('starts at 1 in an empty lesson', async () => {
    const { value } = await run({});
    expect(value?.words.map(({ order }) => order)).toEqual([1]);
  });

  it('leaves the lesson alone when it has every word, however it was typed', async () => {
    const typed = 'ना\u0932\u093cि';
    const { value, queries } = await run(
      { words: [{ word: typed.normalize('NFC'), text_en: 'stalk' }] },
      { existing: [[1, typed, 1, null, null]] }
    );
    expect(value).toMatchObject({ revision: 4, added_count: 0, words: [] });
    expect(queries.filter(isWrite)).toEqual([]);
  });

  it('does not supersede other batches when a chat append changes nothing', async () => {
    const { value, find } = await run(
      { chatId: 'c1', words: [{ word: 'कथा', text_en: 'story' }] },
      {
        chat: [['c1', 'word_creator', 7]],
        existing: [[1, 'कथा', 1, null, null, 'story']]
      }
    );
    expect(value).toMatchObject({ revision: 4, added_count: 0, skipped_words: ['कथा'] });
    const itemUpdates = find('update "word_batch_items"');
    expect(itemUpdates).toHaveLength(1);
    expect(itemUpdates[0]?.params[0]).toBe('applied');
  });

  it('still succeeds when cache invalidation fails after the commit', async () => {
    const { value, error } = await run({}, { failCache: true });
    expect(error).toBeUndefined();
    expect(value).toMatchObject({ applied: true, revision: 5, added_count: 1 });
  });
});

describe('replace', () => {
  it('keeps the rows and media of words that stay, drops the rest and numbers from 1', async () => {
    const { value, find, queries } = await run(
      {
        mode: 'replace',
        words: [
          { word: 'कथा', text_en: 'tale' },
          { word: 'कपिः', text_en: 'monkey' }
        ]
      },
      {
        existing: [
          [1, 'कमलम्', 1, 8, 8],
          [2, 'कथा', 2, 9, null],
          [3, 'कथा', 3, null, 10]
        ]
      }
    );
    expect(value).toMatchObject({ added_count: 1, removed_count: 2, skipped_words: [] });
    expect(value?.words).toEqual([
      {
        id: 2,
        word: 'कथा',
        text_en: 'tale',
        order: 1,
        image_id: 9,
        audio_id: 10,
        status: 'kept',
        reused_image: false,
        reused_audio: false
      },
      expect.objectContaining({ id: 100, word: 'कपिः', order: 2, status: 'added' })
    ]);
    expect(find('delete')[0]?.params).toEqual([1, 3]);
    // the pictures being made for them are let go of first (no clash of their unique index)
    const detached = find('update "word_image_jobs"');
    expect(detached).toHaveLength(2);
    for (const query of detached) {
      expect(query.params).toEqual(expect.arrayContaining([null, false, 1, 3]));
      expect(queries.indexOf(query)).toBeLessThan(queries.indexOf(find('delete')[0]!));
    }
    expect(find('update "text_lesson_words"')[0]?.params).toEqual(
      expect.arrayContaining(['कथा', 'tale', 1, 9, 10, 2])
    );
  });
});

describe('media of the same word in other lessons', () => {
  const elsewhere: Row[] = [
    [31, 'था', 501, 'कथा', 'chapter', 71, null],
    [30, 'क्', 500, 'कथा', 'Story', 70, null],
    [32, 'र', 502, 'कथा', 'chapter', null, 90]
  ];

  it('fills what is missing, from the same meaning first', async () => {
    const { value, find } = await run({}, { elsewhere });
    expect(value).toMatchObject({ reused_media_count: 2 });
    expect(value?.words[0]).toMatchObject({
      image_id: 70,
      audio_id: 90,
      reused_image: true,
      reused_audio: true
    });
    const [lookup] = find('select').filter(({ sql }) => sql.includes('inner join'));
    // same language, not this lesson
    expect(lookup?.params.slice(0, 2)).toEqual([2, 7]);
  });

  it('never replaces media the word has', async () => {
    const { value } = await run(
      { mode: 'replace' },
      { elsewhere, existing: [[2, 'कथा', 1, 9, null]] }
    );
    expect(value?.reused_media_count).toBe(1);
    expect(value?.words[0]).toMatchObject({
      image_id: 9,
      audio_id: 90,
      reused_image: false,
      reused_audio: true
    });
  });

  it('is not looked up when turned off', async () => {
    const { value, queries } = await run({ reuseCrossLessonMedia: false }, { elsewhere });
    expect(value?.words[0]).toMatchObject({ image_id: null, audio_id: null });
    expect(queries.some(({ sql }) => sql.includes('inner join'))).toBe(false);
  });
});

describe('the chat it came from', () => {
  it('is marked as applied', async () => {
    const { find } = await run({ chatId: 'c1' }, { chat: [['c1', 'word_creator', 7]] });
    const [link] = find('insert into "agent_chat_lessons"');
    expect(link?.sql).toContain('set "applied_at" = excluded.applied_at');
    expect(link?.params).toEqual(expect.arrayContaining(['c1', 7]));
  });

  it('may be gone', async () => {
    const { value, find } = await run({ chatId: 'gone' });
    expect(value?.applied).toBe(true);
    expect(find('insert into "agent_chat_lessons"')).toEqual([]);
  });

  it('may not work on another lesson', async () => {
    const { error, queries } = await run({ chatId: 'c1' }, { chat: [['c1', 'word_creator', 8]] });
    expect(error).toMatchObject({ _tag: 'BadRequestError' });
    expect(queries.filter(isWrite)).toEqual([]);
  });

  it('must be a Word Creator chat', async () => {
    const { error, queries } = await run({ chatId: 'c1' }, { chat: [['c1', 'general', null]] });
    expect(error).toMatchObject({ _tag: 'BadRequestError' });
    expect(queries.filter(isWrite)).toEqual([]);
  });
});

describe('refusals write nothing', () => {
  it('a lesson that moved on, or is gone', async () => {
    const stale = await run({ expectedRevision: 3 });
    expect(stale.error).toMatchObject({
      _tag: 'ConflictError',
      message: expect.stringMatching(/modified elsewhere.*Reload/)
    });
    const gone = await run({}, { lesson: [] });
    expect(gone.error).toMatchObject({ _tag: 'NotFoundError' });
    for (const { queries, deleted } of [stale, gone]) {
      expect(queries.filter(isWrite)).toEqual([]);
      expect(deleted).toEqual([]);
    }
  });

  it.each([
    ['no words', [], /at least one/],
    ['a blank word', [{ word: ' ', text_en: 'x' }], /blank/],
    ['no meaning', [{ word: 'कथा', text_en: ' ' }], /needs an English meaning/],
    [
      'a long meaning',
      [{ word: 'कथा', text_en: 'x'.repeat(LESSON_WORD_MEANING_MAX_LENGTH + 1) }],
      /longer than 100/
    ],
    [
      'a word twice',
      [
        { word: 'कथा', text_en: 'story' },
        { word: 'कथा ', text_en: 'tale' }
      ],
      /sent twice/
    ]
  ])('%s', async (_what, words, message) => {
    const { error, queries } = await run({ words });
    expect(error).toMatchObject({
      _tag: 'BadRequestError',
      message: expect.stringMatching(message)
    });
    expect(queries).toEqual([]);
  });
});
