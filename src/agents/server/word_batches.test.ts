import { Effect, Layer } from 'effect';
import { getTableColumns, type InferSelectModel } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as schema from '~/db/schema';
import { agent_batches, agent_chats, word_batch_items } from '~/db/schema';
import { STALE_RUN_MS } from '~/agents/batch';
import type { AgentUIMessage } from '~/agents/ui_message';
import {
  create_word_batch_input_schema,
  DEFAULT_WORD_BATCH_CONFIG,
  DEFAULT_WORD_BATCH_PROMPT,
  MAX_WORD_BATCH_LESSONS,
  PLAQUE_FALLBACK_TOOL_CALL_ID
} from '~/agents/word_batch';
import type { ProposeLessonWordsOutput } from '~/agents/word_creator/schemas';
import { AiProvider } from '~/effect/ai';
import { BackgroundWork } from '~/effect/background';
import { AppConfig } from '~/effect/config';
import { Database } from '~/effect/database';
import { DictClient } from '~/effect/dict';
import { DatabaseError, DictError, QueueError } from '~/effect/errors';
import { ImageProcessor } from '~/effect/image';
import { OpenAiBatchClient } from '~/effect/openai_batch';
import { QStashPublisher } from '~/effect/qstash';
import { RedisClient } from '~/effect/redis';
import { ObjectStorage } from '~/effect/storage';
import { recordingTransaction } from './fake_database';
import type { startAgentTurn } from './run_turn';
import {
  acceptWordBatchItem,
  bulkAcceptWordBatchItems,
  cancelWordBatch,
  createWordBatch,
  deleteWordBatch,
  getWordBatch,
  prepareSteerWordBatchItem,
  recommendedWords,
  rejectWordBatchItem,
  restoreWordBatchItem,
  runWordBatchItem
} from './word_batches';
import { enqueueCoupledWordImage } from './coupled_images';
import type { WordBatchHooks } from './word_batch_hooks';
import { followNewWordChatProposal } from './word_batch_settle';

type TurnInput = Parameters<typeof startAgentTurn>[0];
type Turns = { inputs: TurnInput[]; error: string | null };
const turns = vi.hoisted((): Turns => ({ inputs: [], error: null }));
// A turn saves through the app's own runtime, which would reach a real database and model.
// oxlint-disable-next-line anti-slop/no-module-mocking -- see above
vi.mock('./run_turn', () => ({
  startAgentTurn: (input: TurnInput) =>
    Effect.sync(() => {
      turns.inputs.push(input);
      return { toClient: null, done: Promise.resolve({ error: turns.error, aborted: false }) };
    })
}));

// ---------------------------------------------------------------- fakes

type Query = { operation: string; sql: string; params: unknown[] };
type Rows = readonly (readonly unknown[])[];
type Answer = Rows | ((query: Query) => Rows);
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
type Batch = InferSelectModel<typeof agent_batches>;
type Item = InferSelectModel<typeof word_batch_items>;

const batchRow = (over: Partial<Batch> = {}) =>
  rowOf(agent_batches, {
    id: 9,
    kind: 'word',
    title: 'Svara',
    user_id: 'admin',
    model: 'gemini-4-helium',
    prompt: 'Find words',
    reference: 'none',
    font_family: null,
    reuse_config: null,
    auto_accept: false,
    word_config: DEFAULT_WORD_BATCH_CONFIG,
    image_config: null,
    parallelism: 2,
    budget_usd: null,
    cancelled_at: null,
    created_at: NOW,
    ...over
  });

const itemRow = (over: Partial<Item> = {}) =>
  rowOf(word_batch_items, {
    id: 21,
    batch_id: 9,
    text_lesson_id: 7,
    status: 'running',
    chat_id: null,
    tool_call_id: null,
    proposal: null,
    based_on_revision: null,
    applied_revision: null,
    applied_word_ids: null,
    cost: 0,
    error: null,
    attempts: 1,
    qstash_message_id: null,
    started_at: NOW,
    finished_at: null,
    reviewed_by: null,
    reviewed_at: null,
    created_at: NOW,
    ...over
  });

type ProposedWord = ProposeLessonWordsOutput['words'][number];
const word = (text: string, text_en: string, over: Partial<ProposedWord> = {}): ProposedWord => ({
  word: text,
  text_en,
  recommended: true,
  syllable_count: 2,
  match_position: 'prefix',
  matched_indices: [0],
  already_in_lesson: false,
  in_dict: true,
  cross_lesson_match: null,
  warnings: [],
  ...over
});
const proposalOf = (words: ProposedWord[], over: Partial<ProposeLessonWordsOutput> = {}) => ({
  ok: true,
  lesson_id: 7,
  lesson_text: 'क',
  base_word_script_id: 1,
  lang_id: 2,
  summary: '',
  words,
  errors: [],
  warnings: [],
  ...over
});
const PROPOSAL = proposalOf([
  word('कथा', 'story'),
  word('कपिः', 'monkey'),
  word('करः', 'hand', { recommended: false })
]);

/** Lesson 7 (क, Sanskrit) at revision 4, empty, with item 21 waiting on it; saving gives 5. */
type World = {
  item?: Partial<Item>;
  batch?: Partial<Batch>;
  /** The lesson's revision when read, and when locked */
  revision?: number;
  lockedRevision?: number;
  /** The item's status under the lock */
  lockedStatus?: Item['status'];
  /** id, word, order, image_id, audio_id */
  existing?: Rows;
  /** lesson_id, lesson_text, word_id, word, text_en, image_id, audio_id */
  elsewhere?: Rows;
  chatMessages?: AgentUIMessage[];
  /** Image jobs of the item when it is accepted, newest first (`coupledJob`) */
  imageJobs?: Rows;
  answers?: Answers;
};

function saveAnswers(world: World) {
  const { revision = 4, lockedRevision = revision, existing = [], elsewhere = [] } = world;
  const waiting = {
    status: 'proposed' as const,
    tool_call_id: 'call-1',
    based_on_revision: 4,
    proposal: PROPOSAL,
    chat_id: null,
    ...world.item
  };
  let nextId = 100;
  return {
    'word_batches.accept_item': [
      [
        7,
        waiting.status,
        waiting.tool_call_id,
        waiting.based_on_revision,
        waiting.proposal,
        world.batch?.word_config ?? DEFAULT_WORD_BATCH_CONFIG,
        'क',
        revision
      ]
    ],
    'word_batches.accept': ({ sql, params }: Query): Rows => {
      if (sql.includes('from "text_lessons"') && sql.includes('for update')) {
        return [[7, 2, lockedRevision]];
      }
      if (sql.includes('from "word_batch_items"') && sql.includes('for update')) {
        return [
          [
            world.lockedStatus ?? waiting.status,
            waiting.tool_call_id,
            waiting.based_on_revision,
            waiting.chat_id
          ]
        ];
      }
      if (sql.includes('from "agent_chats"')) return [['c1', 'word_creator', 7]];
      if (sql.includes('from "word_image_jobs"') && sql.endsWith('for update')) {
        return world.imageJobs ?? [];
      }
      if (sql.includes('inner join "text_lessons"')) return elsewhere;
      if (sql.startsWith('insert into "text_lesson_words"')) {
        return params.filter((_, i) => i % 7 === 3).map((order) => [nextId++, Number(order)]);
      }
      if (sql.startsWith('update "text_lessons"')) return [[lockedRevision + 1]];
      if (sql.startsWith('select') && sql.includes('from "text_lesson_words"')) return existing;
      return [];
    }
  };
}

const noModel = () => {
  throw new Error('No model is called here');
};

/** Answers every query of `world`; one it does not know is a defect, so tests see it. */
function runtime(world: World) {
  const queries: Query[] = [];
  const events: string[] = [];
  const background = { count: 0 };
  const known = {
    ...saveAnswers(world),
    'word_batches.claim': [itemRow({ status: 'running', ...world.item })],
    'word_batches.find': [batchRow(world.batch)],
    'word_batches.spent': [[0, 0, 0]],
    'word_batches.update_item': [],
    'word_batches.requeue_retry': [],
    'agents.get_lessons': [[7, null, 'क', 'ka', 2, 1, null, null, world.revision ?? 4]],
    'agents.get_lesson_words': [],
    'agents.insert_chat': ({ sql }) => {
      if (sql.startsWith('insert into "agent_chats"')) {
        const chat: InferSelectModel<typeof agent_chats> = {
          id: 'c1',
          user_id: 'admin',
          title: 'Batch: क',
          model: 'gemini-4-helium',
          agent_kind: 'word_creator',
          focus_gesture_id: null,
          focus_font_family: null,
          focus_lesson_id: 7,
          streaming: false,
          streaming_started_at: null,
          stop_requested_at: null,
          created_at: NOW,
          updated_at: NOW
        };
        return [rowOf(agent_chats, chat)];
      }
      return sql.startsWith('select') ? [[7]] : [];
    },
    'agents.load_messages': (world.chatMessages ?? []).map((message) => [
      message.id,
      message.role,
      message.parts,
      message.metadata ?? null
    ]),
    ...world.answers
  } satisfies Answers;
  const answers = new Map<string, Answer>(Object.entries(known));
  const query = <A>(operation: string, body: (client: never) => A | PromiseLike<A>) =>
    Effect.promise(async () => {
      const answer = answers.get(operation);
      if (!answer) throw new Error(`Unexpected database operation ${operation}`);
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
  const services = Layer.mergeAll(
    Layer.succeed(Database)({
      run: query,
      transaction: (operation, body) =>
        Effect.gen(function* () {
          events.push(`begin ${operation}`);
          const result = yield* query(operation, body);
          events.push(`commit ${operation}`);
          return result;
        })
    }),
    Layer.succeed(QStashPublisher)({
      enabled: true,
      ready: Effect.void,
      publishBatchItems: () => Effect.die('not a gesture batch'),
      cancelBatch: () => Effect.die('not a gesture batch'),
      publishWordBatchItems: ({ batchId, items }) =>
        Effect.sync(() => {
          events.push(`publish ${batchId}: ${items.map(({ itemId }) => itemId).join(',')}`);
          return items.map(({ itemId }) => `msg-${itemId}`);
        }),
      cancelWordBatch: () => Effect.succeed(0),
      publishImageJobs: ({ flowControlKey, jobs }) =>
        Effect.sync(() => {
          events.push(`publish ${flowControlKey}: ${jobs.map(({ jobId }) => jobId).join(',')}`);
          return jobs.map(({ jobId }) => `msg-${jobId}`);
        }),
      cancelImageBatch: () => Effect.die('not an image batch'),
      scheduleImageBatchPoll: () => Effect.die('nothing was sent to OpenAI'),
      scheduleImageBatchFlush: () =>
        Effect.sync(() => {
          events.push('flush later');
          return 'msg-flush';
        })
    }),
    Layer.succeed(RedisClient)({
      get: () => Effect.succeed(null),
      set: () => Effect.succeed('OK'),
      del: (key) => Effect.sync(() => events.push(`uncache ${String(key)}`))
    }),
    // asked only for the names of users, and the batches looked at here have none
    AppConfig.Live,
    Layer.succeed(BackgroundWork)({ enqueue: () => Effect.sync(() => void background.count++) }),
    Layer.mock(DictClient)({
      findWordsByAkshara: () =>
        Effect.fail(
          DictError.make({ operation: 'find', reason: 'NOT_CONFIGURED', message: 'No dictionary' })
        )
    }),
    Layer.mock(AiProvider)({
      openaiModel: noModel,
      gatewayModel: noModel,
      transcriptionModel: noModel
    }),
    Layer.mock(ImageProcessor)({}),
    Layer.mock(ObjectStorage)({
      deleteAssetFile: (key) => Effect.sync(() => events.push(`delete ${key}`))
    }),
    Layer.mock(OpenAiBatchClient)({})
  );
  const sent = (operation: string, start = '') =>
    queries.filter((q) => q.operation === operation && q.sql.startsWith(start));
  return { services, queries, events, background, sent };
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

const isWrite = ({ sql }: Query) => /^(insert|update|delete)/.test(sql);
/** What the run left on its item: the parameters of its last plain update. */
const lastUpdate = (env: { sent: (operation: string) => Query[] }) =>
  env.sent('word_batches.update_item').at(-1)!;

beforeEach(() => {
  turns.inputs.length = 0;
  turns.error = null;
});

// ---------------------------------------------------------------- create

const input = create_word_batch_input_schema.parse({
  lesson_ids: [8, 7, 8, 404],
  model: 'gemini-4-helium',
  prompt: DEFAULT_WORD_BATCH_PROMPT,
  parallelism: 2,
  title: 'Svara',
  auto_accept: true,
  budget_usd: 2,
  word_config: { apply_mode: 'replace' }
});

describe('createWordBatch', () => {
  const answers = {
    'word_batches.create_lessons': [[7], [8]],
    'word_batches.insert': ({ sql }) =>
      sql.startsWith('insert into "agent_batches"') ? [[9, 2]] : [[21], [22]],
    'word_batches.drop_undispatched': []
  } satisfies Answers;

  it('limits its input and fills in the word settings', () => {
    expect(input.word_config).toEqual({ ...DEFAULT_WORD_BATCH_CONFIG, apply_mode: 'replace' });
    const accepts = (over: Partial<typeof input>) =>
      create_word_batch_input_schema.safeParse({ ...input, ...over }).success;
    expect(accepts({ lesson_ids: [] })).toBe(false);
    expect(
      accepts({ lesson_ids: Array.from({ length: MAX_WORD_BATCH_LESSONS + 1 }, (_, i) => i + 1) })
    ).toBe(false);
    expect(accepts({ parallelism: 9 })).toBe(false);
    expect(accepts({ budget_usd: null })).toBe(true);
  });

  it('stores a word batch with an item per lesson that exists, then queues them', async () => {
    const { value, sent, events } = await inWorld(createWordBatch(input, 'admin'), { answers });
    expect(value).toEqual({ batch_id: 9, items: 2 });
    const [batch, items] = sent('word_batches.insert');
    expect(batch?.params).toEqual(expect.arrayContaining(['word', 'Svara', 'admin', true, 2]));
    expect(items?.params).toEqual([9, 8, 9, 7]);
    expect(events).toEqual([
      'begin word_batches.insert',
      'commit word_batches.insert',
      'publish 9: 21,22'
    ]);
    expect(sent('word_batches.update_item').map(({ params }) => params)).toEqual([
      ['msg-21', 21],
      ['msg-22', 22]
    ]);
  });

  it('refuses an unknown model or lessons that are gone, storing nothing', async () => {
    const model = await inWorld(createWordBatch({ ...input, model: 'x' }, 'admin'), { answers });
    expect(model.error).toMatchObject({ _tag: 'BadRequestError' });
    const gone = await inWorld(createWordBatch(input, 'admin'), {
      answers: { ...answers, 'word_batches.create_lessons': [] }
    });
    expect(gone.error).toMatchObject({ _tag: 'BadRequestError' });
    for (const { queries } of [model, gone]) expect(queries.filter(isWrite)).toEqual([]);
  });

  it('drops the batch when its messages cannot be sent', async () => {
    const failing = Layer.mock(QStashPublisher)({
      enabled: true,
      ready: Effect.void,
      publishWordBatchItems: () =>
        Effect.fail(QueueError.make({ operation: 'publish', cause: new Error('down') }))
    });
    const { error, sent } = await inWorld(
      createWordBatch(input, 'admin').pipe(Effect.provide(failing)),
      { answers }
    );
    expect(error).toMatchObject({ _tag: 'QueueError' });
    expect(sent('word_batches.drop_undispatched', 'delete from "agent_batches"')).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- run

const plaque = proposalOf([word('क-कारः', 'the letter ka', { is_letter_plaque: true })]);
const plaqueHooks: WordBatchHooks = {
  deterministicProposal: async () => ({
    proposal: plaque,
    toolCallId: PLAQUE_FALLBACK_TOOL_CALL_ID
  })
};
const reply = (output: ProposeLessonWordsOutput): AgentUIMessage => ({
  id: 'a1',
  role: 'assistant',
  metadata: { cost: 0.02 },
  parts: [
    {
      type: 'tool-propose_lesson_words',
      toolCallId: 'call-1',
      state: 'output-available',
      input: { lesson_id: 7, words: [], summary: '' },
      output
    }
  ]
});

describe('claiming an item', () => {
  it('takes a queued item, or one running for longer than a function lives', async () => {
    const { sent } = await inWorld(runWordBatchItem(21, true, plaqueHooks));
    const [claim] = sent('word_batches.claim');
    expect(claim?.sql).toContain('"attempts" = "word_batch_items"."attempts" + 1');
    expect(claim?.sql).toMatch(
      /"status" = \$\d+ or \("word_batch_items"\."status" = \$\d+ and "word_batch_items"\."started_at" < \$\d+\)/
    );
    expect(claim?.params).toEqual(expect.arrayContaining([21, 'queued', 'running']));
    const cutoff = claim?.params.find((param) => /^\d{4}-\d\d-/.test(String(param)));
    const age = Date.now() - new Date(String(cutoff)).getTime();
    expect(age).toBeGreaterThanOrEqual(STALE_RUN_MS);
    expect(age).toBeLessThan(STALE_RUN_MS + 60_000);
  });

  it('skips a finished item, and has QStash try again while another run is alive', async () => {
    const unclaimed = (status: Item['status']): World => ({
      answers: { 'word_batches.claim': [], 'word_batches.find_item': [itemRow({ status })] }
    });
    const done = await inWorld(runWordBatchItem(21, true), unclaimed('proposed'));
    expect(done.value).toEqual({ item_id: 21, status: 'skipped' });
    const alive = await inWorld(runWordBatchItem(21, true), unclaimed('running'));
    expect(alive.error).toMatchObject({ _tag: 'QueueError' });
    const inProcess = await inWorld(runWordBatchItem(21, false), unclaimed('running'));
    expect(inProcess.value).toMatchObject({ status: 'skipped' });
  });
});

describe('running an item', () => {
  it.each([
    { why: 'was cancelled', world: { batch: { cancelled_at: NOW } } },
    {
      why: 'reached its budget',
      world: { batch: { budget_usd: 1 }, answers: { 'word_batches.spent': [[0.8, 0.2, 1]] } }
    }
  ])('is skipped when the batch $why', async ({ why, world }) => {
    const env = await inWorld(runWordBatchItem(21, true, plaqueHooks), world);
    expect(env.value).toEqual({ item_id: 21, status: 'cancelled' });
    expect(lastUpdate(env).params).toEqual(
      expect.arrayContaining(['cancelled', `The batch ${why}`])
    );
    expect(turns.inputs).toEqual([]);
  });

  it('takes a deterministic proposal without a chat, an agent or a cost', async () => {
    const env = await inWorld(runWordBatchItem(21, true, plaqueHooks));
    expect(env.value).toEqual({ item_id: 21, status: 'proposed' });
    expect(turns.inputs).toEqual([]);
    expect(env.sent('agents.insert_chat')).toEqual([]);
    const { sql, params } = lastUpdate(env);
    expect(sql).toMatch(/"cost" = /);
    expect(params).toEqual(
      expect.arrayContaining([
        'proposed',
        PLAQUE_FALLBACK_TOOL_CALL_ID,
        JSON.stringify(plaque),
        0,
        4
      ])
    );
  });

  it('runs the agent in a focused chat until its proposal', async () => {
    const env = await inWorld(
      runWordBatchItem(21, true, { deterministicProposal: async () => null }),
      { chatMessages: [reply(PROPOSAL)] }
    );
    expect(env.value).toEqual({ item_id: 21, status: 'proposed' });
    expect(turns.inputs).toEqual([
      expect.objectContaining({ chatId: 'c1', endAtProposal: true, withClientStream: false })
    ]);
    expect(lastUpdate(env).params).toEqual(
      expect.arrayContaining(['proposed', 'call-1', 0.02, 4, JSON.stringify(PROPOSAL)])
    );
  });

  it('goes on in the chat of an earlier run, without asking the hooks again', async () => {
    await inWorld(runWordBatchItem(21, true, plaqueHooks), {
      item: { chat_id: 'c0' },
      chatMessages: [reply(PROPOSAL)]
    });
    expect(turns.inputs.map(({ chatId }) => chatId)).toEqual(['c0']);
  });

  it('runs the agent when the hook fails', async () => {
    const failing: WordBatchHooks = { deterministicProposal: () => Promise.reject(new Error('x')) };
    const env = await inWorld(runWordBatchItem(21, true, failing), {
      chatMessages: [reply(PROPOSAL)]
    });
    expect(env.value).toMatchObject({ status: 'proposed' });
    expect(turns.inputs).toHaveLength(1);
  });

  it('keeps the closing words of a run without a valid proposal', async () => {
    const said: AgentUIMessage = {
      id: 'a2',
      role: 'assistant',
      parts: [
        ...reply(proposalOf([], { ok: false, errors: ['x'] })).parts,
        { type: 'text', text: 'No good words.' }
      ]
    };
    const env = await inWorld(runWordBatchItem(21, true, {}), { chatMessages: [said] });
    expect(env.value).toMatchObject({ status: 'no_proposal' });
    expect(lastUpdate(env).params).toEqual(
      expect.arrayContaining(['no_proposal', 'No good words.'])
    );
  });

  it('has nothing to review when the agent finds that there is no word', async () => {
    const none = proposalOf([], { no_words_reason: 'No word has it' });
    const env = await inWorld(runWordBatchItem(21, true, {}), { chatMessages: [reply(none)] });
    expect(env.value).toMatchObject({ status: 'no_proposal' });
    expect(lastUpdate(env).params).toContain('No word has it');
  });

  it('goes back to the queue only while running and uncancelled when a retry may help, else fails', async () => {
    turns.error = 'overloaded';
    const retried = await inWorld(runWordBatchItem(21, true, {}));
    expect(retried.error).toMatchObject({ _tag: 'AiProviderError' });
    const [requeue] = retried.sent('word_batches.requeue_retry');
    expect(requeue?.params).toEqual(
      expect.arrayContaining(['queued', 'overloaded', 21, 'running'])
    );
    expect(requeue?.sql).toContain('"cancelled_at" is null');
    const last = await inWorld(runWordBatchItem(21, true, {}), { item: { attempts: 3 } });
    expect(last.value).toMatchObject({ status: 'failed' });
  });
});

describe('auto-accept', () => {
  /** The item as the run leaves it, for the accept that follows. */
  const world: World = {
    batch: { auto_accept: true },
    answers: {
      'word_batches.claim': [itemRow()]
    },
    item: { proposal: PROPOSAL }
  };
  const hooks: WordBatchHooks = {
    deterministicProposal: async () => ({ proposal: PROPOSAL, toolCallId: 'call-1' })
  };

  it('saves the recommended words of a run, once its proposal is on the board', async () => {
    const env = await inWorld(runWordBatchItem(21, true, hooks), world);
    expect(env.value).toEqual({ item_id: 21, status: 'applied' });
    expect(lastUpdate(env).params).toContain('proposed');
    const [insert] = env.sent('word_batches.accept', 'insert into "text_lesson_words"');
    expect(insert?.params).toEqual(expect.arrayContaining(['कथा', 'कपिः']));
    expect(insert?.params).not.toContain('करः');
  });

  it('leaves the proposal to review when the lesson was edited meanwhile', async () => {
    const env = await inWorld(runWordBatchItem(21, true, hooks), { ...world, lockedRevision: 5 });
    expect(env.value).toEqual({ item_id: 21, status: 'proposed' });
    expect(env.sent('word_batches.accept').filter(isWrite)).toEqual([]);
    expect(lastUpdate(env).params).toContain('proposed');
  });

  it('does not save anything without a recommended word', async () => {
    const proposal = proposalOf([word('करः', 'hand', { recommended: false })]);
    const env = await inWorld(
      runWordBatchItem(21, true, {
        deterministicProposal: async () => ({ proposal, toolCallId: 'call-1' })
      }),
      world
    );
    expect(env.value).toMatchObject({ status: 'proposed' });
    expect(env.sent('word_batches.accept')).toEqual([]);
  });

  it('does not save anything for a batch cancelled meanwhile', async () => {
    let reads = 0;
    const env = await inWorld(runWordBatchItem(21, true, hooks), {
      ...world,
      answers: {
        ...world.answers,
        'word_batches.find': () => [
          batchRow({ auto_accept: true, cancelled_at: reads++ === 0 ? null : NOW })
        ]
      }
    });
    expect(env.value).toMatchObject({ status: 'proposed' });
    expect(env.sent('word_batches.accept')).toEqual([]);
  });
});

// ---------------------------------------------------------------- accept

describe('recommendedWords', () => {
  it('leaves out what the lesson has, unless they replace its words', () => {
    const proposal = proposalOf([
      word('कथा', 'story', { already_in_lesson: true }),
      word('कपिः', 'monkey')
    ]);
    const picked = (mode: 'append' | 'replace') =>
      recommendedWords(proposal, mode).map((item) => item.word);
    expect(picked('append')).toEqual(['कपिः']);
    expect(picked('replace')).toEqual(['कथा', 'कपिः']);
  });
});

describe('acceptWordBatchItem', () => {
  const accept = (over: Partial<Parameters<typeof acceptWordBatchItem>[0]> = {}, world?: World) =>
    inWorld(acceptWordBatchItem({ itemId: 21, userId: 'admin', ...over }), world);

  it('saves the words and settles the board in one transaction, then the cache', async () => {
    const env = await accept({}, { item: { chat_id: 'c1' }, existing: [[1, 'कथा', 2, 9, null]] });
    expect(env.value).toMatchObject({
      applied: true,
      item_id: 21,
      lesson_id: 7,
      revision: 5,
      added_count: 1,
      skipped_words: ['कथा']
    });
    expect(env.events).toEqual([
      'begin word_batches.accept',
      'commit word_batches.accept',
      'uncache text_lesson_info_v2:7'
    ]);
    // every write is in it, and the lesson is locked before the item
    expect(env.queries.filter(isWrite).every((q) => q.operation === 'word_batches.accept')).toBe(
      true
    );
    const inside = env.sent('word_batches.accept');
    expect(inside[0]?.sql).toMatch(/from "text_lessons".*for update$/);
    expect(inside[1]?.sql).toMatch(/from "word_batch_items".*for update$/);
    expect(env.sent('word_batches.accept', 'insert into "agent_chat_lessons"')).toHaveLength(1);

    const [applied, superseded] = env.sent('word_batches.accept', 'update "word_batch_items"');
    expect(applied?.params).toEqual(
      expect.arrayContaining(['applied', 5, JSON.stringify([100]), 'admin', 7, 21])
    );
    expect(superseded?.params).toEqual(
      expect.arrayContaining(['superseded', 'admin', 7, 'proposed'])
    );
  });

  it('replaces the lesson’s words, keeping the media of those that stay', async () => {
    const env = await accept(
      { mode: 'replace', words: [{ word: 'कथा', text_en: 'tale' }] },
      {
        existing: [
          [1, 'कमलम्', 1, 8, 8, 'lotus'],
          [2, 'कथा', 2, 9, 10, 'old story']
        ]
      }
    );
    expect(env.value).toMatchObject({ added_count: 0, removed_count: 1 });
    expect(env.value?.words).toEqual([
      expect.objectContaining({ id: 2, text_en: 'tale', order: 1, image_id: 9, audio_id: 10 })
    ]);
    const [applied] = env.sent('word_batches.accept', 'update "word_batch_items"');
    expect(applied?.params).toContain(JSON.stringify([2]));
  });

  it('preserves existing hand-written meanings on kept rows when bulk/auto-accepting in replace mode', async () => {
    const env = await accept(
      { mode: 'replace' },
      {
        existing: [
          [1, 'कमलम्', 1, 8, 8, 'lotus'],
          [2, 'कथा', 2, 9, 10, 'hand-written story']
        ]
      }
    );
    expect(env.value?.words[0]).toMatchObject({
      id: 2,
      word: 'कथा',
      text_en: 'hand-written story',
      status: 'kept'
    });
    expect(env.value?.words[1]).toMatchObject({
      word: 'कपिः',
      text_en: 'monkey',
      status: 'added'
    });
  });

  it('copies media of the same words in other lessons, unless turned off', async () => {
    const elsewhere = [[31, 'था', 501, 'कथा', 'story', 71, 72]];
    const reused = await accept({}, { elsewhere });
    expect(reused.value?.words[0]).toMatchObject({ image_id: 71, audio_id: 72 });
    expect(reused.value?.reused_media_count).toBe(2);
    const off = await accept({ reuseCrossLessonMedia: false }, { elsewhere });
    expect(off.value?.words[0]).toMatchObject({ image_id: null, audio_id: null });
    const batchOff = await accept(
      {},
      {
        elsewhere,
        batch: { word_config: { ...DEFAULT_WORD_BATCH_CONFIG, reuse_cross_lesson_media: false } }
      }
    );
    expect(batchOff.value?.reused_media_count).toBe(0);
  });

  it('draws a letter plaque before the transaction and saves its picture, only for -कारः words', async () => {
    const drawn: string[] = [];
    const env = runtime({ item: { proposal: plaque } });
    const value = await Effect.runPromise(
      acceptWordBatchItem({
        itemId: 21,
        userId: 'admin',
        resolvePlaqueAsset: ({ word: name, akshara }) =>
          Effect.sync(() => {
            drawn.push(name, akshara);
            env.events.push('draw');
            return { id: 55 };
          })
      }).pipe(Effect.provide(env.services))
    );
    expect(drawn).toEqual(['क-कारः', 'क']);
    expect(env.events.slice(0, 2)).toEqual(['draw', 'begin word_batches.accept']);
    expect(value.words[0]).toMatchObject({ word: 'क-कारः', image_id: 55, reused_image: false });

    // Non-plaque words cannot force a plaque even if the client passes is_letter_plaque: true.
    const spoofed = await accept({
      words: [{ word: 'कथा', text_en: 'story', is_letter_plaque: true }],
      resolvePlaqueAsset: () => {
        throw new Error('must not resolve plaque for regular word');
      }
    });
    expect(spoofed.error).toBeUndefined();
    expect(spoofed.value?.words[0]?.image_id).toBeNull();
  });

  it.each([
    ['when it was read', { revision: 6 }],
    ['just before the save', { lockedRevision: 6 }]
  ])('refuses a lesson edited since the run, seen %s', async (_when, world) => {
    const env = await accept({}, world);
    expect(env.error).toMatchObject({
      _tag: 'ConflictError',
      message: expect.stringMatching(/edited since/)
    });
    expect(env.queries.filter(isWrite)).toEqual([]);
    expect(env.events.some((event) => event.startsWith('uncache'))).toBe(false);
  });

  it('saves over an edited lesson when forced, unless expectedRevision moved again under the lock', async () => {
    const ok = await accept(
      { forceOverrideRevision: true, expectedRevision: 6 },
      { revision: 6, lockedRevision: 6 }
    );
    expect(ok.value).toMatchObject({ applied: true, revision: 7 });

    const raced = await accept(
      { forceOverrideRevision: true, expectedRevision: 6 },
      { revision: 6, lockedRevision: 7 }
    );
    expect(raced.error).toMatchObject({
      _tag: 'ConflictError',
      message: expect.stringMatching(/edited again/)
    });
    expect(raced.queries.filter(isWrite)).toEqual([]);
  });

  it('refuses an item reviewed meanwhile, or holding another proposal by now', async () => {
    const reviewed = await accept({}, { lockedStatus: 'superseded' });
    expect(reviewed.error).toMatchObject({ _tag: 'BadRequestError' });
    const newer = await accept({ expectedToolCallId: 'call-0' });
    expect(newer.error).toMatchObject({ _tag: 'ConflictError' });
    for (const { queries } of [reviewed, newer]) expect(queries.filter(isWrite)).toEqual([]);
  });
});

// ---------------------------------------------------------------- pictures of proposals

/** An image job of item 21 as it is read under the lock: `lockCoupledJobs`. */
const coupledJob = (
  id: number,
  name: string,
  text_en: string,
  over: {
    word_id?: number;
    tool_call_id?: string;
    status?: string;
    image?: number;
    cost?: number;
  } = {}
) => [
  id,
  over.word_id ?? null,
  name,
  text_en,
  over.tool_call_id ?? 'call-1',
  over.status ?? 'ready_for_review',
  over.image ?? null,
  over.cost ?? 0.01
];

/** What a run or a review wrote on the image jobs, by status. */
const jobUpdates = (env: { sent: (operation: string, start?: string) => Query[] }, op: string) =>
  env.sent(op, 'update "word_image_jobs"').map(({ params }) => params);

describe('pictures queued with a proposal', () => {
  const config = { ...DEFAULT_WORD_BATCH_CONFIG, image_mode: 'on_proposal' as const };
  const queueing =
    (over: { status?: string; toolCallId?: string; cancelled?: boolean; present?: Rows } = {}) =>
    ({ sql, params }: Query): Rows => {
      if (sql.includes('from "text_lessons"')) return [[7, 2, 4]];
      if (sql.includes('from "word_batch_items"')) {
        return [[over.status ?? 'proposed', over.toolCallId ?? 'call-1']];
      }
      if (sql.includes('from "agent_batches"'))
        return [[over.cancelled ? NOW.toISOString() : null]];
      if (sql.startsWith('select')) return over.present ?? [];
      const transport = params.includes('instant') ? 'instant' : 'openai_batch';
      const words = params.filter((p) => p === 'staged' || p === 'queued');
      return words.map((_, i) => [i + 1, null, transport]);
    };
  const world = (over: World = {}): World => ({
    ...over,
    batch: { word_config: config, ...over.batch },
    answers: {
      'coupled_images.queue': queueing(),
      'openai_batches.claim_staged': [],
      'openai_batches.count_staged': [[2]],
      ...over.answers
    }
  });
  const run = (proposal: ProposeLessonWordsOutput, over: World = {}) =>
    inWorld(
      runWordBatchItem(21, true, {
        deterministicProposal: async () => ({ proposal, toolCallId: 'call-1' })
      }),
      world(over)
    );
  const queued = (env: Awaited<ReturnType<typeof run>>) =>
    env.sent('coupled_images.queue', 'insert into "word_image_jobs"')[0]?.params ?? [];

  it('makes none unless the batch asks for them', async () => {
    const env = await run(PROPOSAL, { batch: { word_config: DEFAULT_WORD_BATCH_CONFIG } });
    expect(env.value).toMatchObject({ status: 'proposed' });
    expect(env.sent('coupled_images.queue')).toEqual([]);
  });

  it('queues recommended words that need one, tied to the proposal', async () => {
    const media = { lesson_id: 3, lesson_text: 'था', word_id: 9, text_en: 'crow', audio_id: null };
    const env = await run(
      proposalOf([
        word('कथा', 'story'),
        word('कपिः', 'monkey'),
        word('करः', 'hand', { recommended: false }),
        word('कमलम्', 'lotus', { already_in_lesson: true }),
        word('काकः', 'crow', { cross_lesson_match: { ...media, image_id: 71 } }),
        word('क-कारः', 'the letter ka', { is_letter_plaque: true })
      ])
    );
    expect(env.value).toEqual({ item_id: 21, status: 'proposed' });
    const params = queued(env);
    expect(params).toEqual(expect.arrayContaining(['कथा', 'कपिः', 21, 'call-1', 'openai_batch']));
    for (const left of ['करः', 'कमलम्', 'काकः', 'क-कारः']) expect(params).not.toContain(left);
    // the lesson before the item, as accepting it does
    const locks = env.sent('coupled_images.queue').filter(({ sql }) => sql.endsWith('for update'));
    expect(locks.map(({ sql }) => /from "(\w+)"/.exec(sql)?.[1])).toEqual([
      'text_lessons',
      'word_batch_items'
    ]);
    expect(env.events.at(-1)).toBe('flush later');
  });

  it('draws a word another lesson has a picture of when media is not reused', async () => {
    const match = { lesson_id: 3, lesson_text: 'था', word_id: 9, text_en: 'crow', audio_id: null };
    const env = await run(
      proposalOf([word('काकः', 'crow', { cross_lesson_match: { ...match, image_id: 71 } })]),
      { batch: { word_config: { ...config, reuse_cross_lesson_media: false } } }
    );
    expect(queued(env)).toContain('काकः');
  });

  it('sends them at once when the batch says so', async () => {
    const env = await run(PROPOSAL, {
      batch: { word_config: { ...config, image_transport: 'instant' } },
      answers: { 'image_instant.message_id': [] }
    });
    expect(env.events.at(-1)).toBe('publish akshara-image-instant: 1,2');
  });

  it.each([
    ['was reviewed meanwhile', { status: 'applied' }],
    ['holds a newer proposal', { toolCallId: 'call-2' }],
    ['is of a cancelled batch', { cancelled: true }],
    [
      'has pictures of these words from an earlier run',
      {
        present: [
          ['कथा', 'Story'],
          ['कपिः', 'monkey']
        ]
      }
    ]
  ])('queues nothing for an item that %s', async (_why, state) => {
    const env = await run(PROPOSAL, { answers: { 'coupled_images.queue': queueing(state) } });
    expect(env.value).toMatchObject({ status: 'proposed' });
    expect(queued(env)).toEqual([]);
    expect(env.events).not.toContain('flush later');
  });

  it('never loses the proposal to a failure of the pictures', async () => {
    const env = await inWorld(
      runWordBatchItem(21, true, {
        deterministicProposal: async () => ({ proposal: PROPOSAL, toolCallId: 'call-1' })
      }).pipe(
        Effect.updateService(Database, (database) => ({
          run: database.run,
          transaction: (operation, body) =>
            operation === 'coupled_images.queue'
              ? Effect.fail(DatabaseError.make({ operation, cause: new Error('gone') }))
              : database.transaction(operation, body)
        }))
      ),
      world()
    );
    expect(env.value).toEqual({ item_id: 21, status: 'proposed' });
    expect(lastUpdate(env).params).toContain('proposed');
  });

  it('queues them for the words an auto-accepted run saved, to go on them by themselves', async () => {
    const env = await run(PROPOSAL, {
      batch: { auto_accept: true, word_config: config },
      item: { proposal: PROPOSAL },
      elsewhere: [[31, 'था', 501, 'कथा', 'story', 71, 72]]
    });
    expect(env.value).toEqual({ item_id: 21, status: 'applied' });
    // कथा took the picture of the other lesson, so only कपिः (word 101) needs one
    const params = queued(env);
    expect(params).toEqual(expect.arrayContaining(['कपिः', 101, true, 21, 'call-1']));
    expect(params).not.toContain('कथा');
  });
});

describe('pictures of an accepted proposal', () => {
  const accept = (
    imageJobs: Rows,
    over: Partial<Parameters<typeof acceptWordBatchItem>[0]> = {},
    world: World = {}
  ) =>
    inWorld(acceptWordBatchItem({ itemId: 21, userId: 'admin', ...over }), {
      ...world,
      imageJobs,
      answers: {
        'image_jobs.delete_unreferenced': ({ sql, params }) =>
          sql.startsWith('delete') ? [[`k/${params[0]}.webp`]] : [[Number(params[0])]],
        ...world.answers
      }
    });

  it('saves ready ones with their words, and has pending ones follow theirs', async () => {
    const env = await accept([
      coupledJob(3, 'कपिः', 'monkey', { status: 'submitted' }),
      coupledJob(2, 'कथा', 'story', { image: 62 }),
      coupledJob(1, 'कथा', 'story', { image: 61 })
    ]);
    expect(env.value).toMatchObject({ attached_images: 1, pending_images: 1 });
    expect(env.value?.words).toMatchObject([
      { id: 100, word: 'कथा', image_id: 62, reused_image: false },
      { id: 101, word: 'कपिः', image_id: null }
    ]);
    const [insert] = env.sent('word_batches.accept', 'insert into "text_lesson_words"');
    expect(insert?.params).toContain(62);
    expect(jobUpdates(env, 'word_batches.accept')).toEqual([
      expect.arrayContaining(['applied', 100, 'admin', 2]),
      // कपिः has no picture yet: one it is given meanwhile is not replaced
      [101, null, true, expect.any(String), 3],
      // the older picture of the same word was not taken
      expect.arrayContaining([null, 'rejected', 1])
    ]);
    // all in the save's own transaction; files go only after it
    expect(env.events).toEqual([
      'begin word_batches.accept',
      'commit word_batches.accept',
      'uncache text_lesson_info_v2:7',
      'begin image_jobs.delete_unreferenced',
      'commit image_jobs.delete_unreferenced',
      'delete k/61.webp'
    ]);
  });

  it('takes the picture the admin chose, but only one made for this item', async () => {
    const jobs = [
      coupledJob(2, 'कथा', 'story', { image: 62 }),
      coupledJob(1, 'कथा', 'story', { image: 61 })
    ];
    const pick = (image_asset_id: number | null) =>
      accept(jobs, { words: [{ word: 'कथा', text_en: 'story', image_asset_id }] });
    expect((await pick(61)).value?.words[0]).toMatchObject({ image_id: 61 });
    // null: none; 999: not a picture of this item
    for (const other of [null, 999]) {
      const env = await pick(other);
      expect(env.error).toBeUndefined();
      expect(env.value).toMatchObject({ attached_images: 0, words: [{ image_id: null }] });
      expect(
        env.sent('word_batches.accept', 'insert into "text_lesson_words"')[0]?.params
      ).not.toContain(999);
    }
  });

  it('gives up what was made for words not accepted, sent or not', async () => {
    const env = await accept(
      [
        coupledJob(4, 'करः', 'hand', { status: 'processing' }),
        coupledJob(3, 'करः', 'hand', { image: 63 }),
        coupledJob(2, 'कथा', 'story', { status: 'staged' })
      ],
      { words: [{ word: 'कथा', text_en: 'story', attach_pending_image: false }] }
    );
    expect(env.value).toMatchObject({ attached_images: 0, pending_images: 0 });
    expect(jobUpdates(env, 'word_batches.accept')).toEqual([
      expect.arrayContaining(['rejected', 3]),
      expect.arrayContaining(['cancelled', 4, 2])
    ]);
    expect(env.events).toContain('delete k/63.webp');
  });

  it('does not give a word the picture of an older proposal meaning something else', async () => {
    const older = { tool_call_id: 'call-0' };
    const env = await accept([
      coupledJob(2, 'कथा', 'speech', { ...older, image: 62 }),
      coupledJob(1, 'कपिः', 'Monkey ', { ...older, image: 61 })
    ]);
    expect(env.value?.words).toMatchObject([
      { word: 'कथा', image_id: null },
      { word: 'कपिः', image_id: 61 }
    ]);
  });

  it('keeps the picture a kept word has, unless the admin chose another', async () => {
    const jobs = [coupledJob(1, 'कथा', 'story', { image: 61 })];
    const world = { existing: [[2, 'कथा', 2, 9, 10, 'old story']] };
    const kept = await accept(
      jobs,
      { mode: 'replace', words: [{ word: 'कथा', text_en: 'story' }] },
      world
    );
    expect(kept.value?.words[0]).toMatchObject({ id: 2, image_id: 9 });
    const chosen = await accept(
      jobs,
      { mode: 'replace', words: [{ word: 'कथा', text_en: 'story', image_asset_id: 61 }] },
      world
    );
    expect(chosen.value?.words[0]).toMatchObject({ id: 2, image_id: 61 });
    // the old one is remembered, to go back to
    expect(jobUpdates(chosen, 'word_batches.accept')[0]).toEqual(
      expect.arrayContaining(['applied', 2, 9])
    );
  });

  it('leaves a word alone that another job is making a picture for', async () => {
    const env = await accept(
      [coupledJob(3, 'कथा', 'story', { status: 'submitted' })],
      {},
      {
        answers: {
          'word_batches.accept': (query) =>
            query.sql.startsWith('select "id", "word_id" from "word_image_jobs"')
              ? [[77, 100]]
              : saveAnswers({
                  imageJobs: [coupledJob(3, 'कथा', 'story', { status: 'submitted' })]
                })['word_batches.accept'](query)
        }
      }
    );
    expect(env.value).toMatchObject({ pending_images: 0 });
    expect(jobUpdates(env, 'word_batches.accept')).toEqual([
      expect.arrayContaining(['cancelled', 3])
    ]);
  });
});

describe('words an accepted proposal replaces', () => {
  it('lets go of their pictures before they are deleted', async () => {
    const env = await inWorld(
      acceptWordBatchItem({
        itemId: 21,
        userId: 'admin',
        mode: 'replace',
        words: [{ word: 'कथा', text_en: 'story' }]
      }),
      {
        existing: [
          [1, 'कथा', 1, null, null, 'story'],
          [2, 'करः', 2, null, null, 'hand']
        ]
      }
    );
    expect(env.error).toBeUndefined();
    const writes = env.sent('word_batches.accept').map(({ sql }) => sql);
    const detached = writes.findIndex((sql) => sql.startsWith('update "word_image_jobs"'));
    const deleted = writes.findIndex((sql) => sql.startsWith('delete from "text_lesson_words"'));
    expect(detached).toBeGreaterThan(-1);
    expect(deleted).toBeGreaterThan(detached);
    for (const params of jobUpdates(env, 'word_batches.accept')) {
      expect(params).toContain(2);
      expect(params).not.toContain(1);
    }
  });
});

describe('getWordBatch', () => {
  it('has lost polls and flushes picked up while its pictures are being made', async () => {
    const open = (active: number) =>
      inWorld(getWordBatch(9, { includeProposals: false }), {
        batch: { user_id: '' },
        answers: {
          'word_batches.counts': [[1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, null]],
          'word_batches.items': [[21, 7, 'क', 'ka', 2, 1, null, null, 'proposed']],
          'coupled_images.summaries': [[21, 2, 0, active, 0, 0]]
        }
      });
    const idle = await open(0);
    expect(idle.value?.batch.image_summary).toMatchObject({ total: 2, active: 0 });
    expect(idle.background.count).toBe(0);
    expect((await open(1)).background.count).toBe(1);
    // once a minute is enough, however often the page asks
    expect((await open(1)).background.count).toBe(0);
  });
});

describe('pictures of a rejected proposal', () => {
  it('cancels unsent ones, rejects ready ones and deletes them; paid ones go on', async () => {
    const env = await inWorld(rejectWordBatchItem({ itemId: 21, userId: 'admin' }), {
      answers: {
        'word_batches.reject': ({ sql }) =>
          sql.startsWith('update "word_batch_items"')
            ? [[21]]
            : [
                coupledJob(5, 'कः', 'who', { status: 'submitted' }),
                coupledJob(4, 'कथा', 'story', { status: 'staged' }),
                coupledJob(3, 'कपिः', 'monkey', { image: 63 }),
                // of a word an earlier accept saved
                coupledJob(2, 'करः', 'hand', { status: 'queued', word_id: 100 })
              ],
        'image_jobs.delete_unreferenced': ({ sql }) =>
          sql.startsWith('delete') ? [['k/63.webp']] : [[63]]
      }
    });
    expect(env.value).toEqual({ rejected: true });
    const [cancelled, rejected, ...rest] = jobUpdates(env, 'word_batches.reject');
    expect(cancelled).toEqual(expect.arrayContaining(['cancelled', 4]));
    expect(cancelled).not.toContain(2);
    expect(rejected).toEqual(expect.arrayContaining(['rejected', 'admin', 3]));
    expect(rest).toEqual([]);
    expect(env.events.at(-1)).toBe('delete k/63.webp');
  });
});

describe('enqueueCoupledWordImage', () => {
  const input = { itemId: 21, word: ' करः ', textEn: 'hand' };
  const item = [21, 7, PROPOSAL, { image_mode: 'none' }];
  const enqueue = (over: Partial<typeof input>, inserted: Rows, status = 'proposed') =>
    inWorld(enqueueCoupledWordImage({ ...input, ...over }), {
      answers: {
        'coupled_images.item': [item],
        'coupled_images.enqueue': ({ sql }) => {
          if (sql.includes('from "text_lessons"')) return [[7, 2, 4]];
          if (sql.includes('from "word_batch_items"')) return [[status, 'call-1']];
          return sql.startsWith('insert') ? inserted : [[6, null, 'instant', 'processing']];
        },
        'openai_batches.claim_staged': [],
        'openai_batches.count_staged': [[1]]
      }
    });

  it('queues one word as the batch was set up, or joins the picture on its way', async () => {
    const env = await enqueue({}, [[5, null, 'openai_batch', 'staged']]);
    expect(env.value).toEqual({
      job_id: 5,
      status: 'staged',
      transport: 'openai_batch',
      already_active: false
    });
    const [insert] = env.sent('coupled_images.enqueue', 'insert');
    expect(insert?.params).toEqual(expect.arrayContaining(['करः', 'hand', 'call-1', 21]));
    const active = await enqueue({}, []);
    expect(active.value).toEqual({
      job_id: 6,
      status: 'processing',
      transport: 'instant',
      already_active: true
    });
    expect(active.events).not.toContain('flush later');
  });

  it('refuses a letter plaque, and an item no longer waiting', async () => {
    const plaqueWord = await enqueue({ word: 'क-कारः' }, []);
    const reviewed = await enqueue({}, [], 'applied');
    for (const { error, queries } of [plaqueWord, reviewed]) {
      expect(error).toMatchObject({ _tag: 'BadRequestError' });
      expect(queries.filter(isWrite)).toEqual([]);
    }
  });
});

describe('bulkAcceptWordBatchItems', () => {
  it('reports what it could not accept and goes on', async () => {
    let read = 0;
    const revisions = [4, 6, 4];
    const { 'word_batches.accept_item': row } = saveAnswers({});
    const { value } = await inWorld(
      bulkAcceptWordBatchItems({ batchId: 9, itemIds: [21, 22, 23, 99], userId: 'admin' }),
      {
        answers: {
          'word_batches.bulk_items': [[21], [22], [23]],
          'word_batches.accept_item': () => [[...row[0]!.slice(0, 7), revisions[read++]]]
        }
      }
    );
    expect(value?.accepted.map(({ item_id }) => item_id)).toEqual([21, 23]);
    expect(value?.conflicts).toEqual([{ item_id: 22, reason: expect.stringMatching(/edited/) }]);
    expect(value?.skipped).toEqual([{ item_id: 99, reason: 'Not an item of this batch' }]);
  });

  it('treats an item replaced by steering since the board loaded as a conflict', async () => {
    const { value } = await inWorld(
      bulkAcceptWordBatchItems({
        batchId: 9,
        items: [
          { item_id: 21, expected_tool_call_id: 'call-1' },
          { item_id: 22, expected_tool_call_id: 'call-stale' }
        ],
        userId: 'admin'
      }),
      {
        answers: {
          'word_batches.bulk_items': [[21], [22]]
        }
      }
    );
    expect(value?.accepted.map(({ item_id }) => item_id)).toEqual([21]);
    expect(value?.conflicts).toEqual([
      { item_id: 22, reason: expect.stringMatching(/newer proposal/) }
    ]);
  });
});

describe('cancelWordBatch', () => {
  it('always sweeps queued items even when the batch was already marked cancelled', async () => {
    const env = await inWorld(cancelWordBatch(9), {
      batch: { cancelled_at: NOW },
      answers: {
        'word_batches.cancel': []
      }
    });
    expect(env.value).toEqual({ cancelled: true });
    const updates = env.sent('word_batches.cancel', 'update "word_batch_items"');
    expect(updates).toHaveLength(1);
    expect(updates[0]?.params).toEqual(expect.arrayContaining(['cancelled', 9, 'queued']));
  });
});

// ---------------------------------------------------------------- reject, restore, delete

describe('reviewing without saving', () => {
  it('rejects only a proposal still waiting', async () => {
    const done = await inWorld(rejectWordBatchItem({ itemId: 21, userId: 'admin' }), {
      answers: { 'word_batches.reject': [[21]] }
    });
    expect(done.value).toEqual({ rejected: true });
    expect(done.sent('word_batches.reject')[0]?.params).toEqual(
      expect.arrayContaining(['rejected', 'admin', 21, 'proposed'])
    );
    const late = await inWorld(rejectWordBatchItem({ itemId: 21, userId: 'admin' }), {
      answers: {
        'word_batches.reject': [],
        'word_batches.find_item': [itemRow({ status: 'applied' })]
      }
    });
    expect(late.error).toMatchObject({ _tag: 'BadRequestError' });
  });

  it('restores a rejected or superseded one, for the lesson as it is now', async () => {
    const back = await inWorld(restoreWordBatchItem({ itemId: 21 }), {
      answers: { 'word_batches.restore': [[9]] }
    });
    expect(back.value).toEqual({ restored: true, batch_id: 9 });
    const [update] = back.sent('word_batches.restore');
    expect(update?.sql).toMatch(/"based_on_revision" = \(\s*select "text_lessons"\."revision"/);
    expect(update?.params).toEqual(expect.arrayContaining(['proposed', 'rejected', 'superseded']));
    const applied = await inWorld(restoreWordBatchItem({ itemId: 21 }), {
      answers: {
        'word_batches.restore': [],
        'word_batches.find_item': [itemRow({ status: 'applied' })]
      }
    });
    expect(applied.error).toMatchObject({ _tag: 'BadRequestError' });
  });
});

describe('deleteWordBatch', () => {
  const withItems = (rows: Rows): World => ({
    answers: {
      'word_batches.delete': ({ sql }) => (sql.includes('from "word_batch_items"') ? rows : [])
    }
  });

  it.each(['queued', 'running'])('refuses while an item is %s', async (status) => {
    const env = await inWorld(
      deleteWordBatch(9),
      withItems([
        ['proposed', 'c1'],
        [status, null]
      ])
    );
    expect(env.error).toMatchObject({ _tag: 'BadRequestError' });
    expect(env.queries.filter(isWrite)).toEqual([]);
  });

  it('deletes a settled batch with its chats', async () => {
    const env = await inWorld(
      deleteWordBatch(9),
      withItems([
        ['applied', 'c1'],
        ['failed', null]
      ])
    );
    expect(env.value).toEqual({ deleted: true });
    expect(
      env.queries.filter(isWrite).map(({ sql, params }) => [sql.split('"')[1], params])
    ).toEqual([
      ['agent_batches', [9]],
      ['agent_chats', ['c1']]
    ]);
  });
});

// ---------------------------------------------------------------- steering

describe('steering an item', () => {
  it('starts a chat for a proposal made without one, telling it the words', async () => {
    const env = await inWorld(
      prepareSteerWordBatchItem({ itemId: 21, text: 'Real words only', userId: 'admin' }),
      {
        answers: {
          'word_batches.find_item': [itemRow({ status: 'proposed', proposal: plaque })],
          'word_batches.steer_lesson': [[7, 'क']],
          'word_batches.steer_link': [[21]]
        }
      }
    );
    expect(env.value).toMatchObject({ chatId: 'c1', model: 'gemini-4-helium' });
    const text = env.value?.message.parts[0]?.text;
    expect(text).toContain('क-कारः = the letter ka (recommended)');
    expect(text).toMatch(/Real words only$/);
    expect(env.sent('word_batches.steer_link')[0]?.params).toEqual(['c1', 21, 'proposed']);
  });

  it('waits for a run still going', async () => {
    const env = await inWorld(
      prepareSteerWordBatchItem({ itemId: 21, text: 'x', userId: 'admin' }),
      { answers: { 'word_batches.find_item': [itemRow({ status: 'queued' })] } }
    );
    expect(env.error).toMatchObject({ _tag: 'ConflictError' });
  });

  it('puts the chat’s next proposal on the board, with what the chat cost', async () => {
    const { tx, queries } = recordingTransaction();
    const earlier = { ...reply(PROPOSAL), id: 'a0', metadata: { cost: 0.01 } };
    await followNewWordChatProposal(tx, { chatId: 'c1', messages: [earlier, reply(PROPOSAL)] });
    expect(queries).toHaveLength(2);
    expect(queries[0]?.params).toEqual(
      expect.arrayContaining(['proposed', JSON.stringify(PROPOSAL), 'call-1', 'c1', 7])
    );
    // a run still going settles itself
    expect(queries[0]?.sql).toMatch(/"status" not in/);
    expect(queries[0]?.params).toEqual(expect.arrayContaining(['queued', 'running']));
    expect(queries[1]?.params[0]).toBeCloseTo(0.03);
  });

  it('keeps the board as it is without a usable proposal in the newest reply', async () => {
    const { tx, queries } = recordingTransaction();
    const refused = reply(proposalOf([], { ok: false }));
    const none = reply(proposalOf([], { no_words_reason: 'none' }));
    const asked: AgentUIMessage = { id: 'u1', role: 'user', parts: [] };
    for (const messages of [[refused], [none], [reply(PROPOSAL), asked]]) {
      await followNewWordChatProposal(tx, { chatId: 'c1', messages });
    }
    expect(queries).toEqual([]);
  });
});
