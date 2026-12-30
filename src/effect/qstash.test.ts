import { Effect, Layer, Schema } from 'effect';
import { describe, expect, it, layer } from '@effect/vitest';
import { afterEach, beforeEach, vi } from 'vitest';
import { AppConfig } from './config';
import {
  decodeQstashPayload,
  IMAGE_INSTANT_GLOBAL_FLOW_KEY,
  imageBatchFlushPayloadSchema,
  imageBatchKey,
  imageBatchPollPayloadSchema,
  imageJobPayloadSchema,
  QStashPublisher
} from './qstash';

const publisher = (siteUrl: string | undefined) =>
  QStashPublisher.Live.pipe(
    Layer.provide(
      Layer.effect(AppConfig)(
        Effect.gen(function* () {
          const config = yield* AppConfig;
          return { ...config, siteUrl, qstashUrl: 'https://qstash.test', isQstashEnabled: true };
        })
      ).pipe(Layer.provide(AppConfig.Live))
    )
  );

const fetchMock = vi.fn<typeof fetch>();

const sentRequest = () => {
  const [url, init] = fetchMock.mock.calls[0] ?? [];
  return { url: String(url), method: init?.method, headers: new Headers(init?.headers), init };
};

const batchBodySchema = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      destination: Schema.String,
      headers: Schema.Record(Schema.String, Schema.String),
      body: Schema.String
    })
  )
);
const sentMessages = () =>
  Schema.decodeUnknownSync(batchBodySchema)(sentRequest().init?.body).map(
    ({ destination, headers, body }) => ({
      destination,
      headers: new Headers(headers),
      body: JSON.parse(body)
    })
  );

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const delivery = { parallelism: 4, retries: 2, timeoutSeconds: 800 };

layer(publisher('https://akshara.test'))('QStashPublisher', (it) => {
  it.effect('publishes one message per instant image job', () =>
    Effect.gen(function* () {
      fetchMock.mockImplementation(async () =>
        Response.json([{ messageId: 'msg-1' }, { messageId: 'msg-2' }])
      );
      const qstash = yield* QStashPublisher;
      const ids = yield* qstash.publishImageJobs({
        ...delivery,
        flowControlKey: IMAGE_INSTANT_GLOBAL_FLOW_KEY,
        label: imageBatchKey(9),
        jobs: [
          { jobId: 1, deduplicationId: 'image-1' },
          { jobId: 2, deduplicationId: 'image-2' }
        ]
      });
      expect(ids).toEqual(['msg-1', 'msg-2']);
      expect(sentRequest().url).toBe('https://qstash.test/v2/batch');

      const messages = sentMessages();
      expect(messages.map(({ body }) => body)).toEqual([{ job_id: 1 }, { job_id: 2 }]);
      const [first] = messages;
      expect(first?.destination).toBe('https://akshara.test/api/agents/image-batch/run');
      expect(Object.fromEntries(first?.headers ?? [])).toMatchObject({
        'upstash-failure-callback': 'https://akshara.test/api/agents/image-batch/failed',
        'upstash-deduplication-id': 'image-1',
        'upstash-flow-control-key': 'akshara-image-instant',
        'upstash-flow-control-value': 'parallelism=4',
        'upstash-label': 'akshara-image-batch-9',
        'upstash-retries': '2',
        'upstash-timeout': '800s'
      });
    })
  );

  it.effect('still sends the items of the other batches to their own routes', () =>
    Effect.gen(function* () {
      const qstash = yield* QStashPublisher;
      const items = [{ itemId: 5, deduplicationId: 'item-5' }];
      for (const [publish, path, key] of [
        [qstash.publishBatchItems, 'batch', 'akshara-agent-batch-3'],
        [qstash.publishWordBatchItems, 'word-batch', 'akshara-word-batch-3']
      ] as const) {
        fetchMock.mockReset();
        fetchMock.mockImplementation(async () => Response.json([{ messageId: 'msg-5' }]));
        expect(yield* publish({ ...delivery, batchId: 3, items })).toEqual(['msg-5']);
        const [message] = sentMessages();
        expect(message?.destination).toBe(`https://akshara.test/api/agents/${path}/run`);
        expect(message?.body).toEqual({ item_id: 5 });
        expect(message?.headers.get('upstash-flow-control-key')).toBe(key);
        expect(message?.headers.get('upstash-failure-callback')).toBe(
          `https://akshara.test/api/agents/${path}/failed`
        );
      }
    })
  );

  it.effect('sends nothing for no jobs', () =>
    Effect.gen(function* () {
      const qstash = yield* QStashPublisher;
      const none = { ...delivery, flowControlKey: 'k', label: 'l', jobs: [] };
      expect(yield* qstash.publishImageJobs(none)).toEqual([]);
      expect(fetchMock).not.toHaveBeenCalled();
    })
  );

  it.effect('cancels the messages of a flow-control key', () =>
    Effect.gen(function* () {
      fetchMock.mockImplementation(async () => Response.json({ cancelled: 3 }));
      const qstash = yield* QStashPublisher;
      expect(yield* qstash.cancelImageBatch(imageBatchKey(9))).toBe(3);
      const { method, url, init } = sentRequest();
      expect(method).toBe('DELETE');
      expect(`${url} ${String(init?.body)}`).toContain('akshara-image-batch-9');
    })
  );

  it.effect('schedules a poll', () =>
    Effect.gen(function* () {
      fetchMock.mockImplementation(async () => Response.json({ messageId: 'msg-poll' }));
      const qstash = yield* QStashPublisher;
      const id = yield* qstash.scheduleImageBatchPoll({
        localBatchId: '7',
        pollAttempt: 0,
        delaySeconds: 180,
        deduplicationId: 'poll-7-0'
      });
      expect(id).toBe('msg-poll');
      const { url, headers, init } = sentRequest();
      expect(url).toContain('https://akshara.test/api/agents/image-batch/poll');
      expect(JSON.parse(String(init?.body))).toEqual({ local_batch_id: '7', poll_attempt: 0 });
      expect(Object.fromEntries(headers)).toMatchObject({
        'upstash-delay': '180s',
        'upstash-deduplication-id': 'poll-7-0',
        'upstash-retries': '3',
        'upstash-label': 'akshara-image-batch-poll'
      });
    })
  );

  it.effect('schedules a flush, with or without a reason', () =>
    Effect.gen(function* () {
      const qstash = yield* QStashPublisher;
      for (const [reason, body] of [
        ['quiet', { reason: 'quiet' }],
        [undefined, {}]
      ] as const) {
        fetchMock.mockReset();
        fetchMock.mockImplementation(async () => Response.json({ messageId: 'msg-flush' }));
        const input = { delaySeconds: 300, deduplicationId: 'flush-1', reason };
        expect(yield* qstash.scheduleImageBatchFlush(input)).toBe('msg-flush');
        const { url, headers, init } = sentRequest();
        expect(url).toContain('https://akshara.test/api/agents/image-batch/flush');
        expect(JSON.parse(String(init?.body))).toEqual(body);
        expect(Object.fromEntries(headers)).toMatchObject({
          'upstash-delay': '300s',
          'upstash-retries': '2',
          'upstash-label': 'akshara-image-batch-flush'
        });
      }
    })
  );

  it.effect('reports a refusal as a QueueError', () =>
    Effect.gen(function* () {
      fetchMock.mockImplementation(async () => new Response('bad token', { status: 401 }));
      const qstash = yield* QStashPublisher;
      const error = yield* Effect.flip(
        qstash.scheduleImageBatchFlush({ delaySeconds: 1, deduplicationId: 'flush-1' })
      );
      expect(error).toMatchObject({
        _tag: 'QueueError',
        operation: 'schedule_image_batch_flush'
      });
    })
  );
});

layer(publisher(undefined))('QStashPublisher without a public URL', (it) => {
  it.effect('schedules nothing', () =>
    Effect.gen(function* () {
      const qstash = yield* QStashPublisher;
      const error = yield* Effect.flip(
        qstash.scheduleImageBatchPoll({
          localBatchId: '7',
          pollAttempt: 0,
          delaySeconds: 180,
          deduplicationId: 'poll-7-0'
        })
      );
      expect(error._tag).toBe('ConfigError');
      expect(fetchMock).not.toHaveBeenCalled();
    })
  );
});

describe('image batch payloads', () => {
  it.effect.each([
    [imageJobPayloadSchema, { job_id: 1 }, { job_id: 0 }],
    [
      imageBatchPollPayloadSchema,
      { local_batch_id: '7', poll_attempt: 0 },
      { local_batch_id: '', poll_attempt: 0 }
    ],
    [
      imageBatchPollPayloadSchema,
      { local_batch_id: '7', poll_attempt: 3 },
      { local_batch_id: '7', poll_attempt: -1 }
    ],
    [imageBatchFlushPayloadSchema, {}, { reason: 1 }]
  ] as const)('%#: decodes the right one, refuses the wrong one', ([schema, right, wrong]) =>
    Effect.gen(function* () {
      expect(yield* decodeQstashPayload(schema, right)).toEqual(right);
      const error = yield* Effect.flip(decodeQstashPayload(schema, wrong));
      expect(error._tag).toBe('BadRequestError');
    })
  );
});
