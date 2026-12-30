import { Context, Effect, Layer, Redacted, Schema } from 'effect';
import { Client } from '@upstash/qstash';
import { AppConfig } from './config';
import { BadRequestError, ConfigError, QueueError } from './errors';

/** Routes QStash delivers to; all under `/api/agents/**` so they get the long function timeout. */
export type QstashPath =
  | '/api/agents/batch/run'
  | '/api/agents/batch/failed'
  | '/api/agents/word-batch/run'
  | '/api/agents/word-batch/failed'
  | '/api/agents/image-batch/run'
  | '/api/agents/image-batch/failed'
  | '/api/agents/image-batch/poll'
  | '/api/agents/image-batch/flush';

/** Destination URL a message is published to — also the signed `sub` the receiver must match. */
export const qstashTargetUrl = (siteUrl: string, path: QstashPath) => `${siteUrl}${path}`;

const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0));

export const batchItemPayloadSchema = Schema.Struct({ item_id: PositiveInt });
export type BatchItemPayload = typeof batchItemPayloadSchema.Type;

/** Generate one picture at once (instant transport). */
export const imageJobPayloadSchema = Schema.Struct({ job_id: PositiveInt });
export type ImageJobPayload = typeof imageJobPayloadSchema.Type;

/** Look at one OpenAI batch, by our own id of it. */
export const imageBatchPollPayloadSchema = Schema.Struct({
  local_batch_id: Schema.String.check(Schema.isMinLength(1)),
  poll_attempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
});
export type ImageBatchPollPayload = typeof imageBatchPollPayloadSchema.Type;

/** Send the staged image jobs to OpenAI. */
export const imageBatchFlushPayloadSchema = Schema.Struct({
  reason: Schema.optional(Schema.String)
});
export type ImageBatchFlushPayload = typeof imageBatchFlushPayloadSchema.Type;

/**
 * What QStash posts to a failure callback once a message has used up its retries: the original
 * message's body (base64) and the last response from the destination.
 */
export const failureCallbackSchema = Schema.Struct({
  sourceBody: Schema.optional(Schema.String),
  status: Schema.optional(Schema.Number),
  body: Schema.optional(Schema.String),
  sourceMessageId: Schema.optional(Schema.String)
});

/** Every message of one batch shares this key: the batch's parallelism and its cancel filter. */
export const batchFlowControlKey = (batchId: number) => `akshara-agent-batch-${batchId}`;

/** Label shown in the Upstash console logs, to filter one batch's deliveries. */
export const batchLabel = (batchId: number) => `akshara-batch-${batchId}`;

/** A word batch's flow-control key and label (batches of all kinds share one id sequence). */
export const wordBatchKey = (batchId: number) => `akshara-word-batch-${batchId}`;

/** An image batch's flow-control key and label. */
export const imageBatchKey = (batchId: number) => `akshara-image-batch-${batchId}`;

/** Flow-control key of instant image jobs that share one limit, whichever batch they are from. */
export const IMAGE_INSTANT_GLOBAL_FLOW_KEY = 'akshara-image-instant';

type PublishItemsInput = {
  batchId: number;
  items: { itemId: number; deduplicationId: string }[];
  parallelism: number;
  retries: number;
  timeoutSeconds: number;
};

type PublishImageJobsInput = {
  /** `imageBatchKey(…)` or `IMAGE_INSTANT_GLOBAL_FLOW_KEY`; also what `cancelImageBatch` takes. */
  flowControlKey: string;
  label: string;
  jobs: { jobId: number; deduplicationId: string }[];
  parallelism: number;
  retries: number;
  timeoutSeconds: number;
};

/** Messages of one kind, delivered `parallelism` at a time and reported when they fail for good. */
type PublishMessagesInput<Payload> = {
  operation: string;
  runPath: QstashPath;
  failedPath: QstashPath;
  flowControlKey: string;
  label: string;
  messages: { body: Payload; deduplicationId: string }[];
  parallelism: number;
  retries: number;
  timeoutSeconds: number;
};

type PublishDelayedInput<Payload> = {
  operation: string;
  path: QstashPath;
  body: Payload;
  delaySeconds: number;
  deduplicationId: string;
  retries: number;
  label: string;
};

/** Where the items of one kind of batch are delivered, and what tells its batches apart. */
type BatchTarget = {
  operation: string;
  runPath: QstashPath;
  failedPath: QstashPath;
  flowControlKey: (batchId: number) => string;
  label: (batchId: number) => string;
};

const GESTURE_BATCH_TARGET: BatchTarget = {
  operation: 'publish_batch_items',
  runPath: '/api/agents/batch/run',
  failedPath: '/api/agents/batch/failed',
  flowControlKey: batchFlowControlKey,
  label: batchLabel
};

const WORD_BATCH_TARGET: BatchTarget = {
  operation: 'publish_word_batch_items',
  runPath: '/api/agents/word-batch/run',
  failedPath: '/api/agents/word-batch/failed',
  flowControlKey: wordBatchKey,
  label: wordBatchKey
};

const tryQueue = <A>(operation: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => QueueError.make({ operation, cause })
  }).pipe(Effect.annotateLogs({ category: 'qstash', operation }));

export class QStashPublisher extends Context.Service<
  QStashPublisher,
  {
    /** False outside production: batches then run in-process (QStash cannot reach localhost). */
    readonly enabled: boolean;
    /** Fails when QStash is on but there is no public URL to deliver to. */
    readonly ready: Effect.Effect<void, ConfigError>;
    /**
     * One message per batch item, delivered at most `parallelism` at a time, retried on 5xx and
     * reported to the failure callback once retries run out. Returns the QStash message id per
     * item (same order).
     */
    readonly publishBatchItems: (
      input: PublishItemsInput
    ) => Effect.Effect<string[], QueueError | ConfigError>;
    /** Drop a batch's messages not delivered yet (running ones finish or see the cancel). */
    readonly cancelBatch: (batchId: number) => Effect.Effect<number, QueueError>;
    /** `publishBatchItems` for the items of a word batch. */
    readonly publishWordBatchItems: (
      input: PublishItemsInput
    ) => Effect.Effect<string[], QueueError | ConfigError>;
    /** `cancelBatch` for a word batch. */
    readonly cancelWordBatch: (batchId: number) => Effect.Effect<number, QueueError>;
    /** One message per instant image job; as `publishBatchItems` otherwise. */
    readonly publishImageJobs: (
      input: PublishImageJobsInput
    ) => Effect.Effect<string[], QueueError | ConfigError>;
    /** Drop the image jobs published under this key and not delivered yet. */
    readonly cancelImageBatch: (flowControlKey: string) => Effect.Effect<number, QueueError>;
    /** Look at an OpenAI batch after a delay. Returns the QStash message id. */
    readonly scheduleImageBatchPoll: (input: {
      localBatchId: string;
      pollAttempt: number;
      delaySeconds: number;
      deduplicationId: string;
    }) => Effect.Effect<string, QueueError | ConfigError>;
    /** Send the staged image jobs to OpenAI after a delay. Returns the QStash message id. */
    readonly scheduleImageBatchFlush: (input: {
      delaySeconds: number;
      deduplicationId: string;
      reason?: string;
    }) => Effect.Effect<string, QueueError | ConfigError>;
  }
>()('QStashPublisher') {
  static readonly Live = Layer.effect(QStashPublisher)(
    Effect.gen(function* () {
      const config = yield* AppConfig;
      // the account's region (QSTASH_URL) when set, the SDK's default otherwise
      const client = new Client({
        token: Redacted.value(config.qstashToken),
        baseUrl: config.qstashUrl
      });
      const enabled = config.isQstashEnabled;

      const siteUrl = () =>
        config.siteUrl
          ? Effect.succeed(config.siteUrl)
          : Effect.fail(
              ConfigError.make({
                message: 'VITE_BASE_URL is not set: QStash has no public URL to deliver to'
              })
            );

      const publishMessages = <Payload>(input: PublishMessagesInput<Payload>) =>
        Effect.gen(function* () {
          if (input.messages.length === 0) return [];
          const site = yield* siteUrl();
          const responses = yield* tryQueue(input.operation, () =>
            client.batchJSON(
              input.messages.map(({ body, deduplicationId }) => ({
                url: qstashTargetUrl(site, input.runPath),
                body,
                deduplicationId,
                retries: input.retries,
                timeout: input.timeoutSeconds,
                failureCallback: qstashTargetUrl(site, input.failedPath),
                flowControl: { key: input.flowControlKey, parallelism: input.parallelism },
                label: input.label
              }))
            )
          );
          console.log(`[qstash] published ${input.messages.length} items (${input.label})`);
          return responses.map((response) => response.messageId);
        });

      const publishTo =
        (target: BatchTarget) =>
        ({ batchId, items, parallelism, retries, timeoutSeconds }: PublishItemsInput) =>
          publishMessages<BatchItemPayload>({
            operation: target.operation,
            runPath: target.runPath,
            failedPath: target.failedPath,
            flowControlKey: target.flowControlKey(batchId),
            label: target.label(batchId),
            messages: items.map(({ itemId, deduplicationId }) => ({
              body: { item_id: itemId },
              deduplicationId
            })),
            parallelism,
            retries,
            timeoutSeconds
          });

      const publishDelayed = <Payload>(input: PublishDelayedInput<Payload>) =>
        Effect.gen(function* () {
          const site = yield* siteUrl();
          const response = yield* tryQueue(input.operation, () =>
            client.publishJSON({
              url: qstashTargetUrl(site, input.path),
              body: input.body,
              delay: input.delaySeconds,
              deduplicationId: input.deduplicationId,
              retries: input.retries,
              label: input.label
            })
          );
          return response.messageId;
        });

      const cancelKey = (operation: string, flowControlKey: string) =>
        tryQueue(operation, async () => {
          const { cancelled } = await client.messages.cancel({ filter: { flowControlKey } });
          return cancelled;
        });

      return {
        enabled,
        ready: enabled ? Effect.asVoid(siteUrl()) : Effect.void,
        publishBatchItems: publishTo(GESTURE_BATCH_TARGET),
        cancelBatch: (batchId) => cancelKey('cancel_batch', batchFlowControlKey(batchId)),
        publishWordBatchItems: publishTo(WORD_BATCH_TARGET),
        cancelWordBatch: (batchId) => cancelKey('cancel_word_batch', wordBatchKey(batchId)),
        publishImageJobs: ({ jobs, ...delivery }) =>
          publishMessages<ImageJobPayload>({
            ...delivery,
            operation: 'publish_image_jobs',
            runPath: '/api/agents/image-batch/run',
            failedPath: '/api/agents/image-batch/failed',
            messages: jobs.map(({ jobId, deduplicationId }) => ({
              body: { job_id: jobId },
              deduplicationId
            }))
          }),
        cancelImageBatch: (flowControlKey) => cancelKey('cancel_image_batch', flowControlKey),
        scheduleImageBatchPoll: ({ localBatchId, pollAttempt, delaySeconds, deduplicationId }) =>
          publishDelayed<ImageBatchPollPayload>({
            operation: 'schedule_image_batch_poll',
            path: '/api/agents/image-batch/poll',
            body: { local_batch_id: localBatchId, poll_attempt: pollAttempt },
            delaySeconds,
            deduplicationId,
            retries: 3,
            label: 'akshara-image-batch-poll'
          }),
        scheduleImageBatchFlush: ({ delaySeconds, deduplicationId, reason }) =>
          publishDelayed<ImageBatchFlushPayload>({
            operation: 'schedule_image_batch_flush',
            path: '/api/agents/image-batch/flush',
            body: { reason },
            delaySeconds,
            deduplicationId,
            retries: 2,
            label: 'akshara-image-batch-flush'
          })
      };
    })
  );
}

export const decodeQstashPayload = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  // SAFETY: this function is the QStash I/O boundary — its whole job is decoding the
  // untrusted wire payload with the caller-supplied schema, so `input` is inherently unknown.
  // oxlint-disable-next-line anti-slop/no-unknown-parameters
  input: unknown
): Effect.Effect<S['Type'], BadRequestError> =>
  Effect.try({
    try: () => Schema.decodeUnknownSync(schema)(input),
    catch: () => BadRequestError.make({ message: 'Invalid QStash payload' })
  });
