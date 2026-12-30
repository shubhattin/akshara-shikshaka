import { Effect } from 'effect';
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
  or,
  sql
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  agent_batches,
  image_assets,
  lesson_categories,
  openai_batches,
  text_lesson_words,
  text_lessons,
  word_image_jobs
} from '~/db/schema';
import {
  BATCH_CANCELLED_CODE,
  image_batch_config_schema,
  UNCERTAIN_SUBMISSION_CODES,
  type ImageBatchConfig,
  type ImageTransport,
  type WordImageJobStatus
} from '~/agents/image_batch';
import { dbRun, dbTransaction } from '~/effect/database';
import { BadRequestError, NotFoundError } from '~/effect/errors';
import { OpenAiBatchClient } from '~/effect/openai_batch';
import { reportSwallowedEffect } from '~/effect/posthog_error';
import { imageBatchKey, QStashPublisher } from '~/effect/qstash';
import { DEFAULT_GESTURE_CATEGORY_LANG_ID } from '~/state/lang_list';
import { userNames } from './batch_shared';
import { dispatchImageJobs } from './image_dispatch';
import { discardImageAssets, wordImageDescription } from './image_job_assets';
import {
  activeImageJobs,
  dispatchableColumns,
  isActiveImageJob,
  isPlaqueWord,
  nfcWord,
  restartedImageJob,
  staleImageJobBefore
} from './image_jobs';
import { healImageQueueInBackground, unfinishedOpenAiBatches } from './image_openai_batches';

/**
 * Image batches: one generated picture per lesson word, without a chat. Starting one is in
 * `./image_batch_create`, the two ways to generate in `./image_openai_batches` and
 * `./image_instant`, the review of single pictures in `./image_job_review`.
 */

const batchMissing = () =>
  NotFoundError.make({ resource: 'agent_batch', message: 'Batch not found' });

const isImageBatch = (batchId: number) =>
  and(eq(agent_batches.id, batchId), eq(agent_batches.kind, 'image'));

const findBatch = Effect.fn('image_batches.find')(function* (batchId: number) {
  const [batch] = yield* dbRun('image_batches.find', (client) =>
    client.select().from(agent_batches).where(isImageBatch(batchId)).limit(1)
  );
  if (!batch) return yield* Effect.fail(batchMissing());
  return batch;
});

const configOf = (config: ImageBatchConfig | null): ImageBatchConfig =>
  image_batch_config_schema.parse(config ?? {});

// ---------------------------------------------------------------- monitoring

const withStatus = (status: WordImageJobStatus) =>
  sql<number>`count(*) filter (where ${eq(word_image_jobs.status, status)})`.mapWith(Number);

const countsSelect = {
  /** `count(id)`: a batch left-joined to no jobs has 0 */
  total: count(word_image_jobs.id),
  staged: withStatus('staged'),
  queued: withStatus('queued'),
  submitted: withStatus('submitted'),
  processing: withStatus('processing'),
  ready_for_review: withStatus('ready_for_review'),
  applied: withStatus('applied'),
  rejected: withStatus('rejected'),
  failed: withStatus('failed'),
  cancelled: withStatus('cancelled'),
  cost: sql<number>`coalesce(sum(${word_image_jobs.cost}), 0)`.mapWith(Number)
};

/** Every word a batch has a job for, to find the batch by. */
const selectWords = Effect.fn('image_batches.words')(function* (batchIds: readonly number[]) {
  if (batchIds.length === 0) return [];
  return yield* dbRun('image_batches.words', (client) =>
    client
      .selectDistinct({ batch_id: word_image_jobs.batch_id, word: word_image_jobs.word_snapshot })
      .from(word_image_jobs)
      .where(inArray(word_image_jobs.batch_id, [...batchIds]))
      .orderBy(asc(word_image_jobs.batch_id), asc(word_image_jobs.word_snapshot))
  );
});

const MAX_PREVIEWS = 12;

/** The first pictures of each batch, to show in the list. */
const selectPreviews = Effect.fn('image_batches.previews')(function* (batchIds: readonly number[]) {
  if (batchIds.length === 0) return [];
  return yield* dbRun('image_batches.previews', (client) => {
    const ranked = client
      .select({
        batch_id: word_image_jobs.batch_id,
        job_id: word_image_jobs.id,
        word: sql<string>`${word_image_jobs.word_snapshot}`.as('word'),
        status: word_image_jobs.status,
        image_s3_key: image_assets.s3_key,
        place:
          sql<number>`row_number() over (partition by ${word_image_jobs.batch_id} order by ${word_image_jobs.id})`
            .mapWith(Number)
            .as('place')
      })
      .from(word_image_jobs)
      .innerJoin(image_assets, eq(image_assets.id, word_image_jobs.image_asset_id))
      .where(inArray(word_image_jobs.batch_id, [...batchIds]))
      .as('ranked');
    return client
      .select()
      .from(ranked)
      .where(lte(ranked.place, MAX_PREVIEWS))
      .orderBy(asc(ranked.batch_id), asc(ranked.place));
  });
});

/** Every image batch, newest first, with its progress, its words and a few of its pictures. */
export const listImageBatches = Effect.fn('image_batches.list')(function* () {
  yield* healImageQueueInBackground();
  const rows = yield* dbRun('image_batches.list', (client) =>
    client
      .select({
        id: agent_batches.id,
        title: agent_batches.title,
        user_id: agent_batches.user_id,
        auto_apply: agent_batches.auto_accept,
        image_config: agent_batches.image_config,
        cancelled_at: agent_batches.cancelled_at,
        created_at: agent_batches.created_at,
        ...countsSelect
      })
      .from(agent_batches)
      .leftJoin(word_image_jobs, eq(word_image_jobs.batch_id, agent_batches.id))
      .where(eq(agent_batches.kind, 'image'))
      .groupBy(agent_batches.id)
      .orderBy(desc(agent_batches.created_at))
      .limit(100)
  );
  const batchIds = rows.map(({ id }) => id);
  const [previews, words] = yield* Effect.all([selectPreviews(batchIds), selectWords(batchIds)], {
    concurrency: 'unbounded'
  });
  const wordsOf = new Map<number | null, string[]>();
  for (const { batch_id, word } of words) {
    const known = wordsOf.get(batch_id);
    if (known) known.push(word);
    else wordsOf.set(batch_id, [word]);
  }
  const names = yield* userNames([...new Set(rows.map(({ user_id }) => user_id))]);
  return rows.map((row) => ({
    ...row,
    image_config: configOf(row.image_config),
    user_name: names.get(row.user_id) ?? null,
    /** Every word of the batch once (`previews` has the first few only) */
    words: wordsOf.get(row.id) ?? [],
    previews: previews.flatMap(({ batch_id, place: _place, ...preview }) =>
      batch_id === row.id ? [preview] : []
    )
  }));
});

const word_image = alias(image_assets, 'word_image');
const replaced_image = alias(image_assets, 'replaced_image');

const selectJobs = (batchId: number) =>
  dbRun('image_batches.jobs', (client) =>
    client
      .select({
        id: word_image_jobs.id,
        word_id: word_image_jobs.word_id,
        lesson_id: word_image_jobs.text_lesson_id,
        lesson_text: text_lessons.text,
        lesson_text_key: text_lessons.text_key,
        lang_id: word_image_jobs.lang_id,
        word_script_id: word_image_jobs.word_script_id,
        word_snapshot: word_image_jobs.word_snapshot,
        text_en_snapshot: word_image_jobs.text_en_snapshot,
        prompt_snapshot: word_image_jobs.prompt_snapshot,
        status: word_image_jobs.status,
        transport: word_image_jobs.transport,
        auto_apply: word_image_jobs.auto_apply,
        openai_batch_local_id: word_image_jobs.openai_batch_local_id,
        image_asset_id: word_image_jobs.image_asset_id,
        image_s3_key: image_assets.s3_key,
        /** The picture the word had before this one was applied */
        replaced_image_id: word_image_jobs.replaced_image_id,
        replaced_image_s3_key: replaced_image.s3_key,
        /** The picture on the word now */
        current_image_id: text_lesson_words.image_id,
        current_image_s3_key: word_image.s3_key,
        attempts: word_image_jobs.attempts,
        cost: word_image_jobs.cost,
        error_code: word_image_jobs.error_code,
        error: word_image_jobs.error,
        started_at: word_image_jobs.started_at,
        finished_at: word_image_jobs.finished_at,
        reviewed_at: word_image_jobs.reviewed_at,
        created_at: word_image_jobs.created_at,
        updated_at: word_image_jobs.updated_at
      })
      .from(word_image_jobs)
      .leftJoin(text_lessons, eq(text_lessons.id, word_image_jobs.text_lesson_id))
      .leftJoin(text_lesson_words, eq(text_lesson_words.id, word_image_jobs.word_id))
      .leftJoin(image_assets, eq(image_assets.id, word_image_jobs.image_asset_id))
      .leftJoin(replaced_image, eq(replaced_image.id, word_image_jobs.replaced_image_id))
      .leftJoin(word_image, eq(word_image.id, text_lesson_words.image_id))
      .where(eq(word_image_jobs.batch_id, batchId))
      .orderBy(asc(word_image_jobs.id))
  );

const openAiBatchColumns = {
  id: openai_batches.id,
  openai_batch_id: openai_batches.openai_batch_id,
  status: openai_batches.status,
  request_count: openai_batches.request_count,
  completed_count: openai_batches.completed_count,
  failed_count: openai_batches.failed_count,
  poll_attempt: openai_batches.poll_attempt,
  next_poll_at: openai_batches.next_poll_at,
  created_at: openai_batches.created_at
};

/** A batch with every job, and the OpenAI batches its jobs went out with. */
export const getImageBatch = Effect.fn('image_batches.get')(function* (batchId: number) {
  const batch = yield* findBatch(batchId);
  yield* healImageQueueInBackground();
  const [countRows, jobs, openaiBatches] = yield* Effect.all(
    [
      dbRun('image_batches.counts', (client) =>
        client
          .select(countsSelect)
          .from(word_image_jobs)
          .where(eq(word_image_jobs.batch_id, batchId))
      ),
      selectJobs(batchId),
      dbRun('image_batches.openai_batches', (client) =>
        client
          .select({
            ...openAiBatchColumns,
            error: openai_batches.error,
            finished_at: openai_batches.finished_at
          })
          .from(openai_batches)
          .where(
            inArray(
              openai_batches.id,
              client
                .select({ id: word_image_jobs.openai_batch_local_id })
                .from(word_image_jobs)
                .where(
                  and(
                    eq(word_image_jobs.batch_id, batchId),
                    isNotNull(word_image_jobs.openai_batch_local_id)
                  )
                )
            )
          )
          .orderBy(desc(openai_batches.created_at))
      )
    ],
    { concurrency: 'unbounded' }
  );
  const names = yield* userNames([batch.user_id]);
  const stale = staleImageJobBefore();
  return {
    batch: {
      id: batch.id,
      title: batch.title,
      user_id: batch.user_id,
      user_name: names.get(batch.user_id) ?? null,
      model: batch.model,
      auto_apply: batch.auto_accept,
      image_config: configOf(batch.image_config),
      cancelled_at: batch.cancelled_at,
      created_at: batch.created_at
    },
    counts: countRows[0]!,
    openai_batches: openaiBatches,
    jobs: jobs.map(({ updated_at, ...job }) => ({
      ...job,
      /** Its function was killed: it can be retried */
      stuck: job.status === 'processing' && updated_at < stale
    }))
  };
});

/** Pictures waiting to be sent to OpenAI, and the batches there that are not over. */
export const getStagedImageQueue = Effect.fn('image_batches.staged_queue')(function* () {
  yield* healImageQueueInBackground();
  const [staged, active] = yield* Effect.all(
    [
      dbRun('image_batches.staged_count', (client) =>
        client
          .select({ jobs: count() })
          .from(word_image_jobs)
          .where(eq(word_image_jobs.status, 'staged'))
      ),
      dbRun('image_batches.active_openai', (client) =>
        client
          .select(openAiBatchColumns)
          .from(openai_batches)
          .where(unfinishedOpenAiBatches)
          .orderBy(asc(openai_batches.created_at))
      )
    ],
    { concurrency: 'unbounded' }
  );
  return { staged_count: staged[0]?.jobs ?? 0, active_openai_batches: active };
});

// ---------------------------------------------------------------- control

export const renameImageBatch = Effect.fn('image_batches.rename')(function* (input: {
  batchId: number;
  title: string;
}) {
  const [updated] = yield* dbRun('image_batches.rename', (client) =>
    client
      .update(agent_batches)
      .set({ title: input.title })
      .where(isImageBatch(input.batchId))
      .returning({ id: agent_batches.id, title: agent_batches.title })
  );
  if (!updated) return yield* Effect.fail(batchMissing());
  return updated;
});

/** Unfinished OpenAI batches that make pictures of this image batch only. */
const ownOpenAiBatches = (batchId: number) =>
  dbRun('image_batches.own_openai', (client) =>
    client
      .select({ id: openai_batches.id, openai_batch_id: openai_batches.openai_batch_id })
      .from(openai_batches)
      .innerJoin(word_image_jobs, eq(word_image_jobs.openai_batch_local_id, openai_batches.id))
      .where(
        and(
          unfinishedOpenAiBatches,
          ne(openai_batches.status, 'cancelling'),
          isNotNull(openai_batches.openai_batch_id)
        )
      )
      .groupBy(openai_batches.id)
      .having(sql`bool_and(${word_image_jobs.batch_id} is not distinct from ${batchId})`)
  );

/** Ask OpenAI to stop; what it has made by then still arrives with the next poll. */
const cancelAtOpenAi = Effect.fn('image_batches.cancel_at_openai')(function* (batchId: number) {
  const client = yield* OpenAiBatchClient;
  const batches = yield* ownOpenAiBatches(batchId);
  const asked = yield* Effect.forEach(
    batches,
    ({ id, openai_batch_id }) =>
      openai_batch_id === null
        ? Effect.succeed(false)
        : client.cancelBatch(openai_batch_id).pipe(
            Effect.andThen(
              dbRun('image_batches.openai_cancelling', (db) =>
                db
                  .update(openai_batches)
                  .set({ status: 'cancelling' })
                  .where(and(eq(openai_batches.id, id), unfinishedOpenAiBatches))
              )
            ),
            Effect.as(true),
            Effect.catch((error) =>
              reportSwallowedEffect(error, 'image_batches.cancel_at_openai', {
                local_batch_id: id
              }).pipe(Effect.as(false))
            )
          ),
    { concurrency: 4 }
  );
  return asked.filter(Boolean).length;
});

/**
 * Stop a batch: what was not sent yet is not, and OpenAI is asked to stop what was. Pictures that
 * still arrive are paid for: they wait for a review, even in a batch that applies by itself.
 */
export const cancelImageBatch = Effect.fn('image_batches.cancel')(function* (batchId: number) {
  const batch = yield* findBatch(batchId);
  yield* dbTransaction('image_batches.cancel', async (tx) => {
    if (!batch.cancelled_at) {
      await tx
        .update(agent_batches)
        .set({ cancelled_at: new Date() })
        .where(eq(agent_batches.id, batchId));
    }
    // Locked, so none moves on between the two updates below. Always swept (even on a repeat
    // cancel): a retry may have started some of them again.
    await tx
      .select({ id: word_image_jobs.id })
      .from(word_image_jobs)
      .where(and(eq(word_image_jobs.batch_id, batchId), activeImageJobs))
      .orderBy(asc(word_image_jobs.id))
      .for('update');
    await tx
      .update(word_image_jobs)
      .set({ status: 'cancelled', error: 'The batch was cancelled', finished_at: new Date() })
      .where(
        and(
          eq(word_image_jobs.batch_id, batchId),
          inArray(word_image_jobs.status, ['staged', 'queued'])
        )
      );
    // told on the jobs, not read from the batch: one started again later is not held back
    await tx
      .update(word_image_jobs)
      .set({ auto_apply: false, error_code: BATCH_CANCELLED_CODE })
      .where(
        and(
          eq(word_image_jobs.batch_id, batchId),
          inArray(word_image_jobs.status, ['submitted', 'processing'])
        )
      );
  });
  const qstash = yield* QStashPublisher;
  // undelivered messages would only find cancelled jobs; dropping them saves the quota
  if (qstash.enabled) yield* Effect.ignore(qstash.cancelImageBatch(imageBatchKey(batchId)));
  const openai_batches_cancelled = yield* cancelAtOpenAi(batchId).pipe(
    Effect.catch((error) =>
      reportSwallowedEffect(error, 'image_batches.cancel_at_openai', { batch_id: batchId }).pipe(
        Effect.as(0)
      )
    )
  );
  return { cancelled: true as const, openai_batches_cancelled };
});

/** Delete a settled batch with its jobs and the pictures nobody took (applied ones stay). */
export const deleteImageBatch = Effect.fn('image_batches.delete')(function* (batchId: number) {
  yield* findBatch(batchId);
  const outcome = yield* dbTransaction('image_batches.delete', async (tx) => {
    // locked, so no retry queues a job in between
    const jobs = await tx
      .select({
        status: word_image_jobs.status,
        image_asset_id: word_image_jobs.image_asset_id,
        cost: word_image_jobs.cost
      })
      .from(word_image_jobs)
      .where(eq(word_image_jobs.batch_id, batchId))
      .for('update');
    if (jobs.some(({ status }) => isActiveImageJob(status))) return { ok: false as const };
    await tx.delete(agent_batches).where(isImageBatch(batchId));
    return {
      ok: true as const,
      // generated for this batch and never applied; a picture reused from a lesson is not ours
      discardAssetIds: jobs.flatMap(({ status, image_asset_id, cost }) =>
        status === 'ready_for_review' && image_asset_id !== null && cost > 0 ? [image_asset_id] : []
      )
    };
  });
  if (!outcome.ok) {
    return yield* Effect.fail(
      BadRequestError.make({
        message: 'Images of this batch are still being made. Cancel it, or wait for them.'
      })
    );
  }
  yield* discardImageAssets(outcome.discardAssetIds);
  return { deleted: true as const };
});

/** A queued job untouched for this long has lost its message (a full batch takes about an hour). */
const LOST_MESSAGE_MS = 2 * 60 * 60 * 1000;

/** Jobs of a batch that can be sent again: failed, cancelled, or left behind by a dead function. */
const retryableJobs = (
  batchId: number,
  jobIds: readonly number[] | undefined,
  allowUncertainSubmissions: boolean
) =>
  and(
    eq(word_image_jobs.batch_id, batchId),
    jobIds ? inArray(word_image_jobs.id, [...jobIds]) : undefined,
    // OpenAI may be making (and billing) these already
    allowUncertainSubmissions
      ? undefined
      : or(
          isNull(word_image_jobs.error_code),
          notInArray(word_image_jobs.error_code, [...UNCERTAIN_SUBMISSION_CODES])
        ),
    // the word was deleted: nothing to draw for
    isNotNull(word_image_jobs.word_id),
    or(
      inArray(word_image_jobs.status, ['failed', 'cancelled']),
      and(
        eq(word_image_jobs.status, 'processing'),
        eq(word_image_jobs.transport, 'instant'),
        lt(word_image_jobs.updated_at, staleImageJobBefore())
      ),
      and(
        eq(word_image_jobs.status, 'queued'),
        lt(word_image_jobs.updated_at, new Date(Date.now() - LOST_MESSAGE_MS))
      )
    )
  );

/**
 * Generate failed, cancelled or stuck pictures again. A word that another job is making a picture
 * for meanwhile is left out, and so are those OpenAI may have been sent already, unless allowed. A
 * cancelled batch stays so: only the jobs started again go on.
 */
export const retryImageBatchJobs = Effect.fn('image_batches.retry')(function* (input: {
  batchId: number;
  /** Every retryable job of the batch when omitted */
  jobIds?: readonly number[];
  /** Left out: each through the transport it had */
  transport?: ImageTransport;
  /** Also those of `UNCERTAIN_SUBMISSION_CODES`, which may be paid for twice then */
  allowUncertainSubmissions?: boolean;
}) {
  const batch = yield* findBatch(input.batchId);
  const { jobs, skipped } = yield* dbTransaction('image_batches.retry', async (tx) => {
    const found = await tx
      .select({ ...dispatchableColumns, word_id: word_image_jobs.word_id })
      .from(word_image_jobs)
      .where(retryableJobs(batch.id, input.jobIds, input.allowUncertainSubmissions ?? false))
      .orderBy(asc(word_image_jobs.id))
      .for('update');
    if (found.length === 0) return { jobs: [], skipped: 0 };
    const active = await tx
      .select({ id: word_image_jobs.id, word_id: word_image_jobs.word_id })
      .from(word_image_jobs)
      .where(
        and(
          inArray(
            word_image_jobs.word_id,
            found.flatMap(({ word_id }) => word_id ?? [])
          ),
          activeImageJobs
        )
      );
    const own = new Set(found.map(({ id }) => id));
    const busy = new Set(active.flatMap(({ id, word_id }) => (own.has(id) ? [] : [word_id])));
    const again = found.filter(({ word_id }) => !busy.has(word_id));
    const restarted = [];
    for (const transport of ['openai_batch', 'instant'] as const) {
      const ids = again.flatMap((job) =>
        (input.transport ?? job.transport) === transport ? [job.id] : []
      );
      if (ids.length === 0) continue;
      restarted.push(
        ...(await tx
          .update(word_image_jobs)
          .set(restartedImageJob(transport))
          .where(inArray(word_image_jobs.id, ids))
          .returning(dispatchableColumns))
      );
    }
    return { jobs: restarted, skipped: found.length - again.length };
  });
  const { submitted_batches } = yield* dispatchImageJobs(jobs);
  return { requeued: jobs.length, skipped_active: skipped, flushed_batches: submitted_batches };
});

// ---------------------------------------------------------------- picker

/** "meaning (word)" with a word in an Indic script, as pictures of words are described now. */
const WORD_DESCRIPTION = /\(([^()\p{Script=Latin}]+)\)$/u;

/**
 * The word's picture was made for another word or meaning than it has now. Older pictures are
 * described freely, which says nothing about it: they do not count as stale.
 */
export const isStaleImage = (word: {
  word: string;
  text_en: string;
  image_description: string | null;
}): boolean => {
  const { image_description: description } = word;
  if (description === null || !WORD_DESCRIPTION.test(description)) return false;
  const expected = wordImageDescription({ word: nfcWord(word.word), textEn: word.text_en });
  return description.normalize('NFC').toLowerCase() !== expected.normalize('NFC').toLowerCase();
};

/** Every word of a language with its picture, for the dialog that starts an image batch. */
export const listImageBatchPickerWords = Effect.fn('image_batches.picker')(function* (
  input: { langId?: number } = {}
) {
  const langId = input.langId ?? DEFAULT_GESTURE_CATEGORY_LANG_ID;
  const [languages, words, jobs] = yield* Effect.all(
    [
      dbRun('image_batches.picker_languages', (client) =>
        client
          .select({
            lang_id: text_lessons.lang_id,
            word_count: count(),
            missing_image_count:
              sql<number>`count(*) filter (where ${text_lesson_words.image_id} is null)`.mapWith(
                Number
              )
          })
          .from(text_lesson_words)
          .innerJoin(text_lessons, eq(text_lessons.id, text_lesson_words.text_lesson_id))
          .groupBy(text_lessons.lang_id)
          .orderBy(asc(text_lessons.lang_id))
      ),
      dbRun('image_batches.picker_words', (client) =>
        client
          .select({
            word_id: text_lesson_words.id,
            lesson_id: text_lessons.id,
            lesson_text: text_lessons.text,
            lesson_text_key: text_lessons.text_key,
            lang_id: text_lessons.lang_id,
            base_word_script_id: text_lessons.base_word_script_id,
            category_id: text_lessons.category_id,
            category_name: lesson_categories.name,
            word: text_lesson_words.word,
            text_en: text_lesson_words.text_en,
            image_id: text_lesson_words.image_id,
            image_s3_key: image_assets.s3_key,
            image_description: image_assets.description
          })
          .from(text_lesson_words)
          .innerJoin(text_lessons, eq(text_lessons.id, text_lesson_words.text_lesson_id))
          .leftJoin(lesson_categories, eq(lesson_categories.id, text_lessons.category_id))
          .leftJoin(image_assets, eq(image_assets.id, text_lesson_words.image_id))
          .where(eq(text_lessons.lang_id, langId))
          // as the site lists them: by category, then the lesson's place in it, then the word's
          .orderBy(
            sql`${lesson_categories.order} ASC NULLS LAST`,
            sql`${text_lessons.order} ASC NULLS LAST`,
            asc(text_lessons.id),
            asc(text_lesson_words.order),
            asc(text_lesson_words.id)
          )
      ),
      dbRun('image_batches.picker_jobs', (client) =>
        client
          .select({
            word_id: word_image_jobs.word_id,
            id: word_image_jobs.id,
            batch_id: word_image_jobs.batch_id,
            batch_title: agent_batches.title,
            status: word_image_jobs.status,
            transport: word_image_jobs.transport
          })
          .from(word_image_jobs)
          .innerJoin(text_lesson_words, eq(text_lesson_words.id, word_image_jobs.word_id))
          .innerJoin(text_lessons, eq(text_lessons.id, text_lesson_words.text_lesson_id))
          .leftJoin(agent_batches, eq(agent_batches.id, word_image_jobs.batch_id))
          .where(
            and(
              eq(text_lessons.lang_id, langId),
              or(activeImageJobs, eq(word_image_jobs.status, 'ready_for_review'))
            )
          )
          .orderBy(asc(word_image_jobs.id))
      )
    ],
    { concurrency: 'unbounded' }
  );
  // one on its way before one waiting for review, else the newest
  const open = new Map<number | null, Omit<(typeof jobs)[number], 'word_id'>>();
  for (const { word_id, ...job } of jobs) {
    const known = open.get(word_id);
    if (!known || !isActiveImageJob(known.status) || isActiveImageJob(job.status)) {
      open.set(word_id, job);
    }
  }
  return {
    languages,
    words: words.map((word) => ({
      ...word,
      stale_image: isStaleImage(word),
      is_plaque: isPlaqueWord(word.word),
      /** A picture of the word being made, or waiting for review */
      active_job: open.get(word.word_id) ?? null
    }))
  };
});
