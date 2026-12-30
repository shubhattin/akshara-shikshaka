import { Effect, Layer } from 'effect';
import { getTableColumns, type InferSelectModel } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as schema from '~/db/schema';
import { agent_batches, openai_batches, word_image_jobs } from '~/db/schema';
import { create_image_batch_input_schema, IMAGE_ESTIMATED_COST_USD } from '~/agents/image_batch';
import { AiProvider } from '~/effect/ai';
import { BackgroundWork } from '~/effect/background';
import { AppConfig } from '~/effect/config';
import { Database } from '~/effect/database';
import {
  AiProviderError,
  BadRequestError,
  DatabaseError,
  ImageProcessingError,
  QueueError,
  StorageError
} from '~/effect/errors';
import { ImageProcessor } from '~/effect/image';
import {
  OPENAI_BATCH_IMAGE_MODEL,
  OPENAI_IMAGE_BATCH_CHUNK_SIZE,
  OpenAiBatchClient,
  type OpenAiBatchSnapshot,
  type OpenAiCreatedBatch,
  type OpenAiImageBatchLineOutcome,
  type OpenAiImageBatchRequest
} from '~/effect/openai_batch';
import { QStashPublisher } from '~/effect/qstash';
import { RedisClient } from '~/effect/redis';
import { ObjectStorage } from '~/effect/storage';
import { recordingTransaction } from './fake_database';
import { createImageBatch } from './image_batch_create';
import {
  cancelImageBatch,
  deleteImageBatch,
  getStagedImageQueue,
  isStaleImage,
  listImageBatches,
  retryImageBatchJobs
} from './image_batches';
import { runInstantImageJob } from './image_instant';
import { deleteImageAssetIfUnreferenced, wordImageDescription } from './image_job_assets';
import {
  approveImageJob,
  listLessonImageJobs,
  queueSingleWordImage,
  regenerateImageJob,
  rejectImageJob
} from './image_job_review';
import { detachJobsOfDeletedWords, isPlaqueWord, type ImageJob } from './image_jobs';
import {
  flushStagedImageJobs,
  healImageQueueInBackground,
  pollOpenAiBatch,
  rearmStaleOpenAiBatches
} from './image_openai_batches';

// ---------------------------------------------------------------- fakes

type Query = { operation: string; sql: string; params: unknown[] };
type Rows = readonly (readonly unknown[])[];
type Answer = Rows | Error | ((query: Query) => Rows);
type Answers = Readonly<Record<string, Answer>>;

/** A row as the driver gives it: the values of the table's columns, in order. */
const rowOf = <T extends PgTable>(table: T, values: InferSelectModel<T>) => {
  const byName = new Map<string, unknown>(Object.entries(values));
  return Object.keys(getTableColumns(table)).map((name) => {
    const value = byName.get(name);
    return value instanceof Date ? value.toISOString() : (value ?? null);
  });
};

const NOW = new Date();
const LOCAL = 'local-1';

/** Job 5: a picture of कथा (word 100, lesson 7) for image batch 9. */
const jobRow = (over: Partial<ImageJob> = {}) =>
  rowOf(word_image_jobs, {
    id: 5,
    batch_id: 9,
    word_batch_item_id: null,
    proposal_tool_call_id: null,
    text_lesson_id: 7,
    word_id: 100,
    lang_id: 2,
    word_script_id: 1,
    word_snapshot: 'कथा',
    text_en_snapshot: 'story',
    prompt_snapshot: 'Draw a story',
    image_asset_id: null,
    replaced_image_id: null,
    initial_image_id: 8,
    transport: 'instant',
    openai_batch_local_id: null,
    auto_apply: true,
    status: 'processing',
    attempts: 1,
    qstash_message_id: null,
    cost: 0,
    error_code: null,
    error: null,
    started_at: NOW,
    finished_at: null,
    reviewed_by: null,
    reviewed_at: null,
    created_at: NOW,
    updated_at: NOW,
    ...over
  });

const openaiRow = (over: Partial<InferSelectModel<typeof openai_batches>> = {}) =>
  rowOf(openai_batches, {
    id: LOCAL,
    openai_batch_id: 'batch_1',
    input_file_id: 'file-in',
    output_file_id: null,
    error_file_id: null,
    status: 'in_progress',
    request_count: 2,
    completed_count: 0,
    failed_count: 0,
    poll_attempt: 3,
    next_poll_at: NOW,
    error: null,
    created_at: NOW,
    updated_at: NOW,
    finished_at: null,
    ...over
  });

const batchRow = (over: Partial<InferSelectModel<typeof agent_batches>> = {}) =>
  rowOf(agent_batches, {
    id: 9,
    kind: 'image',
    title: 'Animals',
    user_id: 'admin',
    model: OPENAI_BATCH_IMAGE_MODEL,
    prompt: '',
    reference: 'none',
    font_family: null,
    reuse_config: null,
    auto_accept: true,
    word_config: null,
    image_config: null,
    parallelism: 4,
    budget_usd: null,
    cancelled_at: null,
    created_at: NOW,
    ...over
  });

/** The transaction that puts a saved picture on its word, or leaves it to review. */
type Settling = {
  /** The job's word when looked up, and when the job is locked */
  wordId?: number | null;
  lockedWordId?: number | null;
  /** The word's row now (कथा, "story", picture 8 unless given); null when it was deleted */
  word?: { word?: string; text_en?: string; image_id?: number | null } | null;
  /** The job as it is locked: a picture for कथा, "story", which had picture 8 when it was started */
  job?: Partial<ImageJob>;
};
function settling(input: Settling = {}): Answer {
  const { wordId = 100, lockedWordId = wordId, word = {}, job = {} } = input;
  return ({ sql }) => {
    if (sql.includes('left join "text_lesson_words"')) {
      return [[wordId, word && wordId !== null ? 7 : null]];
    }
    if (sql.includes('from "text_lessons"')) return [[7, 2, 4]];
    if (sql.includes('from "word_image_jobs"')) {
      return [
        [
          5,
          job.status ?? 'processing',
          job.auto_apply ?? true,
          lockedWordId,
          job.word_batch_item_id ?? null,
          'कथा',
          job.text_en_snapshot ?? 'story',
          55,
          job.initial_image_id === undefined ? 8 : job.initial_image_id,
          job.error_code ?? null
        ]
      ];
    }
    if (sql.includes('from "text_lesson_words"')) {
      return word
        ? [
            [
              100,
              word.word ?? 'कथा',
              word.text_en ?? 'story',
              word.image_id === undefined ? 8 : word.image_id
            ]
          ]
        : [];
    }
    if (sql.startsWith('update "text_lesson_words"')) return [[100]];
    if (sql.startsWith('update "text_lessons"')) return [[5]];
    return [];
  };
}

type World = {
  answers?: Answers;
  qstash?: boolean;
  /** What OpenAI answers */
  createError?: AiProviderError | BadRequestError;
  snapshot?: Partial<OpenAiBatchSnapshot> | AiProviderError;
  /** The batch found by its local id */
  found?: OpenAiCreatedBatch | AiProviderError;
  outputs?: readonly OpenAiImageBatchLineOutcome[];
  errors?: readonly OpenAiImageBatchLineOutcome[];
  generateError?: AiProviderError;
  uploadError?: boolean;
  resizeError?: boolean;
  publishError?: boolean;
};

/** Answers every query of `world`; one it does not know is a defect, so tests see it. */
function runtime(world: World) {
  const queries: Query[] = [];
  const events: string[] = [];
  const background = { count: 0 };
  const sentToOpenAi: { requests: readonly OpenAiImageBatchRequest[]; metadata?: object }[] = [];
  const known = {
    'image_batches.find': [batchRow()],
    'image_jobs.insert_asset': [[55]],
    'image_jobs.record_picture': [[55]],
    'image_jobs.settle': settling(),
    'image_jobs.fail': [],
    'image_jobs.delete_unreferenced': ({ sql }) =>
      sql.startsWith('delete') ? [['k/55.webp']] : [[55]],
    'image_instant.claim': [jobRow()],
    'image_instant.cancelled': [],
    'image_instant.message_id': [],
    'image_jobs.find': [jobRow({ status: 'applied' })],
    'openai_batches.find': [openaiRow()],
    'openai_batches.update': [[LOCAL]],
    'openai_batches.count_staged': [[0]],
    'openai_batches.release_job': [],
    ...world.answers
  } satisfies Answers;
  const answers = new Map<string, Answer>(Object.entries(known));
  const query = <A>(operation: string, body: (client: never) => A | PromiseLike<A>) =>
    Effect.suspend(() => {
      const answer = answers.get(operation);
      if (!answer) return Effect.die(new Error(`Unexpected database operation ${operation}`));
      if (answer instanceof Error) {
        events.push(`db down ${operation}`);
        return Effect.fail(DatabaseError.make({ operation, cause: answer }));
      }
      return Effect.promise(async () => {
        const db = drizzle(
          async (sql, params) => {
            const sent = { operation, sql, params };
            queries.push(sent);
            return { rows: [...(answer instanceof Function ? answer(sent) : answer)] };
          },
          { schema }
        );
        // SAFETY: the proxy driver has the same Postgres query builder; only its transport differs.
        return await body(db as never);
      });
    });
  const event = (name: string) => Effect.sync(() => void events.push(name));
  const services = Layer.mergeAll(
    Layer.succeed(Database)({ run: query, transaction: query }),
    Layer.mock(QStashPublisher)({
      enabled: world.qstash ?? true,
      ready: Effect.void,
      publishImageJobs: ({ jobs, flowControlKey }) =>
        world.publishError
          ? Effect.fail(QueueError.make({ operation: 'publish', cause: new Error('down') }))
          : event(`publish ${flowControlKey}: ${jobs.map(({ jobId }) => jobId).join(',')}`).pipe(
              Effect.as(jobs.map(({ jobId }) => `msg-${jobId}`))
            ),
      cancelImageBatch: (key) => event(`unpublish ${key}`).pipe(Effect.as(1)),
      scheduleImageBatchPoll: ({ pollAttempt, delaySeconds }) =>
        event(`poll ${pollAttempt} in ${delaySeconds}s`).pipe(Effect.as('msg')),
      scheduleImageBatchFlush: ({ delaySeconds }) =>
        event(`flush in ${delaySeconds}s`).pipe(Effect.as('msg'))
    }),
    Layer.mock(OpenAiBatchClient)({
      createImageBatch: (input) =>
        world.createError
          ? Effect.fail(world.createError)
          : Effect.sync(() => {
              sentToOpenAi.push(input);
              return { batch_id: 'batch_1', input_file_id: 'file-in', status: 'validating' };
            }),
      retrieveBatch: () =>
        world.snapshot instanceof AiProviderError
          ? Effect.fail(world.snapshot)
          : Effect.succeed({
              batch_id: 'batch_1',
              status: 'completed',
              input_file_id: 'file-in',
              output_file_id: 'file-out',
              error_file_id: null,
              request_counts: { total: 2, completed: 1, failed: 1 },
              errors: null,
              ...world.snapshot
            }),
      findBatchByLocalId: (id) =>
        world.found instanceof AiProviderError
          ? Effect.fail(world.found)
          : event(`look for ${id}`).pipe(Effect.as(world.found ?? null)),
      cancelBatch: (id) =>
        event(`cancel ${id}`).pipe(Effect.as({ batch_id: id, status: 'cancelling' as const })),
      downloadBatchResults: () =>
        event('download').pipe(
          Effect.as({ outputs: world.outputs ?? [], errors: world.errors ?? [] })
        )
    }),
    Layer.mock(AiProvider)({
      openaiModel: () => {
        throw new Error('No language model is called here');
      },
      gatewayModel: () => {
        throw new Error('No language model is called here');
      },
      transcriptionModel: () => {
        throw new Error('No language model is called here');
      },
      generateImage: ({ prompt }) =>
        world.generateError
          ? Effect.fail(world.generateError)
          : event(`generate ${prompt}`).pipe(Effect.as({ base64: 'aW1n' }))
    }),
    Layer.succeed(ImageProcessor)({
      resizeImage: (input, width, _height, _webp, options) =>
        world.resizeError
          ? Effect.fail(
              ImageProcessingError.make({ operation: 'resizeImage', cause: new Error('no image') })
            )
          : event(`resize ${width}${options?.trimTransparent ? ' trimmed' : ''}`).pipe(
              Effect.as(Buffer.from(input))
            )
    }),
    Layer.mock(ObjectStorage)({
      uploadAssetFile: (key) =>
        world.uploadError
          ? Effect.fail(StorageError.make({ operation: 'upload', key, cause: new Error('S3') }))
          : event('upload'),
      deleteAssetFile: () => event('delete file')
    }),
    Layer.succeed(RedisClient)({
      get: () => Effect.succeed(null),
      set: () => Effect.succeed('OK'),
      del: (key) => Effect.sync(() => events.push(`uncache ${String(key)}`))
    }),
    // asked only for the names of users, and the batches listed here have none
    AppConfig.Live,
    Layer.succeed(BackgroundWork)({ enqueue: () => Effect.sync(() => void background.count++) })
  );
  const sent = (operation: string, start = '') =>
    queries.filter((q) => q.operation === operation && q.sql.startsWith(start));
  return { services, queries, events, background, sentToOpenAi, sent };
}

type Services = Layer.Success<ReturnType<typeof runtime>['services']>;

/** Run an effect in a world, with its result or its error and what it did. */
async function inWorld<A, E>(effect: Effect.Effect<A, E, Services>, world: World = {}) {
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
  return { ...outcome, ...env };
}

/** What a (multi-row) insert puts in one column, row by row; null where it is left out. */
function insertedColumn(insert: Query | undefined, column: string) {
  const [, names = '', values = ''] =
    /^insert into "\w+" \((.*?)\) values (.*?)(?: on conflict.*| returning.*)?$/.exec(
      insert?.sql ?? ''
    ) ?? [];
  const at = names.split(', ').indexOf(`"${column}"`);
  return values
    .slice(1, -1)
    .split('), (')
    .map((row) => {
      const place = /^\$(\d+)$/.exec(row.split(', ')[at] ?? '')?.[1];
      return place === undefined ? null : insert?.params[Number(place) - 1];
    });
}

/** A job started again applies as its batch does, over the picture its word has now. */
function expectFreshStart(restart: Query | undefined) {
  expect(restart?.sql).toMatch(
    /"auto_apply" = coalesce\(\(\s*select "agent_batches"\."auto_accept" from "agent_batches"/
  );
  expect(restart?.sql).toMatch(
    /"initial_image_id" = \(\s*select "text_lesson_words"\."image_id" from "text_lesson_words"/
  );
  expect(restart?.sql).toMatch(/"error_code" = \$\d+/);
}

const isWrite = ({ sql }: Query) => /^(insert|update|delete)/.test(sql);
const downTime = (operation: string) =>
  AiProviderError.make({ operation, cause: new Error('timeout') });
const picture = (jobId: number): OpenAiImageBatchLineOutcome => ({
  ok: true,
  custom_id: `job-${jobId}`,
  b64_json: 'aW1n',
  status_code: 200
});
const refusal = (jobId: number | null): OpenAiImageBatchLineOutcome => ({
  ok: false,
  custom_id: jobId === null ? null : `job-${jobId}`,
  error_code: 'moderation_blocked',
  error_message: 'The prompt was refused'
});

// ---------------------------------------------------------------- pictures

describe('wordImageDescription', () => {
  it('fits the column however long the meaning is', () => {
    expect(wordImageDescription({ word: 'कथा', textEn: 'story' })).toBe('story (कथा)');
    const long = wordImageDescription({ word: 'कथा'.repeat(20), textEn: 'x'.repeat(140) });
    expect(Array.from(long)).toHaveLength(150);
  });
});

describe('isPlaqueWord / isStaleImage', () => {
  it('knows letter names, and pictures of another word or meaning', () => {
    expect([' क-कारः ', 'कथा', 'कारः'].map(isPlaqueWord)).toEqual([true, false, false]);
    const word = { word: 'कथा', text_en: 'story' };
    const stale = (image_description: string | null) =>
      isStaleImage({ ...word, image_description });
    expect(stale('story (कथा)')).toBe(false);
    expect(stale('Story (कथा)')).toBe(false);
    expect(stale('tale (कथा)')).toBe(true);
    expect(stale('story (कपिः)')).toBe(true);
    // older pictures are described freely: nothing is known of them
    expect(stale('one (masculine)')).toBe(false);
    expect(stale('hindu temple shape')).toBe(false);
    expect(stale(null)).toBe(false);
  });
});

describe('deleteImageAssetIfUnreferenced', () => {
  it('locks the picture, then deletes it only when no word or job uses it', async () => {
    const env = await inWorld(deleteImageAssetIfUnreferenced(55));
    expect(env.value).toEqual({ deleted: true });
    expect(env.events).toEqual(['delete file']);
    const [lock, remove] = env.sent('image_jobs.delete_unreferenced');
    expect(lock?.sql).toMatch(/from "image_assets".*for update$/);
    expect(remove?.sql).toMatch(
      /^delete from "image_assets".*not exists \(select .*"text_lesson_words"\."image_id" = \$2\) and not exists \(select .*"image_asset_id" = \$3 or "word_image_jobs"\."replaced_image_id" = \$4\)/
    );
    expect(remove?.params).toEqual([55, 55, 55, 55]);
  });

  it('keeps the file of one still in use, or already gone', async () => {
    for (const rows of [[[55]], []]) {
      const env = await inWorld(deleteImageAssetIfUnreferenced(55), {
        answers: {
          'image_jobs.delete_unreferenced': ({ sql }) => (sql.startsWith('delete') ? [] : rows)
        }
      });
      expect(env.value).toEqual({ deleted: false });
      expect(env.events).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------- create

describe('createImageBatch', () => {
  /** id, word, text_en, image_id, lesson_id, lang_id, script_id */
  const words = [
    [100, 'कथा', 'story', null, 7, 2, 1],
    [101, 'क-कारः', 'the letter ka', null, 7, 2, 1],
    [102, 'करः', ' ', null, 7, 2, 1],
    [103, 'कपिः', 'monkey', null, 8, 2, 1],
    [104, 'कमलम्', 'lotus', null, 8, 2, 1],
    [105, 'जलम्', 'water', 3, 8, 2, 1]
  ];
  const creating =
    (over: { active?: Rows; elsewhere?: Rows; taken?: number } = {}): Answer =>
    ({ sql, params }) => {
      if (sql.startsWith('select') && sql.includes('from "text_lessons"')) return [[7], [8]];
      if (sql.includes('from "word_image_jobs"')) return over.active ?? [];
      // cross-lesson rows start with the lesson, the words picked with the word
      if (sql.startsWith('select "text_lessons"."id", "text_lessons"."text"')) {
        return over.elsewhere ?? [];
      }
      if (sql.includes('from "text_lesson_words"'))
        return words.filter(([id]) => params.includes(id));
      if (sql.startsWith('update "text_lessons"')) return [[8, 6]];
      if (sql.startsWith('insert into "agent_batches"')) return [[9]];
      if (sql.startsWith('insert into "word_image_jobs"')) {
        const statuses = params.filter((p) =>
          ['staged', 'queued', 'applied', 'ready_for_review'].includes(String(p))
        );
        return statuses
          .slice(over.taken ?? 0)
          .map((status, i) => [
            i + 1,
            9,
            params.includes('instant') ? 'instant' : 'openai_batch',
            status
          ]);
      }
      return [];
    };
  const input = (over: Partial<Parameters<typeof create_image_batch_input_schema.parse>[0]> = {}) =>
    create_image_batch_input_schema.parse({
      word_ids: [100, 101, 102, 103, 104, 105, 100],
      title: 'Animals',
      ...over
    });

  it('stages a job per word that needs a picture, and reuses the one another lesson has', async () => {
    const env = await inWorld(createImageBatch(input(), 'admin'), {
      answers: {
        'image_batches.create': creating({
          active: [[104]],
          elsewhere: [
            [20, 'था', 501, 'कपिः', 'monkey', 71, null],
            [20, 'था', 502, 'जलम्', 'water', 72, null]
          ]
        }),
        'openai_batches.claim_staged': []
      }
    });
    expect(env.value).toEqual({
      batch_id: 9,
      queued_count: 2,
      reused_count: 1,
      skipped_plaques: 1,
      skipped_blank_meaning: 1,
      skipped_active: 1,
      flushed_batches: 0
    });
    const inside = env.sent('image_batches.create');
    expect(inside[0]?.sql).toMatch(
      /from "text_lessons".*order by "text_lessons"\."id" asc for update$/
    );
    const [batch] = env.sent('image_batches.create', 'insert into "agent_batches"');
    expect(batch?.params).toEqual(
      expect.arrayContaining(['image', 'Animals', 'admin', OPENAI_BATCH_IMAGE_MODEL, true])
    );
    const [jobs] = env.sent('image_batches.create', 'insert into "word_image_jobs"');
    expect(jobs?.sql).toContain('on conflict do nothing');
    expect(jobs?.params.filter((p) => p === 'staged')).toHaveLength(2);
    // कपिः takes picture 71 now; जलम् has one, so it is drawn anew
    const [reuse] = env.sent('image_batches.create', 'update "text_lesson_words"');
    expect(reuse?.params).toEqual(expect.arrayContaining([71, 103]));
    expect(env.sent('image_batches.create', 'update "text_lessons"')[0]?.params).toContain(8);
    // word proposals waiting on lesson 8 still fit: only a picture changed (revision 5 → 6)
    const [carried, ...others] = env.sent('image_batches.create', 'update "word_batch_items"');
    expect(carried?.params).toEqual([6, 8, 'proposed', 5]);
    expect(others).toEqual([]);
    expect(env.events).toContain('uncache text_lesson_info_v2:8');
  });

  it('notes the picture each word has when its job is made', async () => {
    const env = await inWorld(createImageBatch(input({ word_ids: [100, 105] }), 'admin'), {
      answers: { 'image_batches.create': creating(), 'openai_batches.claim_staged': [] }
    });
    const [jobs] = env.sent('image_batches.create', 'insert into "word_image_jobs"');
    expect(insertedColumn(jobs, 'initial_image_id')).toEqual([null, 3]);
  });

  it('leaves a reused picture to review when the batch does not apply by itself', async () => {
    const env = await inWorld(
      createImageBatch(input({ word_ids: [103], auto_apply: false }), 'admin'),
      {
        answers: {
          'image_batches.create': creating({
            elsewhere: [[20, 'था', 501, 'कपिः', 'monkey', 71, null]]
          })
        }
      }
    );
    expect(env.value).toMatchObject({ queued_count: 0, reused_count: 1 });
    expect(env.sent('image_batches.create', 'update')).toEqual([]);
    expect(env.sent('image_batches.create', 'insert into "word_image_jobs"')[0]?.params).toEqual(
      expect.arrayContaining(['ready_for_review', 71])
    );
  });

  it('refuses when no word is left, storing nothing and saying why', async () => {
    const env = await inWorld(createImageBatch(input({ word_ids: [101, 102, 104] }), 'admin'), {
      answers: { 'image_batches.create': creating({ active: [[104]] }) }
    });
    expect(env.error).toMatchObject({
      _tag: 'BadRequestError',
      message:
        'No image to generate: 1 letter plaques, 1 without an English meaning, 1 already being generated'
    });
    expect(env.queries.filter(isWrite)).toEqual([]);
  });

  it('counts a word another job took in between as active', async () => {
    const env = await inWorld(createImageBatch(input({ word_ids: [100, 103] }), 'admin'), {
      answers: {
        'image_batches.create': creating({ taken: 1 }),
        'openai_batches.claim_staged': []
      }
    });
    expect(env.value).toMatchObject({ queued_count: 1, skipped_active: 1 });
  });

  it('queues instant jobs under the batch’s own key', async () => {
    const instant = input({ word_ids: [100, 103], image_config: { transport: 'instant' } });
    const answers = { 'image_batches.create': creating() };
    const env = await inWorld(createImageBatch(instant, 'admin'), { answers });
    expect(env.events).toEqual(['publish akshara-image-batch-9: 1,2']);
    expect(env.sent('image_instant.message_id').map(({ params }) => params.at(-1))).toEqual([1, 2]);

    // what cannot be queued is told on the jobs, which can be retried
    const down = await inWorld(createImageBatch(instant, 'admin'), { answers, publishError: true });
    expect(down.value).toMatchObject({ batch_id: 9 });
    expect(down.sent('image_jobs.fail')[0]?.params).toEqual(
      expect.arrayContaining(['failed', 'not_queued', 1, 2, 'queued'])
    );
  });
});

// ---------------------------------------------------------------- sending to OpenAI

/** Flush with this many staged jobs to take in each chunk. */
const flushing = (chunks: number[], world: World = {}, input = {}) => {
  const left = [...chunks];
  const claim = ({ sql }: Query): Rows =>
    sql.startsWith('select')
      ? Array.from({ length: left.shift() ?? 0 }, (_, i) => [i + 1, `Prompt ${i + 1}`])
      : [];
  return inWorld(flushStagedImageJobs(input), {
    ...world,
    answers: { 'openai_batches.claim_staged': claim, ...world.answers }
  });
};

describe('flushStagedImageJobs', () => {
  it('waits for a full chunk, and has the rest sent a few minutes later', async () => {
    const env = await flushing([OPENAI_IMAGE_BATCH_CHUNK_SIZE - 1], {
      answers: { 'openai_batches.count_staged': [[39]] }
    });
    expect(env.value).toEqual({ submitted_batches: 0, submitted_jobs: 0 });
    expect(env.sentToOpenAi).toEqual([]);
    expect(env.sent('openai_batches.claim_staged').filter(isWrite)).toEqual([]);
    expect(env.events).toEqual(['flush in 300s']);
  });

  it('sends every full chunk, and schedules nothing without QStash', async () => {
    const env = await flushing([40, 40, 3], {
      qstash: false,
      answers: { 'openai_batches.count_staged': [[3]] }
    });
    expect(env.value).toEqual({ submitted_batches: 2, submitted_jobs: 80 });
    expect(env.events).toEqual([]);
  });

  it('records the batch and its jobs before anything is sent', async () => {
    const env = await flushing([2], {}, { drainAll: true, batchId: 9 });
    expect(env.value).toEqual({ submitted_batches: 1, submitted_jobs: 2 });
    const [select, insert, update] = env.sent('openai_batches.claim_staged');
    expect(select?.sql).toMatch(/"batch_id" = .*for update skip locked$/s);
    // a cancelled batch has no staged jobs, but for those started again since: they go out
    expect(select?.sql).not.toContain('agent_batches');
    const local = insert?.params[0];
    expect(insert?.params).toEqual(expect.arrayContaining(['submitting', 2]));
    expect(update?.params).toEqual(expect.arrayContaining(['submitted', local, 1, 2]));

    expect(env.sentToOpenAi).toEqual([
      {
        requests: [1, 2].map((id) => ({
          custom_id: `job-${id}`,
          prompt: `Prompt ${id}`,
          size: '1024x1024',
          quality: 'medium',
          background: 'transparent',
          output_format: 'webp'
        })),
        metadata: { akshara_local_batch_id: local }
      }
    ]);
    const [recorded] = env.sent('openai_batches.update');
    expect(recorded?.params).toEqual(
      expect.arrayContaining(['batch_1', 'file-in', 'validating', local])
    );
    expect(env.events).toEqual(['poll 0 in 180s']);
  });

  it('never sends jobs again whose batch OpenAI may have made', async () => {
    const env = await flushing(
      [40, 40],
      {
        createError: downTime('createImageBatch'),
        answers: { 'openai_batches.count_staged': [[40]] }
      },
      { drainAll: true }
    );
    // the second chunk stays staged for a later flush
    expect(env.value).toEqual({ submitted_batches: 0, submitted_jobs: 0 });
    expect(env.sent('openai_batches.claim_staged', 'insert')).toHaveLength(1);
    const local = env.sent('openai_batches.claim_staged', 'insert')[0]?.params[0];
    const [batch] = env.sent('openai_batches.update');
    expect(batch?.params).toEqual(
      expect.arrayContaining(['failed', expect.stringContaining(`akshara_local_batch_id ${local}`)])
    );
    const [jobs] = env.sent('image_jobs.fail');
    expect(jobs?.params).toEqual(
      expect.arrayContaining(['failed', 'submission_failed', 'submitted'])
    );
    expect(env.queries.some(({ params }) => params.includes('staged') && params.length > 40)).toBe(
      false
    );
    expect(env.events).toEqual(['flush in 300s']);
  });

  it('fails the jobs of a refused request with the reason, and goes on', async () => {
    const env = await flushing(
      [1, 1],
      { createError: BadRequestError.make({ message: 'job-1: blank prompt' }) },
      { drainAll: true }
    );
    expect(env.sent('image_jobs.fail').map(({ params }) => params)).toEqual([
      expect.arrayContaining(['invalid_request', 'job-1: blank prompt']),
      expect.arrayContaining(['invalid_request', 'job-1: blank prompt'])
    ]);
  });

  it('cancels a batch at OpenAI that cannot be recorded here', async () => {
    const env = await flushing(
      [1],
      { answers: { 'openai_batches.update': new Error('gone') } },
      { drainAll: true }
    );
    expect(env.value).toEqual({ submitted_batches: 0, submitted_jobs: 0 });
    // tried three times before giving up
    expect(env.events.slice(0, 4)).toEqual([
      ...Array.from({ length: 3 }, () => 'db down openai_batches.update'),
      'cancel batch_1'
    ]);
    expect(env.events).not.toContain('poll 0 in 180s');
  });
});

describe('a batch that cannot be sent as claimed', () => {
  it('fails only the jobs without a prompt, and sends the rest of the chunk', async () => {
    const staged = [
      [1, 'Prompt 1'],
      [2, '  \n'],
      [3, 'Prompt 3']
    ];
    const env = await inWorld(flushStagedImageJobs({ drainAll: true }), {
      answers: {
        'openai_batches.claim_staged': ({ sql }) =>
          sql.startsWith('select') ? staged.splice(0) : []
      }
    });
    expect(env.value).toEqual({ submitted_batches: 1, submitted_jobs: 2 });
    expect(env.sentToOpenAi[0]?.requests.map(({ custom_id }) => custom_id)).toEqual([
      'job-1',
      'job-3'
    ]);
    const [failed, submitted] = env.sent('openai_batches.claim_staged', 'update "word_image_jobs"');
    expect(failed?.params).toEqual(expect.arrayContaining(['failed', 'invalid_request', 2]));
    expect(submitted?.params).toEqual(expect.arrayContaining(['submitted', 1, 3]));
    expect(submitted?.params).not.toContain(2);
    const [recorded] = env.sent('openai_batches.claim_staged', 'insert');
    expect(recorded?.params).toEqual(expect.arrayContaining(['submitting', 2]));
    expect(env.sent('image_jobs.fail')).toEqual([]);
  });

  it('cancels a batch at OpenAI that was given up here while it was being sent', async () => {
    const env = await flushing(
      [1],
      { answers: { 'openai_batches.update': [] } },
      { drainAll: true }
    );
    expect(env.value).toEqual({ submitted_batches: 0, submitted_jobs: 0 });
    expect(env.events).toEqual(['cancel batch_1']);
    expect(env.sent('image_jobs.fail')[0]?.params).toEqual(
      expect.arrayContaining(['submission_not_recorded', 'submitted'])
    );
  });
});

// ---------------------------------------------------------------- polling

/** Jobs 5 and 6 wait for their pictures; saving one leaves `unsaved` behind. */
const polling = (over: Answers = {}, unsaved = 0) =>
  ({
    'openai_batches.jobs': [
      [5, 'submitted'],
      [6, 'submitted']
    ],
    'openai_batches.claim_job': [jobRow({ transport: 'openai_batch' })],
    'openai_batches.count_unsaved': [[unsaved]],
    ...over
  }) satisfies Answers;
const statusesOf = (queries: Query[]) =>
  queries.map(({ params }) =>
    params.find((p) => /^(in_progress|completed|expired|failed)$/.test(String(p)))
  );

describe('pollOpenAiBatch', () => {
  it('plans the next poll while OpenAI is still at it', async () => {
    const env = await inWorld(pollOpenAiBatch(LOCAL, 3), {
      snapshot: { status: 'finalizing', output_file_id: null }
    });
    expect(env.value).toEqual({
      local_batch_id: LOCAL,
      status: 'finalizing',
      openai_status: 'finalizing',
      completed: 1,
      failed: 1
    });
    expect(env.events).toEqual(['poll 4 in 180s']);
    expect(env.sent('openai_batches.update')[1]?.params[0]).toBe(4);
  });

  it('keeps one chain of polls: a late duplicate or a check by hand plans none', async () => {
    const snapshot = { status: 'in_progress', output_file_id: null } as const;
    const late = await inWorld(pollOpenAiBatch(LOCAL, 2), { snapshot });
    const byHand = await inWorld(pollOpenAiBatch(LOCAL, 0, { scheduled: false }), { snapshot });
    for (const { events, value } of [late, byHand]) {
      expect(value).toMatchObject({ openai_status: 'in_progress' });
      expect(events).toEqual([]);
    }
  });

  it('asks again later when OpenAI cannot be reached, but tells an admin', async () => {
    const snapshot = downTime('retrieveBatch');
    const scheduled = await inWorld(pollOpenAiBatch(LOCAL, 3), { snapshot });
    expect(scheduled.value).toMatchObject({ status: 'in_progress', openai_status: null });
    expect(scheduled.events).toEqual(['poll 4 in 180s']);
    const byHand = await inWorld(pollOpenAiBatch(LOCAL, 3, { scheduled: false }), { snapshot });
    expect(byHand.error).toMatchObject({ _tag: 'AiProviderError' });
  });

  it.each(['completed', 'expired', 'cancelled', 'failed'] as const)(
    'saves the pictures of a batch that is %s, and fails only the jobs without one',
    async (status) => {
      const env = await inWorld(pollOpenAiBatch(LOCAL, 3), {
        snapshot: { status, output_file_id: null, error_file_id: 'file-err' },
        errors: [picture(5)],
        answers: polling()
      });
      expect(env.value).toMatchObject({ status, openai_status: status });
      expect(env.events).toEqual([
        'download',
        'resize 512 trimmed',
        'upload',
        'uncache text_lesson_info_v2:7'
      ]);
      const [cost] = env.sent('image_jobs.record_picture');
      expect(cost?.params).toContain(IMAGE_ESTIMATED_COST_USD.openai_batch);
      const [failed] = env.sent('image_jobs.fail');
      expect(failed?.params).toEqual(expect.arrayContaining([status, 6, 'submitted']));
      expect(env.sent('image_jobs.fail')).toHaveLength(1);
      // final only once everything is saved
      const updates = env.sent('openai_batches.update');
      expect(statusesOf(updates.slice(0, 1))).toEqual(['in_progress']);
      expect(updates.at(-1)?.params).toContain(status);
    }
  );

  it('reads failed lines from the output file too, and prefers a picture over a failure', async () => {
    const env = await inWorld(pollOpenAiBatch(LOCAL, 3), {
      outputs: [refusal(6), refusal(null), refusal(5)],
      errors: [picture(5)],
      answers: polling()
    });
    expect(env.sent('image_jobs.fail').map(({ params }) => params)).toEqual([
      expect.arrayContaining(['moderation_blocked', 'The prompt was refused', 6])
    ]);
    expect(env.events).toContain('upload');
  });

  it('tells why OpenAI refused the whole batch, and downloads nothing without files', async () => {
    const env = await inWorld(pollOpenAiBatch(LOCAL, 3), {
      snapshot: { status: 'failed', output_file_id: null, errors: 'billing_hard_limit_reached' },
      answers: polling()
    });
    expect(env.events).toEqual([]);
    expect(env.sent('image_jobs.fail')[0]?.params).toContain(
      'OpenAI refused the batch: billing_hard_limit_reached'
    );
  });

  it('does nothing for a finished batch, or a job another poll has taken', async () => {
    const finished = await inWorld(pollOpenAiBatch(LOCAL, 3), {
      answers: { 'openai_batches.find': [openaiRow({ status: 'completed' })] }
    });
    expect(finished.value).toMatchObject({ status: 'completed', openai_status: null });
    expect(finished.queries.filter(isWrite)).toEqual([]);

    const taken = await inWorld(pollOpenAiBatch(LOCAL, 3), {
      outputs: [picture(5), picture(6)],
      answers: polling({ 'openai_batches.claim_job': [] }, 2)
    });
    expect(taken.events).toEqual(['download', 'poll 4 in 180s']);
    const [claim] = taken.sent('openai_batches.claim_job');
    expect(claim?.sql).toMatch(
      /"openai_batch_local_id" = \$\d+ and \("word_image_jobs"\."status" = \$\d+ or \("word_image_jobs"\."status" = \$\d+ and "word_image_jobs"\."updated_at" < \$\d+\)\)/
    );
    // not over for us: the status stays, so the next poll looks again
    expect(taken.value).toMatchObject({ status: 'in_progress', openai_status: 'completed' });
  });

  it('gives a picture back for the next poll when storage is away, not when it is no picture', async () => {
    const away = await inWorld(pollOpenAiBatch(LOCAL, 3), {
      outputs: [picture(5), refusal(6)],
      uploadError: true,
      answers: polling({}, 1)
    });
    expect(away.sent('openai_batches.release_job')[0]?.params).toEqual(
      expect.arrayContaining(['submitted', 5, 'processing'])
    );
    expect(away.events.at(-1)).toBe('poll 4 in 180s');
    const broken = await inWorld(pollOpenAiBatch(LOCAL, 3), {
      outputs: [picture(5), refusal(6)],
      resizeError: true,
      answers: polling()
    });
    expect(broken.sent('openai_batches.release_job')).toEqual([]);
    expect(broken.sent('image_jobs.fail').map(({ params }) => params)).toContainEqual(
      expect.arrayContaining(['unreadable_image', 5, 'processing'])
    );
  });

  it('gives up once its checks are used up', async () => {
    const env = await inWorld(pollOpenAiBatch(LOCAL, 95), {
      snapshot: { status: 'in_progress', output_file_id: null },
      answers: polling()
    });
    expect(env.events).toEqual([]);
    expect(env.sent('image_jobs.fail')[0]?.params).toContain('poll_exhausted');
    expect(env.sent('openai_batches.update').at(-1)?.params).toContain('failed');
  });
});

describe('rearmStaleOpenAiBatches', () => {
  const answers = {
    'openai_batches.lost_submissions': [],
    'openai_batches.rearm': [[LOCAL, 6]],
    'openai_batches.lost_flush': [[1]]
  };

  it('polls overdue batches again, and flushes jobs left staged', async () => {
    const env = await inWorld(rearmStaleOpenAiBatches(), { answers });
    expect(env.value).toEqual({ rearmed: 1 });
    expect(env.events).toEqual(['poll 6 in 1s', 'flush in 300s']);
    const [claim] = env.sent('openai_batches.rearm');
    // moved on in the same statement, so two calls at once schedule one poll
    expect(claim?.sql).toMatch(
      /^update "openai_batches" set "next_poll_at" = .*"status" not in .*"openai_batch_id" is not null and "openai_batches"\."next_poll_at" < /
    );
  });

  it('fails half-sent batches even without QStash, and schedules nothing then', async () => {
    const env = await inWorld(rearmStaleOpenAiBatches(), {
      qstash: false,
      answers: {
        'openai_batches.lost_submissions': [['lost-1']],
        'openai_batches.jobs': [[5, 'Prompt']]
      }
    });
    expect(env.value).toEqual({ rearmed: 0 });
    expect(env.sent('image_jobs.fail')[0]?.params).toEqual(
      expect.arrayContaining(['submission_lost', expect.stringContaining('lost-1'), 5])
    );
    expect(env.events).toEqual(['look for lost-1']);
  });

  const lostOne = {
    'openai_batches.lost_submissions': [['lost-1']],
    'openai_batches.jobs': [[5, 'Prompt']],
    'openai_batches.rearm': [],
    'openai_batches.lost_flush': []
  } satisfies Answers;

  it.each([
    ['in_progress', 'in_progress'],
    // its pictures still have to be read
    ['completed', 'validating']
  ] as const)('takes over a lost batch OpenAI has (%s) and polls it', async (status, stored) => {
    const env = await inWorld(rearmStaleOpenAiBatches(), {
      found: { batch_id: 'batch_7', input_file_id: 'file-7', status },
      answers: lostOne
    });
    expect(env.sent('image_jobs.fail')).toEqual([]);
    const [adopted, ...others] = env.sent('openai_batches.update');
    expect(others).toEqual([]);
    expect(adopted?.params).toEqual(
      expect.arrayContaining(['batch_7', 'file-7', stored, 'lost-1', 'submitting'])
    );
    expect(adopted?.sql).toContain('"openai_batch_id" is null');
    expect(env.events).toEqual(['look for lost-1', 'poll 0 in 1s']);
  });

  it('leaves a lost batch alone that its own function recorded meanwhile', async () => {
    const answers = { ...lostOne, 'openai_batches.update': [] };
    const adopting = await inWorld(rearmStaleOpenAiBatches(), {
      found: { batch_id: 'batch_7', input_file_id: 'file-7', status: 'validating' },
      answers
    });
    expect(adopting.events).toEqual(['look for lost-1']);
    const failing = await inWorld(rearmStaleOpenAiBatches(), { answers });
    expect(failing.sent('image_jobs.fail')).toEqual([]);
    expect(failing.sent('openai_batches.update')[0]?.sql).toContain('"openai_batch_id" is null');
  });

  it('counts a batch as lost when OpenAI cannot be asked', async () => {
    const env = await inWorld(rearmStaleOpenAiBatches(), {
      found: downTime('findBatchByLocalId'),
      answers: lostOne
    });
    expect(env.sent('image_jobs.fail')[0]?.params).toContain('submission_lost');
  });
});

describe('healImageQueueInBackground', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs at most once a minute, however many pages ask', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 3_600_000);
    const rounds = async () => (await inWorld(healImageQueueInBackground())).background.count;
    expect(await rounds()).toBe(1);
    expect(await rounds()).toBe(0);
    vi.setSystemTime(Date.now() + 59_000);
    expect(await rounds()).toBe(0);
    vi.setSystemTime(Date.now() + 1_000);
    expect(await rounds()).toBe(1);
  });

  it('is asked for by every page that shows pictures being made', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 24 * 3_600_000);
    const lessonJob = (status: ImageJob['status']) => ({
      'image_jobs.for_lesson': [
        [5, 100, 9, null, 'कथा', 'story', 'Draw', status, 'instant', true, null, null, null, 0]
      ]
    });
    const pages = [
      () => inWorld(listImageBatches(), { answers: { 'image_batches.list': [] } }),
      () =>
        inWorld(getStagedImageQueue(), {
          answers: { 'image_batches.staged_count': [[0]], 'image_batches.active_openai': [] }
        }),
      () => inWorld(listLessonImageJobs(7), { answers: lessonJob('submitted') })
    ];
    for (const page of pages) {
      vi.setSystemTime(Date.now() + 3_600_000);
      expect((await page()).background.count).toBe(1);
    }
    vi.setSystemTime(Date.now() + 3_600_000);
    const idle = await inWorld(listLessonImageJobs(7), { answers: lessonJob('applied') });
    expect(idle.background.count).toBe(0);
  });
});

describe('listImageBatches', () => {
  it('tells every word of each batch, to search by', async () => {
    const counts = [2, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0.02];
    const row = (id: number) => [id, 'Animals', '', true, null, null, NOW.toISOString(), ...counts];
    const env = await inWorld(listImageBatches(), {
      answers: {
        'image_batches.list': [row(9), row(10)],
        'image_batches.previews': [],
        'image_batches.words': [
          [9, 'कथा'],
          [9, 'कपिः']
        ]
      }
    });
    expect(env.value?.map(({ id, words, previews }) => ({ id, words, previews }))).toEqual([
      { id: 9, words: ['कथा', 'कपिः'], previews: [] },
      { id: 10, words: [], previews: [] }
    ]);
    const [words] = env.sent('image_batches.words');
    expect(words?.sql).toMatch(/^select distinct "batch_id", "word_snapshot"/);
    expect(words?.params).toEqual([9, 10]);
  });
});

// ---------------------------------------------------------------- the picture on its word

describe('runInstantImageJob', () => {
  const settled = (env: { sent: (operation: string, start?: string) => Query[] }) =>
    env.sent('image_jobs.settle', 'update "word_image_jobs"')[0]?.params;

  it('generates, saves and applies a picture, remembering the one it replaces', async () => {
    const env = await inWorld(runInstantImageJob(5, true));
    expect(env.value).toEqual({ job_id: 5, status: 'applied' });
    expect(env.events).toEqual([
      'generate Draw a story',
      'resize 512 trimmed',
      'upload',
      'uncache text_lesson_info_v2:7'
    ]);
    const [claim] = env.sent('image_instant.claim');
    expect(claim?.sql).toContain('"attempts" = "word_image_jobs"."attempts" + 1');
    expect(claim?.params).toEqual(expect.arrayContaining([5, 'instant', 'queued', 'processing']));
    expect(env.sent('image_jobs.insert_asset')[0]?.params).toContain('story (कथा)');
    const locks = env.sent('image_jobs.settle').filter(({ sql }) => sql.endsWith('for update'));
    expect(locks.map(({ sql }) => /from "(\w+)"/.exec(sql)?.[1])).toEqual([
      'text_lessons',
      'word_image_jobs'
    ]);
    expect(env.sent('image_jobs.settle', 'update "text_lesson_words"')[0]?.params).toEqual(
      expect.arrayContaining([55, 100, 7])
    );
    expect(env.sent('image_jobs.settle', 'update "text_lessons"')).toHaveLength(1);
    expect(settled(env)).toEqual(expect.arrayContaining(['applied', 8, 5]));
    // revision 4 → 5 changed no word: proposals made for 4 can still be accepted, older ones not
    const [carried] = env.sent('image_jobs.settle', 'update "word_batch_items"');
    expect(carried?.sql).toMatch(
      /"text_lesson_id" = \$2 and .*"status" = \$3 and .*"based_on_revision" = \$4/
    );
    expect(carried?.params).toEqual([5, 7, 'proposed', 4]);
  });

  it('applies a picture whose meaning was only typed another way', async () => {
    const env = await inWorld(runInstantImageJob(5, true), {
      answers: {
        'image_jobs.settle': settling({
          word: { text_en: ' Story ', image_id: null },
          job: { initial_image_id: null }
        })
      }
    });
    expect(settled(env)).toContain('applied');
  });

  it.each<[string, Settling, RegExp | null]>([
    ['the job is not applied by itself', { job: { auto_apply: false } }, null],
    ['the word was deleted', { wordId: null }, /deleted/],
    ['the job let go of its deleted word', { wordId: null, job: { auto_apply: false } }, /deleted/],
    [
      'its word is only proposed',
      { wordId: null, job: { auto_apply: false, word_batch_item_id: 21 } },
      null
    ],
    ['the word is another one now', { word: { word: 'कपिः' } }, /कपिः/],
    ['the word means something else now', { word: { text_en: 'speech' } }, /meaning changed/],
    ['the word was given another picture', { word: { image_id: 12 } }, /image was changed/],
    ['the word’s picture was taken off', { word: { image_id: null } }, /image was changed/],
    [
      'the word was given its first picture',
      { job: { initial_image_id: null } },
      /image was changed/
    ],
    [
      'the batch was cancelled meanwhile',
      { job: { auto_apply: false, error_code: 'batch_cancelled' } },
      /batch was cancelled before/
    ]
  ])('keeps the paid picture for a review when %s', async (_when, state, reason) => {
    const env = await inWorld(runInstantImageJob(5, true), {
      answers: { 'image_jobs.settle': settling(state) }
    });
    const params = settled(env);
    expect(params).toContain('ready_for_review');
    if (reason) expect(params).toContainEqual(expect.stringMatching(reason));
    else expect(params?.slice(1, 3)).toEqual([null, null]);
    expect(env.sent('image_jobs.settle', 'update "word_batch_items"')).toEqual([]);
    expect(env.sent('image_jobs.settle', 'update "text_lesson_words"')).toEqual([]);
    expect(env.events).not.toContain('delete file');
  });

  it('looks again when the proposal is accepted while the picture is being saved', async () => {
    let reads = 0;
    const before = settling({ wordId: null, lockedWordId: 100 });
    const after = settling();
    const env = await inWorld(runInstantImageJob(5, true), {
      answers: {
        'image_jobs.settle': (query) => {
          if (query.sql.includes('left join "text_lesson_words"')) reads++;
          const answer = reads === 1 ? before : after;
          return answer instanceof Function ? answer(query) : [];
        }
      }
    });
    expect(reads).toBe(2);
    expect(settled(env)).toContain('applied');
  });

  it('throws the picture away when its job was cancelled meanwhile', async () => {
    const env = await inWorld(runInstantImageJob(5, true), {
      answers: { 'image_jobs.settle': settling({ job: { status: 'cancelled' } }) }
    });
    expect(env.sent('image_jobs.settle', 'update "text_lesson_words"')).toEqual([]);
    expect(env.events.at(-1)).toBe('delete file');
  });

  it('goes on with a picture an earlier run saved, without paying again', async () => {
    const env = await inWorld(runInstantImageJob(5, true), {
      answers: { 'image_instant.claim': [jobRow({ image_asset_id: 55, attempts: 2 })] }
    });
    expect(env.events).toEqual(['uncache text_lesson_info_v2:7']);
    expect(settled(env)).toContain('applied');
  });

  it('makes no picture for a job its cancelled batch held back', async () => {
    const env = await inWorld(runInstantImageJob(5, true), {
      answers: { 'image_instant.claim': [jobRow({ error_code: 'batch_cancelled' })] }
    });
    expect(env.value).toEqual({ job_id: 5, status: 'cancelled' });
    expect(env.events).toEqual([]);
    // claiming a job whose function died does not wipe the mark
    const [claim] = env.sent('image_instant.claim');
    expect(claim?.sql).toMatch(/"error_code" = case when .*"error_code" = \$\d+\s+then/);
    expect(claim?.params).toContain('batch_cancelled');
  });

  it('skips a job already taken, and has QStash come back while another run is alive', async () => {
    const unclaimed = (status: ImageJob['status']): World => ({
      answers: { 'image_instant.claim': [], 'image_jobs.find': [jobRow({ status })] }
    });
    const done = await inWorld(runInstantImageJob(5, true), unclaimed('applied'));
    expect(done.value).toEqual({ job_id: 5, status: 'skipped' });
    const alive = await inWorld(runInstantImageJob(5, true), unclaimed('processing'));
    expect(alive.error).toMatchObject({ _tag: 'QueueError' });
  });

  it('goes back to the queue only while uncancelled when a retry may help, else ends', async () => {
    const generateError = downTime('generateImage');
    const world = (attempts: number, requeued: Rows): World => ({
      generateError,
      answers: {
        'image_instant.claim': [jobRow({ attempts })],
        'image_instant.requeue': requeued,
        'image_jobs.find': [jobRow({ status: 'failed' })]
      }
    });
    const again = await inWorld(runInstantImageJob(5, true), world(1, [[5]]));
    expect(again.error).toMatchObject({ _tag: 'AiProviderError' });
    const [requeue] = again.sent('image_instant.requeue');
    expect(requeue?.params).toEqual(expect.arrayContaining(['queued', 'timeout', 5, 'processing']));
    // asked of the job, not its batch: one started again after a cancel goes on
    expect(requeue?.sql).toMatch(/"error_code" is null or "word_image_jobs"\."error_code" <> /);
    expect(requeue?.sql).not.toContain('agent_batches');

    const cancelled = await inWorld(runInstantImageJob(5, true), world(1, []));
    expect(cancelled.error).toBeUndefined();
    expect(cancelled.sent('image_instant.cancelled')).toHaveLength(1);

    const last = await inWorld(runInstantImageJob(5, true), world(3, []));
    expect(last.sent('image_jobs.fail')[0]?.params).toEqual(
      expect.arrayContaining(['AiProviderError', 'timeout'])
    );
    const local = await inWorld(runInstantImageJob(5, false), world(1, []));
    expect(local.sent('image_instant.requeue')).toEqual([]);
  });

  it('does not ask again for a prompt the provider refused', async () => {
    const refused = Object.assign(new Error('safety system'), { isRetryable: false });
    const env = await inWorld(runInstantImageJob(5, true), {
      generateError: AiProviderError.make({ operation: 'generateImage', cause: refused })
    });
    expect(env.sent('image_jobs.fail')[0]?.params).toContain('safety system');
  });

  it('removes the file when its row cannot be written', async () => {
    const env = await inWorld(runInstantImageJob(5, false), {
      answers: { 'image_jobs.insert_asset': new Error('gone') }
    });
    expect(env.events.slice(2)).toEqual([
      'upload',
      'db down image_jobs.insert_asset',
      'delete file'
    ]);
  });
});

// ---------------------------------------------------------------- review

/** The transaction of a review action: the job, its lesson and its word (with picture `onWord`). */
const reviewing =
  (over: Partial<ImageJob>, onWord: number | null = 8, others: Rows = []): Answer =>
  ({ sql }) => {
    if (sql.startsWith('update "word_image_jobs"')) return [[5, 9, 'openai_batch', 'staged']];
    if (sql.includes('inner join "text_lesson_words"')) return over.word_id === null ? [] : [[7]];
    if (sql.includes('from "text_lessons"')) return [[7, 2, 4]];
    if (sql.startsWith('select') && sql.includes('from "word_image_jobs"')) {
      return sql.endsWith('for update') ? [jobRow(over)] : others;
    }
    if (sql.includes('from "text_lesson_words"')) return [[100, onWord]];
    if (sql.startsWith('update "text_lesson_words"')) return [[100]];
    if (sql.startsWith('update "text_lessons"')) return [[5]];
    return [];
  };
const READY = { status: 'ready_for_review', image_asset_id: 55, cost: 0.01 } as const;

describe('reviewing a picture', () => {
  it('approves it onto its word', async () => {
    const env = await inWorld(approveImageJob({ jobId: 5, userId: 'admin' }), {
      answers: { 'image_jobs.approve': reviewing(READY) }
    });
    expect(env.value).toEqual({
      applied: true,
      word_id: 100,
      lesson_id: 7,
      revision: 5,
      image_asset_id: 55
    });
    expect(env.sent('image_jobs.approve', 'update "word_image_jobs"')[0]?.params).toEqual(
      expect.arrayContaining(['applied', 8, 'admin'])
    );
    expect(env.sent('image_jobs.approve', 'update "word_batch_items"')[0]?.params).toEqual([
      5,
      7,
      'proposed',
      4
    ]);
    expect(env.events).toEqual(['uncache text_lesson_info_v2:7']);
  });

  it.each<[Partial<ImageJob>, RegExp]>([
    [{ status: 'applied', image_asset_id: 55 }, /No image waits/],
    [{ ...READY, word_id: null }, /deleted/],
    [{ ...READY, word_id: null, word_batch_item_id: 21 }, /Accept the proposed word/]
  ])('does not approve %j', async (over, message) => {
    const env = await inWorld(approveImageJob({ jobId: 5, userId: 'admin' }), {
      answers: { 'image_jobs.approve': reviewing(over) }
    });
    expect(env.error).toMatchObject({
      _tag: 'BadRequestError',
      message: expect.stringMatching(message)
    });
    expect(env.queries.filter(isWrite)).toEqual([]);
  });

  it('rejects one and deletes it, but never one reused from another lesson', async () => {
    const reject = (over: Partial<ImageJob>) =>
      inWorld(rejectImageJob({ jobId: 5, userId: 'admin' }), {
        answers: { 'image_jobs.reject': reviewing(over) }
      });
    const own = await reject(READY);
    expect(own.value).toEqual({ rejected: true, reverted: false });
    const [rejected] = own.sent('image_jobs.reject', 'update "word_image_jobs"');
    // given up by the job first, or the picture would count as used
    expect(rejected?.sql).toContain('set "image_asset_id" = $1');
    expect(rejected?.params.slice(0, 3)).toEqual([null, 'rejected', 'admin']);
    expect(own.events).toEqual(['delete file']);
    expect((await reject({ ...READY, cost: 0 })).events).toEqual([]);
  });

  it('takes an applied one back only when asked, and only if it is still on the word', async () => {
    const applied = { ...READY, status: 'applied', replaced_image_id: 8 } as const;
    const revert = (onWord: number, revertIfApplied = true) =>
      inWorld(rejectImageJob({ jobId: 5, userId: 'admin', revertIfApplied }), {
        answers: { 'image_jobs.reject': reviewing(applied, onWord) }
      });
    expect((await revert(55, false)).error).toMatchObject({ _tag: 'BadRequestError' });
    const back = await revert(55);
    expect(back.value).toEqual({ rejected: true, reverted: true });
    expect(back.sent('image_jobs.reject', 'update "text_lesson_words"')[0]?.params).toContain(8);
    const changed = await revert(99);
    expect(changed.value).toEqual({ rejected: true, reverted: false });
    expect(changed.sent('image_jobs.reject', 'update "text_lesson_words"')).toEqual([]);
  });

  it('makes one again from another prompt, unless one is on its way for the word', async () => {
    const regenerate = (answer: Answer) =>
      inWorld(regenerateImageJob({ jobId: 5, prompt: ' Two monkeys ' }), {
        answers: { 'image_jobs.regenerate': answer, 'openai_batches.claim_staged': [] }
      });
    const env = await regenerate(reviewing(READY));
    expect(env.value).toEqual({ job_id: 5, status: 'staged', transport: 'openai_batch' });
    const [restart] = env.sent('image_jobs.regenerate', 'update "word_image_jobs"');
    expect(restart?.params).toEqual(expect.arrayContaining(['queued', 'Two monkeys']));
    expectFreshStart(restart);
    // a cancelled batch stays cancelled: the rest of its jobs are not asked for again
    expect(env.sent('image_jobs.regenerate', 'update "agent_batches"')).toEqual([]);
    expect(env.events).toEqual(['delete file']);

    for (const busy of [reviewing({ status: 'submitted' }), reviewing(READY, 8, [[6]])]) {
      const refused = await regenerate(busy);
      expect(refused.error).toMatchObject({ _tag: 'ConflictError' });
      expect(refused.queries.filter(isWrite)).toEqual([]);
    }
  });
});

describe('queueSingleWordImage', () => {
  it('notes the picture the word has, so one chosen meanwhile is not replaced', async () => {
    const env = await inWorld(queueSingleWordImage({ wordId: 100 }), {
      answers: {
        'image_jobs.single_word': [[100, 'कथा', 'story', 8, 7, 2, 1]],
        'image_jobs.queue_single': [[5, null, 'openai_batch', 'staged']],
        'openai_batches.claim_staged': []
      }
    });
    expect(env.value).toMatchObject({ job_id: 5, already_active: false });
    const [job] = env.sent('image_jobs.queue_single', 'insert');
    expect(insertedColumn(job, 'initial_image_id')).toEqual([8]);
  });
});

describe('detachJobsOfDeletedWords', () => {
  it('cancels what was not sent, and lets go of what is on its way', async () => {
    const { tx, queries } = recordingTransaction();
    await detachJobsOfDeletedWords(tx, []);
    expect(queries).toEqual([]);
    await detachJobsOfDeletedWords(tx, [100, 101]);
    const [cancel, detach, ...others] = queries;
    expect(others).toEqual([]);
    for (const query of [cancel, detach]) {
      expect(query?.sql).toMatch(
        /^update "word_image_jobs" set "word_batch_item_id" = \$1, "word_id" = \$2/
      );
      expect(query?.params.slice(0, 2)).toEqual([null, null]);
      expect(query?.params).toEqual(expect.arrayContaining([false, 100, 101]));
    }
    expect(cancel?.params).toEqual(
      expect.arrayContaining(['cancelled', 'The word was deleted', 'staged', 'queued'])
    );
    expect(cancel?.params).not.toContain('submitted');
    expect(detach?.params).toEqual(expect.arrayContaining(['submitted', 'processing']));
    expect(detach?.sql).not.toMatch(/set .*"status" = .* where/);
  });
});

// ---------------------------------------------------------------- control

describe('retryImageBatchJobs', () => {
  const retrying =
    (active: Rows): Answer =>
    ({ sql, params }) => {
      if (sql.startsWith('select')) {
        return sql.endsWith('for update')
          ? [
              [1, 9, 'openai_batch', 100],
              [2, 9, 'instant', 101],
              [3, 9, 'instant', 102]
            ]
          : active;
      }
      if (!sql.startsWith('update "word_image_jobs"')) return [];
      const transport = params.includes('instant') ? 'instant' : 'openai_batch';
      return params.filter((p) => p === 1 || p === 2 || p === 3).map((id) => [id, 9, transport]);
    };

  it('sends jobs again as they were, but not for a word another job is drawing', async () => {
    const env = await inWorld(retryImageBatchJobs({ batchId: 9 }), {
      answers: { 'image_batches.retry': retrying([[77, 102]]), 'openai_batches.claim_staged': [] }
    });
    expect(env.value).toEqual({ requeued: 2, skipped_active: 1, flushed_batches: 0 });
    expect(env.events).toEqual(['publish akshara-image-batch-9: 2']);
    const [found] = env.sent('image_batches.retry');
    expect(found?.sql).toMatch(/"word_id" is not null.*for update$/);
    expect(found?.params).toEqual(expect.arrayContaining([9, 'failed', 'cancelled', 'processing']));
    const [staged] = env.sent('image_batches.retry', 'update "word_image_jobs"');
    expect(staged?.params).toEqual(expect.arrayContaining(['openai_batch', 'staged', 1]));
    expectFreshStart(staged);
    // a cancelled batch stays cancelled: only these jobs go on
    expect(env.sent('image_batches.retry', 'update "agent_batches"')).toEqual([]);
  });

  it('leaves out jobs OpenAI may be making already, unless told otherwise', async () => {
    const retry = async (allowUncertainSubmissions?: boolean) => {
      const env = await inWorld(retryImageBatchJobs({ batchId: 9, allowUncertainSubmissions }), {
        answers: { 'image_batches.retry': [] }
      });
      return env.sent('image_batches.retry')[0];
    };
    for (const blocked of [await retry(), await retry(false)]) {
      expect(blocked?.sql).toMatch(
        /"error_code" is null or "word_image_jobs"\."error_code" not in \(\$\d+, \$\d+\)/
      );
      expect(blocked?.params).toEqual(
        expect.arrayContaining(['submission_failed', 'submission_lost'])
      );
    }
    const allowed = await retry(true);
    expect(allowed?.sql).not.toMatch(/where .*"error_code"/);
    expect(allowed?.params).not.toContain('submission_lost');
  });

  it('can move every job to the other transport', async () => {
    const env = await inWorld(retryImageBatchJobs({ batchId: 9, transport: 'instant' }), {
      answers: { 'image_batches.retry': retrying([]) }
    });
    expect(env.events).toEqual(['publish akshara-image-batch-9: 1,2,3']);
  });
});

describe('cancelImageBatch', () => {
  it('sweeps unsent jobs even on a repeat cancel, and stops its own batches at OpenAI', async () => {
    const env = await inWorld(cancelImageBatch(9), {
      answers: {
        'image_batches.find': [batchRow({ cancelled_at: NOW })],
        'image_batches.cancel': [],
        'image_batches.own_openai': [[LOCAL, 'batch_1']],
        'image_batches.openai_cancelling': []
      }
    });
    expect(env.value).toEqual({ cancelled: true, openai_batches_cancelled: 1 });
    const [lock, sweep, mark, ...rest] = env.sent('image_batches.cancel');
    expect(rest).toEqual([]);
    expect(lock?.sql).toMatch(/^select .*for update$/);
    expect(sweep?.params).toEqual(expect.arrayContaining(['cancelled', 9, 'staged', 'queued']));
    expect(sweep?.params).not.toContain('submitted');
    // what cannot be stopped any more waits for a review when it comes
    expect(mark?.sql).toMatch(
      /^update "word_image_jobs" set "auto_apply" = \$1, "error_code" = \$2/
    );
    expect(mark?.params.slice(0, 2)).toEqual([false, 'batch_cancelled']);
    expect(mark?.params.slice(-3)).toEqual([9, 'submitted', 'processing']);
    expect(env.events).toEqual(['unpublish akshara-image-batch-9', 'cancel batch_1']);
    // shared with other batches: left alone
    expect(env.sent('image_batches.own_openai')[0]?.sql).toMatch(/having bool_and\(/);
    // not final yet: the pictures made by now still have to be read
    expect(env.sent('image_batches.openai_cancelling')[0]?.params[0]).toBe('cancelling');
  });

  it('knows image batches only', async () => {
    const env = await inWorld(cancelImageBatch(9), { answers: { 'image_batches.find': [] } });
    expect(env.error).toMatchObject({ _tag: 'NotFoundError' });
    expect(env.sent('image_batches.find')[0]?.params).toEqual(expect.arrayContaining([9, 'image']));
  });
});

describe('deleteImageBatch', () => {
  const withJobs = (rows: Rows): World => ({
    answers: { 'image_batches.delete': ({ sql }) => (sql.startsWith('select') ? rows : []) }
  });

  it('refuses while pictures are being made', async () => {
    const env = await inWorld(deleteImageBatch(9), withJobs([['submitted', null, 0]]));
    expect(env.error).toMatchObject({ _tag: 'BadRequestError' });
    expect(env.queries.filter(isWrite)).toEqual([]);
  });

  it('deletes the pictures nobody took, not applied or reused ones', async () => {
    const env = await inWorld(
      deleteImageBatch(9),
      withJobs([
        ['ready_for_review', 55, 0.01],
        ['ready_for_review', 71, 0],
        ['applied', 56, 0.01],
        ['failed', null, 0]
      ])
    );
    expect(env.value).toEqual({ deleted: true });
    const deleted = env.sent('image_jobs.delete_unreferenced', 'delete');
    expect(deleted.map(({ params }) => params[0])).toEqual([55]);
  });
});
