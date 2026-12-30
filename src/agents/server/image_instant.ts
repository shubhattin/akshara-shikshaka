import { Effect } from 'effect';
import { and, eq, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { word_image_jobs } from '~/db/schema';
import { BATCH_RETRIES } from '~/agents/batch';
import {
  BATCH_CANCELLED_CODE,
  IMAGE_BATCH_INSTANT_PARALLELISM,
  IMAGE_ESTIMATED_COST_USD
} from '~/agents/image_batch';
import { AiProvider } from '~/effect/ai';
import { enqueueBackground } from '~/effect/background';
import { dbRun } from '~/effect/database';
import { QueueError, type KnownError } from '~/effect/errors';
import { reportSwallowedEffect } from '~/effect/posthog_error';
import { IMAGE_INSTANT_GLOBAL_FLOW_KEY, imageBatchKey, QStashPublisher } from '~/effect/qstash';
import { describeError } from './batch_shared';
import {
  endedAs,
  failImageJobs,
  findImageJob,
  IMAGE_JOB_TIMEOUT_SECONDS,
  staleImageJobBefore,
  type ImageJob
} from './image_jobs';
import { completeImageJob } from './image_job_settle';

/** Pictures generated at once, one QStash message per job, for twice the price of a batch. */

// ---------------------------------------------------------------- dispatch

/**
 * Have these queued jobs (of one image batch, or of none) generated: through QStash in production,
 * in-process elsewhere. Jobs that could not be sent are failed, to be retried from the board.
 */
export const dispatchInstantImageJobs = Effect.fn('image_instant.dispatch')(function* (
  jobIds: readonly number[],
  batchId: number | null
) {
  if (jobIds.length === 0) return;
  const qstash = yield* QStashPublisher;
  if (!qstash.enabled) {
    // Local / preview: QStash cannot reach this server.
    yield* enqueueBackground(() =>
      import('~/effect/runtime').then(({ appRuntime }) =>
        appRuntime.runPromise(
          Effect.forEach(jobIds, (jobId) => Effect.ignore(runInstantImageJob(jobId, false)), {
            concurrency: IMAGE_BATCH_INSTANT_PARALLELISM,
            discard: true
          })
        )
      )
    );
    return;
  }
  const flowControlKey = batchId === null ? IMAGE_INSTANT_GLOBAL_FLOW_KEY : imageBatchKey(batchId);
  const messageIds = yield* qstash
    .publishImageJobs({
      flowControlKey,
      label: flowControlKey,
      // a fresh id per dispatch: a duplicate delivery is caught by the claim in runInstantImageJob
      jobs: jobIds.map((jobId) => ({
        jobId,
        deduplicationId: `akshara-image-job-${jobId}-${Date.now()}`
      })),
      parallelism: IMAGE_BATCH_INSTANT_PARALLELISM,
      retries: BATCH_RETRIES,
      timeoutSeconds: IMAGE_JOB_TIMEOUT_SECONDS
    })
    .pipe(
      Effect.catch((error) =>
        reportSwallowedEffect(error, 'image_instant.publish', { jobs: jobIds.length }).pipe(
          Effect.andThen(
            failImageJobs(jobIds, ['queued'], {
              code: 'not_queued',
              message: `Could not be queued: ${describeError(error)}`
            })
          ),
          Effect.as<string[]>([])
        )
      )
    );
  yield* Effect.forEach(
    messageIds,
    (messageId, index) =>
      dbRun('image_instant.message_id', (client) =>
        client
          .update(word_image_jobs)
          .set({ qstash_message_id: messageId })
          .where(eq(word_image_jobs.id, jobIds[index]!))
      ),
    { concurrency: 8, discard: true }
  );
});

// ---------------------------------------------------------------- run one job

/**
 * Take the job: queued, or "processing" for longer than a picture takes (its function was killed).
 * QStash delivers at least once, so a duplicate delivery finds nothing to claim.
 */
const claimJob = Effect.fn('image_instant.claim')(function* (jobId: number) {
  const [job] = yield* dbRun('image_instant.claim', (client) =>
    client
      .update(word_image_jobs)
      .set({
        status: 'processing',
        attempts: sql`${word_image_jobs.attempts} + 1`,
        started_at: new Date(),
        finished_at: null,
        // the mark of a cancelled batch outlives a run that died: the job is not to be paid for again
        error_code: sql`case when ${word_image_jobs.error_code} = ${BATCH_CANCELLED_CODE}
          then ${word_image_jobs.error_code} end`,
        error: null
      })
      .where(
        and(
          eq(word_image_jobs.id, jobId),
          eq(word_image_jobs.transport, 'instant'),
          or(
            eq(word_image_jobs.status, 'queued'),
            and(
              eq(word_image_jobs.status, 'processing'),
              lt(word_image_jobs.updated_at, staleImageJobBefore())
            )
          )
        )
      )
      .returning()
  );
  return job ?? null;
});

/** End a run whose batch was cancelled. */
const cancelClaimed = (jobId: number) =>
  dbRun('image_instant.cancelled', (client) =>
    client
      .update(word_image_jobs)
      .set({
        status: endedAs('cancelled'),
        error: 'The batch was cancelled',
        finished_at: new Date()
      })
      .where(and(eq(word_image_jobs.id, jobId), eq(word_image_jobs.status, 'processing')))
  ).pipe(Effect.asVoid);

const generatePicture = Effect.fn('image_instant.generate')(function* (prompt: string) {
  const ai = yield* AiProvider;
  const { base64 } = yield* ai.generateImage({
    prompt,
    size: '1024x1024',
    quality: 'medium',
    background: 'transparent',
    outputFormat: 'webp'
  });
  return Buffer.from(base64, 'base64');
});

/** The AI SDK says so of an answer that would be the same again (a refused prompt, a bad key). */
const final_answer_schema = z.object({ isRetryable: z.literal(false) });

/** Provider, storage and database failures a later attempt may get past. */
const mayRetry = (error: KnownError) =>
  error._tag === 'AiProviderError'
    ? !final_answer_schema.safeParse(error.cause).success
    : error._tag === 'StorageError' || error._tag === 'DatabaseError';

/** The job back in the queue for QStash's next delivery, unless it was cancelled meanwhile. */
const requeue = Effect.fn('image_instant.requeue')(function* (jobId: number, reason: string) {
  const requeued = yield* dbRun('image_instant.requeue', (client) =>
    client
      .update(word_image_jobs)
      .set({ status: 'queued', error: reason })
      .where(
        and(
          eq(word_image_jobs.id, jobId),
          eq(word_image_jobs.status, 'processing'),
          or(
            isNull(word_image_jobs.error_code),
            ne(word_image_jobs.error_code, BATCH_CANCELLED_CODE)
          )
        )
      )
      .returning({ id: word_image_jobs.id })
  );
  return requeued.length > 0;
});

/** What came of a failed run: another delivery (fails), or the end of the job. */
const afterFailure = Effect.fn('image_instant.after_failure')(function* (
  job: ImageJob,
  error: KnownError,
  fromQstash: boolean
) {
  const message = describeError(error);
  if (fromQstash && mayRetry(error) && job.attempts <= BATCH_RETRIES) {
    if (yield* requeue(job.id, message)) return yield* Effect.fail(error);
    yield* cancelClaimed(job.id);
    return;
  }
  // answered as done, so no boundary reports it
  yield* reportSwallowedEffect(error, 'image_instant.job', { job_id: job.id });
  yield* failImageJobs([job.id], ['processing'], { code: error._tag, message });
});

/**
 * One job's run: its picture generated, saved, and applied to the word or left to review. Fails (so
 * QStash redelivers) only when a retry may help and attempts remain; otherwise the job is marked
 * failed and the run answers done.
 */
export const runInstantImageJob = Effect.fn('image_instant.run')(function* (
  jobId: number,
  /** QStash will redeliver when this run fails */
  fromQstash: boolean
) {
  const job = yield* claimJob(jobId);
  if (!job) {
    const current = yield* findImageJob(jobId);
    // A redelivery right after a run was killed finds it "processing" but not yet stale: fail so
    // QStash tries again later, once it can be claimed.
    if (fromQstash && current.transport === 'instant' && current.status === 'processing') {
      return yield* Effect.fail(
        QueueError.make({ operation: 'claim_image_job', cause: new Error('Still running') })
      );
    }
    return { job_id: jobId, status: 'skipped' as const };
  }
  if (job.error_code === BATCH_CANCELLED_CODE) {
    yield* cancelClaimed(job.id);
    return { job_id: jobId, status: 'cancelled' as const };
  }
  yield* completeImageJob(
    job,
    generatePicture(job.prompt_snapshot),
    IMAGE_ESTIMATED_COST_USD.instant
  ).pipe(Effect.catch((error) => afterFailure(job, error, fromQstash)));
  const { status } = yield* findImageJob(jobId);
  return { job_id: jobId, status };
});

/** QStash gave up on a delivery (retries used up, or the function kept dying). */
export const markImageJobUndeliverable = (jobId: number, reason: string) =>
  dbRun('image_instant.mark_undeliverable', (client) =>
    client
      .update(word_image_jobs)
      .set({
        status: endedAs('failed'),
        error_code: 'undeliverable',
        error: reason,
        finished_at: new Date()
      })
      .where(
        and(
          eq(word_image_jobs.id, jobId),
          eq(word_image_jobs.transport, 'instant'),
          or(
            eq(word_image_jobs.status, 'queued'),
            // a live run finishes on its own; a dead one can be retried from the board once stale
            and(
              eq(word_image_jobs.status, 'processing'),
              lt(word_image_jobs.updated_at, staleImageJobBefore())
            )
          )
        )
      )
  ).pipe(Effect.asVoid);
