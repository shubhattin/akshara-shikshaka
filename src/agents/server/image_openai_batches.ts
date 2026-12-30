import { Effect } from 'effect';
import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  notInArray,
  or,
  type SQL
} from 'drizzle-orm';
import { openai_batches, word_image_jobs } from '~/db/schema';
import { STALE_RUN_MS } from '~/agents/batch';
import {
  IMAGE_BATCH_QUIET_FLUSH_SECONDS,
  IMAGE_ESTIMATED_COST_USD,
  type OpenAiBatchStatus
} from '~/agents/image_batch';
import { enqueueBackground } from '~/effect/background';
import { dbRun, dbTransaction } from '~/effect/database';
import {
  ConflictError,
  NotFoundError,
  type AiProviderError,
  type BadRequestError,
  type KnownError
} from '~/effect/errors';
import {
  isOpenAiBatchTerminal,
  nextOpenAiPollDelaySeconds,
  OPENAI_IMAGE_BATCH_CHUNK_SIZE,
  OpenAiBatchClient,
  type OpenAiBatchSnapshot,
  type OpenAiCreatedBatch,
  type OpenAiImageBatchLineOutcome
} from '~/effect/openai_batch';
import { reportSwallowedEffect } from '~/effect/posthog_error';
import { QStashPublisher } from '~/effect/qstash';
import { describeError } from './batch_shared';
import { failImageJobs, staleImageJobBefore, type ImageJob } from './image_jobs';
import { completeImageJob } from './image_job_settle';

/**
 * Pictures generated through OpenAI's Batch API. Staged jobs are sent in chunks (`openai_batches`)
 * once there are enough of them, or a few minutes later; QStash then looks at each batch until it is
 * over and its pictures are saved.
 */

type OpenAiBatch = typeof openai_batches.$inferSelect;
type StagedJob = Pick<ImageJob, 'id' | 'prompt_snapshot'>;

/** Most OpenAI batches one flush sends. */
const MAX_CHUNKS_PER_FLUSH = 12;
/** An OpenAI batch whose next poll is this long overdue has lost it. */
const OVERDUE_POLL_MS = 10 * 60_000;
/** Pictures of a finished batch resized and saved at once. */
const SAVE_CONCURRENCY = 3;

const FINAL_STATUSES: OpenAiBatchStatus[] = ['completed', 'failed', 'expired', 'cancelled'];
export const unfinishedOpenAiBatches = notInArray(openai_batches.status, FINAL_STATUSES);

const customId = (jobId: number) => `job-${jobId}`;
const inSeconds = (seconds: number) => new Date(Date.now() + seconds * 1000);

/**
 * Never touches a finished batch: a slow duplicate poll must not reopen it. Returns how many rows
 * were updated (0 or 1).
 */
const updateOpenAiBatch = (
  localBatchId: string,
  set: Partial<typeof openai_batches.$inferInsert>,
  onlyWhile?: SQL
) =>
  dbRun('openai_batches.update', (client) =>
    client
      .update(openai_batches)
      .set(set)
      .where(and(eq(openai_batches.id, localBatchId), unfinishedOpenAiBatches, onlyWhile))
      .returning({ id: openai_batches.id })
  ).pipe(Effect.map((updated) => updated.length));

/** Recorded, but not (known to be) accepted by OpenAI. */
const notSentYet = and(
  eq(openai_batches.status, 'submitting'),
  isNull(openai_batches.openai_batch_id)
);

// ---------------------------------------------------------------- scheduling

/** Have QStash look at the batch later; without it (local, preview) an admin checks by hand. */
const schedulePoll = Effect.fn('openai_batches.schedule_poll')(function* (input: {
  localBatchId: string;
  pollAttempt: number;
  delaySeconds: number;
  /** Told apart from the poll it stands in for */
  rearmed?: boolean;
}) {
  const qstash = yield* QStashPublisher;
  if (!qstash.enabled) return;
  const { localBatchId, pollAttempt, delaySeconds } = input;
  yield* qstash.scheduleImageBatchPoll({
    localBatchId,
    pollAttempt,
    delaySeconds,
    deduplicationId: `akshara-image-poll-${localBatchId}-${pollAttempt}${input.rearmed ? `-rearm-${Date.now()}` : ''}`
  });
});

/**
 * Send the staged jobs in a few minutes, together with those staged until then. Every call within
 * one window asks for the same flush; it comes after the window ends, so after all of them.
 */
const scheduleFlush = Effect.fn('openai_batches.schedule_flush')(function* () {
  const qstash = yield* QStashPublisher;
  if (!qstash.enabled) return;
  const window = Math.floor(Date.now() / (IMAGE_BATCH_QUIET_FLUSH_SECONDS * 1000));
  yield* qstash.scheduleImageBatchFlush({
    delaySeconds: IMAGE_BATCH_QUIET_FLUSH_SECONDS,
    deduplicationId: `akshara-image-flush-${window}`,
    reason: 'quiet_window'
  });
});

// ---------------------------------------------------------------- sending staged jobs

/** Cancelling an image batch cancels its staged jobs; one staged since was asked for again. */
const stagedJobs = (batchId: number | undefined) =>
  and(
    eq(word_image_jobs.status, 'staged'),
    batchId === undefined ? undefined : eq(word_image_jobs.batch_id, batchId)
  );

/**
 * Take the oldest staged jobs for a new OpenAI batch, recorded before anything is sent. None when
 * there are fewer than `minimum`. Jobs another flush is taking right now are left to it.
 */
const claimStagedJobs = (
  localBatchId: string,
  { batchId, minimum }: { batchId?: number; minimum: number }
) =>
  dbTransaction('openai_batches.claim_staged', async (tx): Promise<StagedJob[]> => {
    const jobs = await tx
      .select({ id: word_image_jobs.id, prompt_snapshot: word_image_jobs.prompt_snapshot })
      .from(word_image_jobs)
      .where(stagedJobs(batchId))
      .orderBy(asc(word_image_jobs.id))
      .limit(OPENAI_IMAGE_BATCH_CHUNK_SIZE)
      .for('update', { skipLocked: true });
    if (jobs.length === 0 || jobs.length < minimum) return [];
    // OpenAI would refuse the whole batch for one of these
    const blank = jobs.filter(({ prompt_snapshot }) => prompt_snapshot.trim() === '');
    if (blank.length > 0) {
      await tx
        .update(word_image_jobs)
        .set({
          status: 'failed',
          error_code: 'invalid_request',
          error: 'The prompt of this image is blank',
          finished_at: new Date()
        })
        .where(
          inArray(
            word_image_jobs.id,
            blank.map(({ id }) => id)
          )
        );
    }
    const sendable = jobs.filter((job) => !blank.includes(job));
    if (sendable.length === 0) return [];
    await tx
      .insert(openai_batches)
      .values({ id: localBatchId, status: 'submitting', request_count: sendable.length });
    await tx
      .update(word_image_jobs)
      .set({
        status: 'submitted',
        openai_batch_local_id: localBatchId,
        started_at: new Date(),
        finished_at: null,
        error_code: null,
        error: null
      })
      .where(
        inArray(
          word_image_jobs.id,
          sendable.map(({ id }) => id)
        )
      );
    return sendable;
  });

/**
 * The batch and its pictures are lost: told on both, never sent again by itself. With `onlyWhile`,
 * nothing is told once the batch is past that.
 */
const failSubmission = Effect.fn('openai_batches.fail_submission')(function* (
  localBatchId: string,
  jobs: readonly StagedJob[],
  failure: { code: string; message: string },
  onlyWhile?: SQL
) {
  const updated = yield* updateOpenAiBatch(
    localBatchId,
    {
      status: 'failed',
      error: failure.message,
      failed_count: jobs.length,
      next_poll_at: null,
      finished_at: new Date()
    },
    onlyWhile
  );
  if (onlyWhile && updated === 0) return;
  yield* failImageJobs(
    jobs.map(({ id }) => id),
    ['submitted'],
    failure
  );
});

const mayHaveBeenMade = (localBatchId: string) =>
  `OpenAI may have started the batch all the same: look for akshara_local_batch_id ${localBatchId} on its Batches page before generating these images again.`;

const submissionFailure = (localBatchId: string, error: AiProviderError | BadRequestError) =>
  error._tag === 'BadRequestError'
    ? { code: 'invalid_request', message: error.message }
    : {
        code: 'submission_failed',
        message: `Sending to OpenAI failed (${error.operation}: ${describeError(error)}). ${mayHaveBeenMade(localBatchId)}`
      };

/** Stop a batch at OpenAI that could not be recorded here: nobody would read what it is paid for. */
const abandonBatch = Effect.fn('openai_batches.abandon')(function* (
  localBatchId: string,
  jobs: readonly StagedJob[],
  created: OpenAiCreatedBatch,
  error: KnownError
) {
  const client = yield* OpenAiBatchClient;
  const details = { local_batch_id: localBatchId, openai_batch_id: created.batch_id };
  yield* reportSwallowedEffect(error, 'openai_batches.record_submission', details);
  yield* client
    .cancelBatch(created.batch_id)
    .pipe(Effect.catch((cause) => reportSwallowedEffect(cause, 'openai_batches.abandon', details)));
  // when the database is still away, `settleLostSubmissions` does this later
  yield* failSubmission(localBatchId, jobs, {
    code: 'submission_not_recorded',
    message: `The OpenAI batch ${created.batch_id} could not be recorded here and was cancelled.`
  }).pipe(
    Effect.catch((cause) => reportSwallowedEffect(cause, 'openai_batches.fail_submission', details))
  );
});

/** What OpenAI made of the batch, as it is stored until its results are read. */
const acceptedBatch = (created: OpenAiCreatedBatch) => ({
  openai_batch_id: created.batch_id,
  input_file_id: created.input_file_id,
  // a batch over at once still has to be read (`pollOpenAiBatch`)
  status: isOpenAiBatchTerminal(created.status) ? ('validating' as const) : created.status
});

/** Send claimed jobs to OpenAI. Whatever goes wrong is told on the jobs, not raised. */
const submitClaimedJobs = Effect.fn('openai_batches.submit')(function* (
  localBatchId: string,
  jobs: readonly StagedJob[]
) {
  const client = yield* OpenAiBatchClient;
  const sent = yield* client
    .createImageBatch({
      requests: jobs.map(({ id, prompt_snapshot }) => ({
        custom_id: customId(id),
        prompt: prompt_snapshot,
        size: '1024x1024',
        quality: 'medium',
        background: 'transparent',
        output_format: 'webp'
      })),
      metadata: { akshara_local_batch_id: localBatchId }
    })
    .pipe(
      Effect.map((created) => ({ ok: true as const, created })),
      Effect.catch((error) =>
        reportSwallowedEffect(error, 'openai_batches.submit', {
          local_batch_id: localBatchId
        }).pipe(
          Effect.andThen(
            failSubmission(localBatchId, jobs, submissionFailure(localBatchId, error))
          ),
          Effect.as({ ok: false as const, reason: error._tag })
        )
      )
    );
  if (!sent.ok) return sent.reason === 'BadRequestError' ? 'refused' : 'unknown';

  const delaySeconds = nextOpenAiPollDelaySeconds(0) ?? 0;
  const recorded = yield* updateOpenAiBatch(localBatchId, {
    ...acceptedBatch(sent.created),
    next_poll_at: inSeconds(delaySeconds)
  }).pipe(
    Effect.retry({ times: 2 }),
    Effect.flatMap((updated) =>
      updated > 0
        ? Effect.succeed(true)
        : // OpenAI took so long that the batch was given up here (`settleLostSubmissions`)
          Effect.fail(ConflictError.make({ message: 'The batch was given up before it was sent' }))
    ),
    Effect.catch((error) =>
      abandonBatch(localBatchId, jobs, sent.created, error).pipe(Effect.as(false))
    )
  );
  if (!recorded) return 'unknown';
  // one that could not be scheduled is overdue later, and scheduled again (`rearmStaleOpenAiBatches`)
  yield* schedulePoll({ localBatchId, pollAttempt: 0, delaySeconds }).pipe(
    Effect.catch((error) =>
      reportSwallowedEffect(error, 'openai_batches.schedule_poll', { local_batch_id: localBatchId })
    )
  );
  return 'sent';
});

/**
 * Send staged jobs to OpenAI, a full chunk at a time. Fewer than a chunk wait for more, or for a
 * flush a few minutes later; `drainAll` sends them now.
 */
export const flushStagedImageJobs = Effect.fn('openai_batches.flush')(function* (
  input: { batchId?: number; drainAll?: boolean } = {}
) {
  const minimum = input.drainAll ? 1 : OPENAI_IMAGE_BATCH_CHUNK_SIZE;
  let submitted_batches = 0;
  let submitted_jobs = 0;
  for (let chunk = 0; chunk < MAX_CHUNKS_PER_FLUSH; chunk++) {
    const localBatchId = crypto.randomUUID();
    const jobs = yield* claimStagedJobs(localBatchId, { batchId: input.batchId, minimum });
    if (jobs.length === 0) break;
    const outcome = yield* submitClaimedJobs(localBatchId, jobs);
    if (outcome === 'sent') {
      submitted_batches++;
      submitted_jobs += jobs.length;
    }
    // OpenAI or the database is not well: leave the rest staged rather than fail it all
    if (outcome === 'unknown') break;
  }
  const [staged] = yield* dbRun('openai_batches.count_staged', (client) =>
    client.select({ left: count() }).from(word_image_jobs).where(stagedJobs(undefined))
  );
  if (staged && staged.left > 0) {
    yield* scheduleFlush().pipe(
      Effect.catch((error) => reportSwallowedEffect(error, 'openai_batches.schedule_flush'))
    );
  }
  return { submitted_batches, submitted_jobs };
});

// ---------------------------------------------------------------- reading results

const findOpenAiBatch = Effect.fn('openai_batches.find')(function* (localBatchId: string) {
  const [batch] = yield* dbRun('openai_batches.find', (client) =>
    client.select().from(openai_batches).where(eq(openai_batches.id, localBatchId)).limit(1)
  );
  if (!batch) {
    return yield* Effect.fail(
      NotFoundError.make({ resource: 'openai_batch', message: 'OpenAI batch not found' })
    );
  }
  return batch;
});

/** Jobs of an OpenAI batch without a result yet; those another poll is saving only once stale. */
const claimableJobs = () =>
  or(
    eq(word_image_jobs.status, 'submitted'),
    and(
      eq(word_image_jobs.status, 'processing'),
      lt(word_image_jobs.updated_at, staleImageJobBefore())
    )
  );

/** Take one job to save its picture; a duplicate poll finds nothing to take. */
const claimSubmittedJob = Effect.fn('openai_batches.claim_job')(function* (
  jobId: number,
  localBatchId: string
) {
  const [job] = yield* dbRun('openai_batches.claim_job', (client) =>
    client
      .update(word_image_jobs)
      .set({ status: 'processing' })
      .where(
        and(
          eq(word_image_jobs.id, jobId),
          eq(word_image_jobs.openai_batch_local_id, localBatchId),
          claimableJobs()
        )
      )
      .returning()
  );
  return job ?? null;
});

/** The picture is still at OpenAI: the job goes back, for the next poll to try again. */
const releaseJob = (jobId: number) =>
  dbRun('openai_batches.release_job', (client) =>
    client
      .update(word_image_jobs)
      .set({ status: 'submitted' })
      .where(and(eq(word_image_jobs.id, jobId), eq(word_image_jobs.status, 'processing')))
  ).pipe(Effect.ignore);

type PictureOutcome = Extract<OpenAiImageBatchLineOutcome, { ok: true }>;

const savePicture = Effect.fn('openai_batches.save_picture')(function* (
  jobId: number,
  localBatchId: string,
  outcome: PictureOutcome
) {
  const job = yield* claimSubmittedJob(jobId, localBatchId);
  if (!job) return;
  yield* completeImageJob(
    job,
    Effect.sync(() => Buffer.from(outcome.b64_json, 'base64')),
    IMAGE_ESTIMATED_COST_USD.openai_batch
  ).pipe(
    Effect.asVoid,
    Effect.catch((error) =>
      reportSwallowedEffect(error, 'openai_batches.save_picture', { job_id: jobId }).pipe(
        Effect.andThen(
          error._tag === 'ImageProcessingError'
            ? failImageJobs([jobId], ['processing'], {
                code: 'unreadable_image',
                message: 'The image OpenAI sent could not be read'
              })
            : releaseJob(jobId)
        )
      )
    )
  );
});

const NO_RESULT = new Map<OpenAiBatchStatus, string>([
  ['expired', 'OpenAI did not get to this image within 24 hours'],
  ['cancelled', 'The OpenAI batch was cancelled before this image was made'],
  ['failed', 'OpenAI refused the batch']
]);

/** Why a job of a finished batch has no picture. */
function missingPicture(
  outcome: OpenAiImageBatchLineOutcome | undefined,
  snapshot: Pick<OpenAiBatchSnapshot, 'status' | 'errors'>
) {
  if (outcome && !outcome.ok) {
    return { code: outcome.error_code ?? snapshot.status, message: outcome.error_message };
  }
  const reason = NO_RESULT.get(snapshot.status) ?? 'OpenAI returned no result for this image';
  return {
    code: snapshot.status,
    message: snapshot.errors ? `${reason}: ${snapshot.errors}` : reason
  };
}

/** Every line by the request it answers; a picture counts over a failure for the same request. */
function outcomesByRequest(outcomes: readonly OpenAiImageBatchLineOutcome[]) {
  const byRequest = new Map<string, OpenAiImageBatchLineOutcome>();
  for (const outcome of outcomes) {
    if (outcome.custom_id === null) continue;
    if (outcome.ok || !byRequest.has(outcome.custom_id)) byRequest.set(outcome.custom_id, outcome);
  }
  return byRequest;
}

/** Save the pictures of a batch that is over, and fail the jobs without one. Returns the unsaved. */
const settleBatchJobs = Effect.fn('openai_batches.settle_jobs')(function* (
  localBatchId: string,
  snapshot: OpenAiBatchSnapshot,
  outcomes: readonly OpenAiImageBatchLineOutcome[]
) {
  const byRequest = outcomesByRequest(outcomes);
  const waiting = and(
    eq(word_image_jobs.openai_batch_local_id, localBatchId),
    inArray(word_image_jobs.status, ['submitted', 'processing'])
  );
  const jobs = yield* dbRun('openai_batches.jobs', (client) =>
    client
      .select({ id: word_image_jobs.id, status: word_image_jobs.status })
      .from(word_image_jobs)
      .where(waiting)
      .orderBy(asc(word_image_jobs.id))
  );
  yield* Effect.forEach(
    jobs,
    ({ id }) => {
      const outcome = byRequest.get(customId(id));
      return outcome?.ok
        ? savePicture(id, localBatchId, outcome)
        : failImageJobs([id], ['submitted'], missingPicture(outcome, snapshot));
    },
    { concurrency: SAVE_CONCURRENCY, discard: true }
  );
  const [left] = yield* dbRun('openai_batches.count_unsaved', (client) =>
    client.select({ jobs: count() }).from(word_image_jobs).where(waiting)
  );
  return left?.jobs ?? 0;
});

// ---------------------------------------------------------------- polling

type PollResult = {
  local_batch_id: string;
  /** As stored now; a final status only once every result is saved */
  status: OpenAiBatchStatus;
  /** What OpenAI said just now; null when it was not (or could not be) asked */
  openai_status: OpenAiBatchStatus | null;
  /** Pictures OpenAI made, and refused, so far */
  completed: number;
  failed: number;
};

/** Checks are used up (43 hours, OpenAI promises 24): nothing more is expected. */
const giveUp = Effect.fn('openai_batches.give_up')(function* (localBatchId: string) {
  const message = 'OpenAI did not finish the batch in time';
  const jobs = yield* dbRun('openai_batches.jobs', (client) =>
    client
      .select({ id: word_image_jobs.id })
      .from(word_image_jobs)
      .where(eq(word_image_jobs.openai_batch_local_id, localBatchId))
  );
  yield* failImageJobs(
    jobs.map(({ id }) => id),
    ['submitted', 'processing'],
    { code: 'poll_exhausted', message }
  );
  yield* updateOpenAiBatch(localBatchId, {
    status: 'failed',
    error: message,
    next_poll_at: null,
    finished_at: new Date()
  });
});

/**
 * Schedule the poll after this one. A late duplicate of an earlier poll schedules nothing: there is
 * one chain of polls per batch.
 */
const continuePolling = Effect.fn('openai_batches.continue_polling')(function* (
  batch: Pick<OpenAiBatch, 'id' | 'poll_attempt'>,
  pollAttempt: number
) {
  if (pollAttempt < batch.poll_attempt) return;
  const next = pollAttempt + 1;
  const delaySeconds = nextOpenAiPollDelaySeconds(next);
  if (delaySeconds === null) return yield* giveUp(batch.id);
  // Scheduled first: when it fails QStash delivers this poll again, and the same id sent twice
  // counts once.
  yield* schedulePoll({ localBatchId: batch.id, pollAttempt: next, delaySeconds });
  yield* updateOpenAiBatch(batch.id, { poll_attempt: next, next_poll_at: inSeconds(delaySeconds) });
});

/** What OpenAI says of the batch, with its results once it is over. */
const askOpenAi = Effect.fn('openai_batches.ask')(function* (openaiBatchId: string) {
  const client = yield* OpenAiBatchClient;
  const snapshot = yield* client.retrieveBatch(openaiBatchId);
  const hasResults = snapshot.output_file_id !== null || snapshot.error_file_id !== null;
  // an expired or cancelled batch still has the pictures made (and paid for) before that
  const results =
    isOpenAiBatchTerminal(snapshot.status) && hasResults
      ? yield* client.downloadBatchResults(snapshot)
      : { outputs: [], errors: [] };
  return { snapshot, outcomes: [...results.outputs, ...results.errors] };
});

/**
 * Look at one OpenAI batch: its progress, and once it is over its pictures. Safe to run twice, at
 * once or again. A scheduled poll plans the next one until every result is saved; one an admin asks
 * for (`scheduled: false`) leaves the schedule alone and raises what goes wrong.
 */
export const pollOpenAiBatch = Effect.fn('openai_batches.poll')(function* (
  localBatchId: string,
  pollAttempt: number,
  { scheduled = true }: { scheduled?: boolean } = {}
) {
  const batch = yield* findOpenAiBatch(localBatchId);
  const unchanged: PollResult = {
    local_batch_id: batch.id,
    status: batch.status,
    openai_status: null,
    completed: batch.completed_count,
    failed: batch.failed_count
  };
  if (batch.openai_batch_id === null || isOpenAiBatchTerminal(batch.status)) return unchanged;
  const goOn = scheduled ? continuePolling(batch, pollAttempt) : Effect.void;

  const asked = yield* askOpenAi(batch.openai_batch_id).pipe(
    Effect.catch((error) =>
      scheduled
        ? // OpenAI cannot be reached now: the next poll asks again
          reportSwallowedEffect(error, 'openai_batches.poll', { local_batch_id: batch.id }).pipe(
            Effect.as(null)
          )
        : Effect.fail(error)
    )
  );
  if (!asked) {
    yield* goOn;
    return unchanged;
  }
  const { snapshot, outcomes } = asked;
  const over = isOpenAiBatchTerminal(snapshot.status);
  const progress = {
    status: over ? batch.status : snapshot.status,
    output_file_id: snapshot.output_file_id,
    error_file_id: snapshot.error_file_id,
    completed_count: snapshot.request_counts?.completed ?? batch.completed_count,
    failed_count: snapshot.request_counts?.failed ?? batch.failed_count,
    error: snapshot.errors
  };
  yield* updateOpenAiBatch(batch.id, progress);
  const result: PollResult = {
    local_batch_id: batch.id,
    status: progress.status,
    openai_status: snapshot.status,
    completed: progress.completed_count,
    failed: progress.failed_count
  };
  const unsaved = over ? yield* settleBatchJobs(batch.id, snapshot, outcomes) : null;
  if (unsaved !== 0) {
    // still going, or pictures left to save (storage was away, or another poll is saving them)
    yield* goOn;
    return result;
  }
  yield* updateOpenAiBatch(batch.id, {
    status: snapshot.status,
    next_poll_at: null,
    finished_at: new Date()
  });
  return { ...result, status: snapshot.status };
});

// ---------------------------------------------------------------- healing

/** The batch at OpenAI after all, when the function that sent it died before noting it. */
const findAtOpenAi = Effect.fn('openai_batches.find_lost')(function* (localBatchId: string) {
  const client = yield* OpenAiBatchClient;
  return yield* client.findBatchByLocalId(localBatchId).pipe(
    Effect.catch((error) =>
      reportSwallowedEffect(error, 'openai_batches.find_lost', {
        local_batch_id: localBatchId
      }).pipe(Effect.as(null))
    )
  );
});

/** Go on with a batch OpenAI has as if its submission had been recorded: it is paid for. */
const adoptBatch = Effect.fn('openai_batches.adopt')(function* (
  localBatchId: string,
  found: OpenAiCreatedBatch
) {
  const adopted = yield* updateOpenAiBatch(
    localBatchId,
    { ...acceptedBatch(found), next_poll_at: new Date() },
    notSentYet
  );
  if (adopted === 0) return;
  // one that could not be scheduled is overdue in a while, and scheduled again
  yield* schedulePoll({ localBatchId, pollAttempt: 0, delaySeconds: 1 }).pipe(
    Effect.catch((error) =>
      reportSwallowedEffect(error, 'openai_batches.schedule_poll', { local_batch_id: localBatchId })
    )
  );
});

/**
 * OpenAI batches whose function died between recording and sending them. One OpenAI has is taken
 * over; the jobs of the others are failed, not sent again: OpenAI may still have them.
 */
const settleLostSubmissions = Effect.fn('openai_batches.settle_lost')(function* () {
  const lost = yield* dbRun('openai_batches.lost_submissions', (client) =>
    client
      .select({ id: openai_batches.id })
      .from(openai_batches)
      .where(and(notSentYet, lt(openai_batches.created_at, new Date(Date.now() - STALE_RUN_MS))))
  );
  for (const { id } of lost) {
    const found = yield* findAtOpenAi(id);
    if (found) {
      yield* adoptBatch(id, found);
      continue;
    }
    const jobs = yield* dbRun('openai_batches.jobs', (client) =>
      client
        .select({ id: word_image_jobs.id, prompt_snapshot: word_image_jobs.prompt_snapshot })
        .from(word_image_jobs)
        .where(
          and(
            eq(word_image_jobs.openai_batch_local_id, id),
            eq(word_image_jobs.status, 'submitted')
          )
        )
    );
    yield* failSubmission(
      id,
      jobs,
      {
        code: 'submission_lost',
        message: `Sending to OpenAI was cut off. ${mayHaveBeenMade(id)}`
      },
      notSentYet
    );
  }
});

/** Staged jobs waiting far longer than a flush takes have lost theirs. */
const rearmLostFlush = Effect.fn('openai_batches.rearm_flush')(function* () {
  const lostBefore = new Date(Date.now() - 3 * IMAGE_BATCH_QUIET_FLUSH_SECONDS * 1000);
  const [lost] = yield* dbRun('openai_batches.lost_flush', (client) =>
    client
      .select({ id: word_image_jobs.id })
      .from(word_image_jobs)
      .where(and(stagedJobs(undefined), lt(word_image_jobs.updated_at, lostBefore)))
      .limit(1)
  );
  if (lost) yield* scheduleFlush();
});

/**
 * Pick up what a lost message or a killed function left behind: batches whose poll is overdue are
 * polled again, half-sent ones are taken over or failed, staged jobs nobody flushed are. Run by
 * `healImageQueueInBackground`.
 */
export const rearmStaleOpenAiBatches = Effect.fn('openai_batches.rearm')(function* () {
  yield* settleLostSubmissions();
  const qstash = yield* QStashPublisher;
  if (!qstash.enabled) return { rearmed: 0 };
  // claimed by moving the due time on, so two admins looking at once start one poll
  const overdue = yield* dbRun('openai_batches.rearm', (client) =>
    client
      .update(openai_batches)
      .set({ next_poll_at: new Date() })
      .where(
        and(
          unfinishedOpenAiBatches,
          isNotNull(openai_batches.openai_batch_id),
          lt(openai_batches.next_poll_at, new Date(Date.now() - OVERDUE_POLL_MS))
        )
      )
      .returning({ id: openai_batches.id, poll_attempt: openai_batches.poll_attempt })
  );
  yield* Effect.forEach(
    overdue,
    ({ id, poll_attempt }) =>
      schedulePoll({ localBatchId: id, pollAttempt: poll_attempt, delaySeconds: 1, rearmed: true }),
    { concurrency: 4, discard: true }
  );
  yield* rearmLostFlush();
  return { rearmed: overdue.length };
});

const HEAL_INTERVAL_MS = 60_000;
let lastHealAt = 0;

/**
 * `rearmStaleOpenAiBatches` once the answer is sent: an admin is looking at pictures anyway. At most
 * once a minute per server, however often the pages ask.
 */
export const healImageQueueInBackground = Effect.fn('openai_batches.heal')(function* () {
  const now = Date.now();
  if (now - lastHealAt < HEAL_INTERVAL_MS) return;
  lastHealAt = now;
  yield* enqueueBackground(() =>
    import('~/effect/runtime').then(({ appRuntime }) =>
      appRuntime.runPromise(rearmStaleOpenAiBatches())
    )
  );
});
