import { Effect, Layer } from 'effect';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertValidAudioS3Key,
  attach_existing_audio_schema,
  attach_recorded_audio_schema,
  attachExistingAudio,
  attachRecordedAudio,
  buildAudioDescription,
  buildRecordedAudioS3Key,
  getAudioStudioOverview
} from '~/agents/server/audio_studio';
import * as schema from '~/db/schema';
import { AiProvider } from '~/effect/ai';
import { BackgroundWork } from '~/effect/background';
import { AppConfig } from '~/effect/config';
import { Database } from '~/effect/database';
import { DatabaseError, RedisError, StorageError } from '~/effect/errors';
import { RedisClient } from '~/effect/redis';
import { AUDIO_UPLOAD_FORMATS, ObjectStorage } from '~/effect/storage';
import {
  audio_assets_router,
  completeAudioUpload,
  deleteAudioAsset,
  getAudioUploadUrl,
  update_audio_asset_schema,
  uploadAudioAsset
} from './audio_assets';

// ---------------------------------------------------------------- fakes

type Query = { operation: string; sql: string; params: unknown[] };
type Rows = readonly (readonly unknown[])[];
type Answer = Rows | Error | ((query: Query) => Rows);

type World = {
  /** Rows (or the failure) of each database operation; one not listed is a defect */
  answers?: Readonly<Record<string, Answer>>;
  redisDown?: boolean;
  storageDown?: boolean;
};

const KEY = '001_akshara/audio_assets/kathA_Sanskrit_1b2c.webm';
const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';

function runtime(world: World) {
  const queries: Query[] = [];
  const events: string[] = [];
  const transactions: string[] = [];
  const answers = new Map<string, Answer>(
    Object.entries({ 'audio_studio.find_by_key': [], ...world.answers })
  );
  const query = <A>(operation: string, body: (client: never) => A | PromiseLike<A>) =>
    Effect.suspend(() => {
      const answer = answers.get(operation);
      if (!answer) return Effect.die(new Error(`Unexpected database operation ${operation}`));
      if (answer instanceof Error) {
        return Effect.fail(DatabaseError.make({ operation, cause: answer }));
      }
      const db = drizzle(
        async (sql, params) => {
          const sent = { operation, sql, params };
          queries.push(sent);
          return { rows: [...(answer instanceof Function ? answer(sent) : answer)] };
        },
        { schema }
      );
      return Effect.tryPromise({
        // SAFETY: the proxy driver has the same Postgres query builder; only its transport differs.
        try: async () => await body(db as never),
        catch: (cause) => DatabaseError.make({ operation, cause })
      });
    });
  const redis = (event: string) =>
    world.redisDown
      ? Effect.fail(RedisError.make({ operation: event, cause: new Error('redis down') }))
      : Effect.sync(() => events.push(event));
  const services = Layer.mergeAll(
    Layer.succeed(Database)({
      run: query,
      transaction: (operation, body) => {
        transactions.push(operation);
        return query(operation, body);
      }
    }),
    Layer.mock(ObjectStorage)({
      uploadAssetFile: (key) => Effect.sync(() => events.push(`upload ${key}`)),
      deleteAssetFile: (key) =>
        world.storageDown
          ? Effect.fail(StorageError.make({ operation: 'delete', key, cause: new Error('S3') }))
          : Effect.sync(() => events.push(`delete ${key}`)),
      getAudioAssetUploadUrl: (key, contentType) =>
        Effect.succeed(`https://upload/${key}?type=${contentType}`)
    }),
    Layer.succeed(RedisClient)({
      get: () => Effect.succeed(null),
      set: (key) => redis(`cache ${key}`),
      del: (key) => redis(`uncache ${key}`)
    }),
    Layer.succeed(BackgroundWork)({ enqueue: () => Effect.void })
  );
  const statements = () => queries.map(({ sql }) => sql);
  const sent = (start: string) => queries.filter(({ sql }) => sql.startsWith(start));
  return { services, queries, events, transactions, statements, sent };
}

type Services = Layer.Success<ReturnType<typeof runtime>['services']>;

/** Run an effect in a world, with its result or its error and what it did. */
async function inWorld<A, E>(effect: Effect.Effect<A, E, Services>, world: World = {}) {
  // failures that are swallowed are reported in the log
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const env = runtime(world);
  const outcome = await Effect.runPromise(
    effect.pipe(
      Effect.match({
        onSuccess: (value) => ({ value, error: undefined }),
        onFailure: (error) => ({ value: undefined, error })
      }),
      Effect.provide(env.services)
    )
  );
  return { ...outcome, ...env, reported: log.mock.calls.length };
}

afterEach(() => vi.restoreAllMocks());

/** The operations that locked the file's key, each before anything else it did */
function keyLocks({ queries }: Pick<Awaited<ReturnType<typeof inWorld>>, 'queries'>) {
  const first = new Map<string, Query>();
  for (const query of queries) {
    if (!first.has(query.operation)) first.set(query.operation, query);
  }
  return [...first.values()]
    .filter(({ sql }) => sql === 'select pg_advisory_xact_lock(hashtext($1))')
    .map(({ operation, params }) => [operation, ...params]);
}

// ---------------------------------------------------------------- keys and descriptions

describe('audio S3 keys', () => {
  it('keeps only safe characters of the text key', () => {
    const key = (text_key: string, lang_id?: number) =>
      buildRecordedAudioS3Key({ text_key, lang_id, format: 'wav' });
    expect(key('kathA', 2)).toMatch(
      new RegExp(`^001_akshara/audio_assets/kathA_Sanskrit_${UUID}\\.wav$`)
    );
    expect(key('../../etc/pass wd?.x')).toMatch(
      new RegExp(`^001_akshara/audio_assets/etcpasswdx_${UUID}\\.wav$`)
    );
    expect(key('कथा/..')).toMatch(new RegExp(`^001_akshara/audio_assets/audio_${UUID}\\.wav$`));
    expect(key('a'.repeat(200))).toMatch(
      new RegExp(`^001_akshara/audio_assets/a{48}_${UUID}\\.wav$`)
    );
    // a language that is not there
    expect(key('kathA', 9999)).toMatch(
      new RegExp(`^001_akshara/audio_assets/kathA_${UUID}\\.wav$`)
    );
  });

  it('accepts the keys it makes, and those of generated speech', async () => {
    for (const format of AUDIO_UPLOAD_FORMATS) {
      const key = buildRecordedAudioS3Key({ text_key: 'kA', lang_id: 2, format });
      expect((await inWorld(assertValidAudioS3Key(key))).error).toBeUndefined();
    }
    const speech = '001_akshara/audio_assets/kA_x.opus';
    expect((await inWorld(assertValidAudioS3Key(speech))).error).toBeUndefined();
  });

  it.each([
    '001_akshara/audio_assets/../image_assets/a.webm',
    '001_akshara/audio_assets/a..b.webm',
    '001_akshara/audio_assets/sub/a.webm',
    '001_akshara/audio_assets/.webm/',
    '001_akshara/audio_assets/a.webm\n',
    '001_akshara/image_assets/a.webm',
    '002_other/audio_assets/a.webm',
    'x/001_akshara/audio_assets/a.webm',
    '001_akshara/audio_assets/a.webp',
    '001_akshara/audio_assets/a.mp3',
    '001_akshara/audio_assets/webm',
    ''
  ])('refuses %j', async (key) => {
    expect((await inWorld(assertValidAudioS3Key(key))).error?._tag).toBe('BadRequestError');
  });
});

describe('buildAudioDescription', () => {
  it('trims, and fits the column however long the word is', () => {
    expect(buildAudioDescription({ text: ' कथा ', text_key: ' kathA ' })).toBe('कथा (kathA)');
    // outside the BMP: two UTF-16 units each, one character for Postgres
    const long = buildAudioDescription({ text: '𑀓'.repeat(200), text_key: 'k' });
    expect(long).toBe('𑀓'.repeat(150));
  });
});

// ---------------------------------------------------------------- uploads

describe('get_upload_audio_asset_url', () => {
  it.each([
    ['webm', 'audio/webm'],
    ['wav', 'audio/wav'],
    ['m4a', 'audio/mp4'],
    ['ogg', 'audio/ogg']
  ] as const)('signs %s as %s', async (format, content_type) => {
    const { value } = await inWorld(getAudioUploadUrl({ text_key: 'kathA', lang_id: 2, format }));
    expect(value?.content_type).toBe(content_type);
    expect(value?.s3_key.endsWith(`.${format}`)).toBe(true);
    expect(value?.upload_url).toBe(`https://upload/${value?.s3_key}?type=${content_type}`);
  });

  it('is WebM unless told otherwise', async () => {
    const { value } = await inWorld(getAudioUploadUrl({ text_key: 'kathA' }));
    expect(value?.content_type).toBe('audio/webm');
    expect(value?.s3_key).toMatch(/\.webm$/);
  });

  it('gives a slow upload two minutes', async () => {
    const url = await Effect.runPromise(
      Effect.gen(function* () {
        const storage = yield* ObjectStorage;
        return yield* storage.getAudioAssetUploadUrl('001_akshara/audio_assets/a.m4a', 'audio/mp4');
      }).pipe(Effect.provide(ObjectStorage.Live.pipe(Layer.provide(AppConfig.Live))))
    );
    const signed = new URL(url);
    expect(signed.pathname).toMatch(/001_akshara\/audio_assets\/a\.m4a$/);
    expect(signed.searchParams.get('X-Amz-Expires')).toBe('120');
  });
});

describe('complete_upload_audio_asset', () => {
  const input = { lang_id: 2, text: 'क'.repeat(200), text_key: 'kathA', s3_key: KEY };
  const INSERT = 'complete_upload_audio_asset';

  it('records the file, its description cut to the column', async () => {
    const env = await inWorld(completeAudioUpload(input), {
      answers: { [INSERT]: ({ sql }) => (sql.startsWith('insert') ? [[55]] : []) }
    });
    expect(env.value).toEqual({
      completed: true,
      id: 55,
      s3_key: KEY,
      description: 'क'.repeat(150),
      type: 'recorded'
    });
    expect(env.sent('insert into "audio_assets"')[0]?.params).toEqual(
      expect.arrayContaining(['क'.repeat(150), 2, KEY, 'recorded'])
    );
    expect(keyLocks(env)).toEqual([[INSERT, KEY]]);
    expect(env.transactions).toEqual([INSERT]);
    expect(env.events).toEqual([]);
  });

  it('refuses other files, without touching them', async () => {
    const env = await inWorld(
      completeAudioUpload({ ...input, s3_key: '001_akshara/image_assets/a.webp' })
    );
    expect(env.error?._tag).toBe('BadRequestError');
    expect([env.queries, env.events]).toEqual([[], []]);
  });

  it('deletes the file when it cannot be recorded', async () => {
    for (const answer of [new Error('db down'), []]) {
      const env = await inWorld(completeAudioUpload(input), { answers: { [INSERT]: answer } });
      expect(env.error?._tag).toBe('DatabaseError');
      expect(env.events).toEqual([`delete ${KEY}`]);
      // looked up again under the lock before it is deleted
      expect(keyLocks(env)).toContainEqual(['audio_studio.find_by_key', KEY]);
      expect(env.transactions).toContain('audio_studio.find_by_key');
    }
  });

  it('keeps the file of a request sent twice', async () => {
    const env = await inWorld(completeAudioUpload(input), {
      answers: { [INSERT]: [[55]], 'audio_studio.find_by_key': [[55]] }
    });
    expect(env.error?._tag).toBe('ConflictError');
    expect(env.sent('insert')).toEqual([]);
    expect(env.events).toEqual([]);
  });
});

describe('uploadAudioAsset', () => {
  it('makes a safe key and a fitting description for generated speech too', async () => {
    const speech = Layer.mock(AiProvider)({
      openaiModel: () => {
        throw new Error('unused');
      },
      gatewayModel: () => {
        throw new Error('unused');
      },
      transcriptionModel: () => {
        throw new Error('unused');
      },
      generateSpeech: () => Effect.succeed({ fileBuffer: Buffer.from('a'), fileType: 'opus' })
    });
    const env = await inWorld(
      uploadAudioAsset({
        text: 'क'.repeat(200),
        text_key: '../kA',
        voice: 'alloy',
        voice_language: 'Sanskrit',
        lang_id: 2
      }).pipe(Effect.provide(speech)),
      { answers: { insert_audio_asset: [[55]] } }
    );
    expect(env.value?.s3_key).toMatch(
      new RegExp(`^001_akshara/audio_assets/kA_Sanskrit_${UUID}\\.opus$`)
    );
    expect(env.value?.description).toBe('क'.repeat(150));
    expect(env.events).toEqual([`upload ${env.value?.s3_key}`]);
  });
});

describe('deleteAudioAsset', () => {
  const answers = {
    // id, s3_key, its lessons, its words with their lessons
    find_audio_asset: [[KEY, 55, [[7]], [[100, [8]]]]],
    delete_audio_asset: []
  };

  it('deletes the row and file, and refreshes the lessons that had it', async () => {
    const env = await inWorld(deleteAudioAsset({ id: 55 }), { answers });
    expect(env.value).toEqual({ deleted: true });
    expect(env.sent('delete from "audio_assets"')).toHaveLength(1);
    expect(env.events[0]).toBe(`delete ${KEY}`);
    expect(env.events.slice(1).sort()).toEqual([
      'uncache text_lesson_info_v2:7',
      'uncache text_lesson_info_v2:8'
    ]);
  });

  it('succeeds with Redis and S3 down: the audio is gone already', async () => {
    const env = await inWorld(deleteAudioAsset({ id: 55 }), {
      answers,
      redisDown: true,
      storageDown: true
    });
    expect(env.value).toEqual({ deleted: true });
    expect(env.reported).toBeGreaterThanOrEqual(3);
  });
});

// ---------------------------------------------------------------- attaching

const ATTACH = 'audio_studio.attach_recorded';

type Lessons = {
  /** The target word (100 of lesson 7) when looked up, and once the lessons are locked */
  word?: string | null;
  lockedWord?: string | null;
  /** Same words found elsewhere: lesson, word, audio */
  same?: readonly (readonly [lesson: number, word: number, audio: number | null])[];
  lockedSame?: Lessons['same'];
  missingLesson?: boolean;
  /** An audio having the file already */
  savedAs?: number;
  failOn?: string;
};

/** Lessons 7 (revision 4 → 5) and others, as the transaction sees them. */
function lessons(input: Lessons = {}): Answer {
  const { word = 'कथा', lockedWord = word, same = [], lockedSame = same } = input;
  let locked = false;
  return ({ sql, params }) => {
    if (input.failOn && sql.startsWith(input.failOn)) throw new Error('constraint');
    if (sql.startsWith('select') && sql.endsWith('for update')) {
      locked = true;
      const ids = params.filter((id) => !(input.missingLesson && id === 7));
      return ids.map((id) => [id, 2, 4]);
    }
    if (sql.includes('from "audio_assets"')) return input.savedAs ? [[input.savedAs]] : [];
    if (sql.startsWith('insert into "audio_assets"')) return [[55]];
    if (sql.startsWith('update "text_lessons"')) return [[5]];
    if (sql.startsWith('update "text_lesson_words"')) return [[100]];
    if (sql.includes('"text_lesson_words"."word" in')) {
      return (locked ? lockedSame : same).map(([lesson, id, audio]) => [
        lesson,
        'क',
        id,
        'कथा',
        'story',
        null,
        audio
      ]);
    }
    if (sql.includes('from "text_lesson_words"')) {
      const text = locked ? lockedWord : word;
      return text === null ? [] : [[100, text, 2]];
    }
    return [];
  };
}

const onWord = attach_recorded_audio_schema.parse({
  target: { kind: 'word', lesson_id: 7, word_id: 100 },
  s3_key: KEY,
  text: 'कथा',
  text_key: 'kathA',
  lang_id: 2
});
const onLesson = attach_recorded_audio_schema.parse({
  target: { kind: 'lesson', lesson_id: 7 },
  s3_key: KEY,
  text: 'क',
  text_key: 'ka'
});

/** `[lesson, new revision, revision it was]` of each update of the waiting proposals */
const carried = (env: Pick<Awaited<ReturnType<typeof inWorld>>, 'sent'>) =>
  env.sent('update "word_batch_items"').map(({ sql, params }) => {
    expect(sql).toMatch(
      /set "based_on_revision" = \$1 where \("word_batch_items"\."text_lesson_id" = \$2 and "word_batch_items"\."status" = \$3 and "word_batch_items"\."based_on_revision" = \$4\)$/
    );
    const [revision, lesson, status, before] = params;
    expect(status).toBe('proposed');
    return [lesson, revision, before];
  });

describe('attach_recorded_audio', () => {
  it('puts a recording on a varṇa', async () => {
    const env = await inWorld(attachRecordedAudio(onLesson), { answers: { [ATTACH]: lessons() } });
    expect(env.value).toEqual({
      audio_id: 55,
      s3_key: KEY,
      description: 'क (ka)',
      type: 'recorded',
      lesson_id: 7,
      revision: 5,
      also_attached_count: 0
    });
    // the file's key before any lesson: two requests with it cannot deadlock
    expect(keyLocks(env)).toEqual([[ATTACH, KEY]]);
    expect(env.transactions).toEqual([ATTACH]);
    const lock = env.queries[1];
    expect(lock?.sql).toMatch(/from "text_lessons" .*for update$/);
    expect(lock?.params).toEqual([7]);
    expect(env.sent('insert into "audio_assets"')[0]?.params).toEqual(
      expect.arrayContaining(['क (ka)', 2, KEY, 'recorded'])
    );
    const [save] = env.sent('update "text_lessons"');
    expect(save?.sql).toContain('"audio_id" = $');
    expect(save?.sql).toContain('"revision" = "text_lessons"."revision" + 1');
    expect(save?.params).toContain(55);
    expect(env.sent('update "text_lesson_words"')).toEqual([]);
    expect(carried(env)).toEqual([[7, 5, 4]]);
    expect(env.events).toEqual(['uncache text_lesson_info_v2:7']);
  });

  it('puts it on the same words without audio too, their lessons locked in id order', async () => {
    const env = await inWorld(attachRecordedAudio(onWord), {
      answers: {
        [ATTACH]: lessons({
          same: [
            [12, 210, null],
            [7, 100, null],
            [7, 101, null],
            [9, 190, 33],
            [3, 130, null],
            [12, 211, null]
          ]
        })
      }
    });
    expect(env.value).toMatchObject({ lesson_id: 7, revision: 5, also_attached_count: 4 });

    const [lock, ...otherLocks] = env.queries.filter(({ sql }) => sql.endsWith('for update'));
    expect(otherLocks).toEqual([]);
    expect(lock?.sql).toMatch(/order by "text_lessons"\."id" asc for update$/);
    // lesson 9's word has an audio, so it stays out
    expect(lock?.params).toEqual([3, 7, 12]);
    const firstWrite = env.statements().findIndex((sql) => /^(insert|update)/.test(sql));
    expect(firstWrite).toBeGreaterThan(env.statements().indexOf(lock!.sql));

    const [words, ...rest] = env.sent('update "text_lesson_words"');
    expect(rest).toEqual([]);
    expect(words?.params).toContain(55);
    expect(words?.params.slice(-5)).toEqual([100, 210, 101, 130, 211]);
    // each lesson once, whichever of its words changed; none gets a varṇa audio
    const bumps = env.sent('update "text_lessons"');
    expect(bumps.map(({ params }) => params.at(-1))).toEqual([7, 12, 3]);
    for (const { sql } of bumps) expect(sql).not.toContain('"audio_id"');
    expect(carried(env)).toEqual([
      [7, 5, 4],
      [12, 5, 4],
      [3, 5, 4]
    ]);
    expect([...env.events].sort()).toEqual([
      'uncache text_lesson_info_v2:12',
      'uncache text_lesson_info_v2:3',
      'uncache text_lesson_info_v2:7'
    ]);
  });

  it('looks for the word in both spellings, in the language of its lesson', async () => {
    const word = 'ऩ'; // composed; decomposes to न and a nukta
    const env = await inWorld(attachRecordedAudio(onWord), {
      answers: { [ATTACH]: lessons({ word }) }
    });
    const search = env.queries.find(({ sql }) => sql.includes('"word" in'));
    expect(search?.params).toEqual([2, word.normalize('NFC'), word.normalize('NFD')]);
    expect(word.normalize('NFC')).not.toBe(word.normalize('NFD'));
  });

  it('leaves the same words alone when told to', async () => {
    const env = await inWorld(attachRecordedAudio({ ...onWord, reuse_same_word: false }), {
      answers: { [ATTACH]: lessons({ same: [[12, 210, null]] }) }
    });
    expect(env.value?.also_attached_count).toBe(0);
    expect(env.statements().some((sql) => sql.includes('"word" in'))).toBe(false);
    expect(env.queries.find(({ sql }) => sql.endsWith('for update'))?.params).toEqual([7]);
    expect(env.sent('update "text_lesson_words"')[0]?.params.slice(-1)).toEqual([100]);
  });

  it('goes by what the lessons hold once locked', async () => {
    const env = await inWorld(attachRecordedAudio(onWord), {
      answers: {
        [ATTACH]: lessons({
          same: [
            [3, 130, null],
            [12, 210, null]
          ],
          // meanwhile 130 got an audio, and lesson 20, which is not locked, the word
          lockedSame: [
            [3, 130, 40],
            [12, 210, null],
            [20, 300, null]
          ]
        })
      }
    });
    expect(env.value?.also_attached_count).toBe(1);
    expect(env.sent('update "text_lesson_words"')[0]?.params.slice(-2)).toEqual([100, 210]);
    expect(env.sent('update "text_lessons"').map(({ params }) => params.at(-1))).toEqual([7, 12]);
  });

  it('stays saved with Redis down', async () => {
    const env = await inWorld(attachRecordedAudio(onWord), {
      answers: { [ATTACH]: lessons({ same: [[12, 210, null]] }) },
      redisDown: true
    });
    expect(env.value?.audio_id).toBe(55);
    expect(env.reported).toBe(2);
    expect(env.events).toEqual([]);
  });

  it.each([
    ['the varṇa', onLesson, { missingLesson: true }],
    ["the word's lesson", onWord, { missingLesson: true }],
    ['the word', onWord, { word: null }],
    ['the word, just now', onWord, { lockedWord: null }]
  ])('writes nothing and deletes the file when %s is gone', async (_what, input, found) => {
    const env = await inWorld(attachRecordedAudio(input), {
      answers: { [ATTACH]: lessons(found) }
    });
    expect(env.error?._tag).toBe('NotFoundError');
    expect(env.statements().filter((sql) => /^(insert|update|delete)/.test(sql))).toEqual([]);
    expect(env.events).toEqual([`delete ${KEY}`]);
  });

  it('deletes the file when saving fails at any point', async () => {
    const failing = ['insert', 'update "text_lessons"', 'update "word_batch_items"'];
    const answers = [new Error('db down'), ...failing.map((failOn) => lessons({ failOn }))];
    for (const answer of answers) {
      const env = await inWorld(attachRecordedAudio(onWord), { answers: { [ATTACH]: answer } });
      expect(env.error?._tag).toBe('DatabaseError');
      expect(env.events).toEqual([`delete ${KEY}`]);
    }
  });

  it('answers with what went wrong when the file cannot be deleted either', async () => {
    const env = await inWorld(attachRecordedAudio(onWord), {
      answers: { [ATTACH]: lessons({ word: null }) },
      storageDown: true
    });
    expect(env.error?._tag).toBe('NotFoundError');
    expect(env.reported).toBe(1);
  });

  it('never deletes a file that an audio has, or may have', async () => {
    const twice = await inWorld(attachRecordedAudio(onWord), {
      answers: { [ATTACH]: lessons({ savedAs: 55 }), 'audio_studio.find_by_key': [[55]] }
    });
    expect(twice.error?._tag).toBe('ConflictError');
    expect(twice.sent('insert')).toEqual([]);
    expect(twice.events).toEqual([]);
    expect(keyLocks(twice)).toEqual([
      [ATTACH, KEY],
      ['audio_studio.find_by_key', KEY]
    ]);

    const unknown = await inWorld(attachRecordedAudio(onWord), {
      answers: {
        [ATTACH]: new Error('connection lost'),
        'audio_studio.find_by_key': new Error('connection lost')
      }
    });
    expect(unknown.error?._tag).toBe('DatabaseError');
    expect(unknown.events).toEqual([]);
    expect(unknown.reported).toBe(1);
  });

  it('refuses keys of other files, without touching them', async () => {
    const env = await inWorld(
      attachRecordedAudio({ ...onWord, s3_key: '001_akshara/audio_assets/../x.webm' })
    );
    expect(env.error?._tag).toBe('BadRequestError');
    expect([env.queries, env.events]).toEqual([[], []]);
  });
});

describe('attach_existing_audio', () => {
  const EXISTING = 'audio_studio.attach_existing';
  const word = attach_existing_audio_schema.parse({
    target: { kind: 'word', lesson_id: 7, word_id: 100 },
    audio_id: 60
  });
  const varna = { target: { kind: 'lesson' as const, lesson_id: 7 }, audio_id: 60 };

  it('puts an audio of the library on a word', async () => {
    const env = await inWorld(attachExistingAudio(word), {
      answers: { [EXISTING]: lessons({ savedAs: 60 }) }
    });
    expect(env.value).toEqual({ updated: true, lesson_id: 7, revision: 5, audio_id: 60 });
    const [audio, lesson, save] = env.queries;
    expect(audio?.sql).toMatch(/from "audio_assets" .*for key share$/);
    expect(lesson?.sql).toMatch(/from "text_lessons" .*for update$/);
    expect(save?.sql).toMatch(/^update "text_lesson_words".*"id" = \$\d+ and .*"text_lesson_id" =/);
    expect(save?.params).toContain(60);
    expect(save?.params.slice(-2)).toEqual([100, 7]);
    expect(env.sent('update "text_lessons"')[0]?.sql).not.toContain('"audio_id"');
    expect(carried(env)).toEqual([[7, 5, 4]]);
    expect(env.events).toEqual(['uncache text_lesson_info_v2:7']);
  });

  it('puts one on a varṇa', async () => {
    const env = await inWorld(attachExistingAudio(varna), {
      answers: { [EXISTING]: lessons({ savedAs: 60 }) }
    });
    expect(env.value?.revision).toBe(5);
    expect(env.sent('update "text_lesson_words"')).toEqual([]);
    expect(env.sent('update "text_lessons"')[0]?.params).toContain(60);
    expect(carried(env)).toEqual([[7, 5, 4]]);
  });

  it('takes the audio off, keeping it in the library', async () => {
    for (const target of [word.target, varna.target]) {
      const env = await inWorld(attachExistingAudio({ target, audio_id: null }), {
        answers: { [EXISTING]: lessons() }
      });
      expect(env.value).toEqual({ updated: true, lesson_id: 7, revision: 5, audio_id: null });
      expect(env.statements().some((sql) => sql.includes('audio_assets'))).toBe(false);
      const table = target.kind === 'word' ? 'text_lesson_words' : 'text_lessons';
      const [save] = env.sent(`update "${table}"`);
      expect(save?.sql).toContain('"audio_id" = $');
      expect(save?.params).toContain(null);
    }
  });

  it('refuses what is not there', async () => {
    const noAudio = await inWorld(attachExistingAudio(word), {
      answers: { [EXISTING]: lessons() }
    });
    expect(noAudio.error).toMatchObject({ _tag: 'NotFoundError', resource: 'audio_asset' });
    const noLesson = await inWorld(attachExistingAudio(varna), {
      answers: { [EXISTING]: lessons({ savedAs: 60, missingLesson: true }) }
    });
    expect(noLesson.error).toMatchObject({ _tag: 'NotFoundError', resource: 'text_lesson' });
    for (const env of [noAudio, noLesson]) expect(env.sent('update')).toEqual([]);

    const found = lessons({ savedAs: 60 });
    const noWord = await inWorld(attachExistingAudio(word), {
      answers: {
        [EXISTING]: (query) =>
          query.sql.startsWith('update "text_lesson_words"') || !(found instanceof Function)
            ? []
            : found(query)
      }
    });
    expect(noWord.error).toMatchObject({ _tag: 'NotFoundError', resource: 'text_lesson_word' });
    expect(noWord.sent('update "text_lessons"')).toEqual([]);
  });

  it('stays saved with Redis down', async () => {
    const env = await inWorld(attachExistingAudio(word), {
      answers: { [EXISTING]: lessons({ savedAs: 60 }) },
      redisDown: true
    });
    expect(env.value?.updated).toBe(true);
    expect(env.reported).toBe(1);
  });
});

// ---------------------------------------------------------------- overview

describe('audio_studio_overview', () => {
  const SAVED = '2026-12-30 10:00:00';
  const recorded = [55, 'k/55.webm', 'recorded', 'क (ka)', SAVED];
  const generated = [56, 'k/56.opus', 'ai_generated', 'कथा (kathA)', SAVED];
  const none = [null, null, null, null, null];
  const answers = {
    'audio_studio.count_lessons': [
      [4, null, 2],
      [2, 'recorded', '1'],
      [2, null, '1']
    ],
    'audio_studio.count_words': [
      [2, 'ai_generated', '1'],
      [2, null, '2'],
      [4, 'recorded', '5']
    ],
    // as the database orders them
    'audio_studio.lessons': [
      [7, 'क', 'ka', 4, 2, 1, 1, 'Consonants', 2, ...recorded],
      [3, 'अ', 'a', 1, 2, 1, null, null, null, ...none]
    ],
    'audio_studio.words': [
      [3, 130, 'अजः', 'goat', null, ...none],
      [7, 100, 'कथा', 'story', 'i/100.webp', ...generated],
      [7, 101, 'कपिः', 'monkey', null, ...none]
    ]
  } satisfies World['answers'];

  it('lists each varṇa, then its words, with counts per category', async () => {
    const { value } = await inWorld(getAudioStudioOverview(), { answers });
    expect(value?.lang_id).toBe(2);
    expect(value?.items.map(({ key }) => key)).toEqual([
      'lesson:7',
      'word:100',
      'word:101',
      'lesson:3',
      'word:130'
    ]);
    expect(value?.categories).toEqual([
      { id: 1, name: 'Consonants', order: 2, total: 3, missing: 1, recorded: 1, ai: 1 },
      { id: null, name: 'Uncategorized', order: null, total: 2, missing: 2, recorded: 0, ai: 0 }
    ]);
    const lesson = {
      lesson_id: 7,
      lesson_text: 'क',
      lesson_text_key: 'ka',
      lesson_revision: 4,
      lang_id: 2,
      base_word_script_id: 1,
      category_id: 1,
      category_name: 'Consonants'
    };
    expect(value?.items.slice(0, 2)).toEqual([
      {
        ...lesson,
        key: 'lesson:7',
        kind: 'lesson',
        word_id: null,
        text: 'क',
        text_en: null,
        image_s3_key: null,
        audio_id: 55,
        audio_s3_key: 'k/55.webm',
        audio_type: 'recorded',
        audio_description: 'क (ka)',
        audio_updated_at: new Date('2026-12-30T10:00:00Z')
      },
      {
        ...lesson,
        key: 'word:100',
        kind: 'word',
        word_id: 100,
        text: 'कथा',
        text_en: 'story',
        image_s3_key: 'i/100.webp',
        audio_id: 56,
        audio_s3_key: 'k/56.opus',
        audio_type: 'ai_generated',
        audio_description: 'कथा (kathA)',
        audio_updated_at: new Date('2026-12-30T10:00:00Z')
      }
    ]);
    // a word without audio does not take its varṇa's
    expect(value?.items[2]).toMatchObject({ text: 'कपिः', audio_id: null, audio_type: null });
  });

  it('counts varṇas and words of every language', async () => {
    const { value } = await inWorld(getAudioStudioOverview({ lang_id: 4 }), { answers });
    expect(value?.lang_id).toBe(4);
    expect(value?.languages).toEqual([
      { lang_id: 2, total_items: 5, missing_count: 3, recorded_count: 1, ai_count: 1 },
      { lang_id: 4, total_items: 7, missing_count: 2, recorded_count: 5, ai_count: 0 }
    ]);
  });

  it('asks for one language, in lesson order with the unordered last', async () => {
    const env = await inWorld(getAudioStudioOverview({ lang_id: 4 }), { answers });
    const of = (operation: string) => env.queries.find((query) => query.operation === operation);
    const rows = of('audio_studio.lessons');
    expect(rows?.params).toEqual([4]);
    expect(rows?.sql).toMatch(
      /order by "lesson_categories"\."order" asc nulls last, "lesson_categories"\."id" asc nulls last, "text_lessons"\."order" asc nulls last, "text_lessons"\."id" asc$/
    );
    const words = of('audio_studio.words');
    expect(words?.params).toEqual([4]);
    expect(words?.sql).toMatch(
      /order by "text_lesson_words"\."order" asc, "text_lesson_words"\."id" asc$/
    );
  });

  it('starts with Sanskrit, or else the first language there is', async () => {
    const lang = async (counts: Rows) =>
      (
        await inWorld(getAudioStudioOverview({}), {
          answers: {
            'audio_studio.count_lessons': counts,
            'audio_studio.count_words': [],
            'audio_studio.lessons': [],
            'audio_studio.words': []
          }
        })
      ).value?.lang_id;
    expect(
      await lang([
        [1, null, 3],
        [2, null, 1]
      ])
    ).toBe(2);
    expect(
      await lang([
        [9, null, 3],
        [4, null, 1]
      ])
    ).toBe(4);
    expect(await lang([])).toBe(2);
  });
});

// ---------------------------------------------------------------- the tRPC contract

describe('audio_assets_router', () => {
  const caller = (role: 'admin' | 'user') =>
    // SAFETY: the procedures read only the user's role of their context.
    audio_assets_router.createCaller({ user: { role } } as never);

  it('is for admins only', async () => {
    const user = caller('user');
    const code = { code: 'UNAUTHORIZED' };
    await expect(user.audio_studio_overview()).rejects.toMatchObject(code);
    await expect(user.attach_recorded_audio(onWord)).rejects.toMatchObject(code);
    await expect(
      user.attach_existing_audio({ target: onWord.target, audio_id: null })
    ).rejects.toMatchObject(code);
    await expect(
      user.get_upload_audio_asset_url({ text: 'क', text_key: 'ka' })
    ).rejects.toMatchObject(code);
  });

  it('signs an upload through the live storage', async () => {
    const result = await caller('admin').get_upload_audio_asset_url({
      text: 'कथा',
      text_key: 'kathA',
      lang_id: 2,
      format: 'm4a'
    });
    expect(result.content_type).toBe('audio/mp4');
    expect(new URL(result.upload_url).pathname).toContain(result.s3_key);
  });

  it('refuses a description longer than its column', async () => {
    const update = (description: string) =>
      update_audio_asset_schema.safeParse({ id: 1, description });
    expect(update('क'.repeat(151)).success).toBe(false);
    expect(update(` ${'क'.repeat(150)} `)).toMatchObject({
      data: { description: 'क'.repeat(150) }
    });
    await expect(
      caller('admin').update_audio_asset({ id: 1, description: 'क'.repeat(151) })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('checks targets', () => {
    const parse = (target: { kind: string; lesson_id: number; word_id?: number }) =>
      attach_recorded_audio_schema.safeParse({ ...onWord, target }).success;
    expect(parse({ kind: 'word', lesson_id: 7, word_id: 100 })).toBe(true);
    expect(parse({ kind: 'word', lesson_id: 7 })).toBe(false);
    expect(parse({ kind: 'lesson', lesson_id: 0 })).toBe(false);
  });
});
