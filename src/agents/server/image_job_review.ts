import { Effect } from 'effect';
import { and, desc, eq, gt, or } from 'drizzle-orm';
import {
  image_assets,
  text_lesson_words,
  text_lessons,
  word_batch_items,
  word_image_jobs
} from '~/db/schema';
import { DEFAULT_IMAGE_TRANSPORT, type ImageTransport } from '~/agents/image_batch';
import { dbRun, dbTransaction, type DbTransaction } from '~/effect/database';
import { BadRequestError, ConflictError, NotFoundError } from '~/effect/errors';
import { lockLesson, refreshLessonCache } from './apply_lesson_words';
import { dispatchImageJobs } from './image_dispatch';
import { discardImageAssets } from './image_job_assets';
import {
  activeImageJobs,
  dispatchableColumns,
  imageJobMissing,
  isActiveImageJob,
  newImageJob,
  restartedImageJob,
  setWordImage,
  staleImageJobBefore,
  type ImageJob
} from './image_jobs';
import { healImageQueueInBackground } from './image_openai_batches';

/** What an admin does with one image job, and with the picture of one lesson word. */

/** The job, locked after its word's lesson (as everywhere: the lesson first). */
async function lockJob(tx: DbTransaction, jobId: number) {
  const [target] = await tx
    .select({ lesson_id: text_lesson_words.text_lesson_id })
    .from(word_image_jobs)
    .innerJoin(text_lesson_words, eq(text_lesson_words.id, word_image_jobs.word_id))
    .where(eq(word_image_jobs.id, jobId));
  const lesson = target ? await lockLesson(tx, target.lesson_id) : undefined;
  const [job] = await tx
    .select()
    .from(word_image_jobs)
    .where(eq(word_image_jobs.id, jobId))
    .for('update');
  if (!job) return null;
  const [word] =
    lesson && job.word_id !== null
      ? await tx
          .select({ id: text_lesson_words.id, image_id: text_lesson_words.image_id })
          .from(text_lesson_words)
          .where(
            and(
              eq(text_lesson_words.id, job.word_id),
              eq(text_lesson_words.text_lesson_id, lesson.id)
            )
          )
      : [];
  return { job, target: lesson && word ? { lessonId: lesson.id, word } : null };
}

/** A generated picture may go with its job; one reused from another lesson is not ours to delete. */
const ownAsset = (job: Pick<ImageJob, 'image_asset_id' | 'cost'>): number[] =>
  job.image_asset_id !== null && job.cost > 0 ? [job.image_asset_id] : [];

const refused = (message: string) => ({
  ok: false as const,
  error: BadRequestError.make({ message })
});
const missing = () => ({ ok: false as const, error: imageJobMissing() });

/** Save a finished picture to its word. */
export const approveImageJob = Effect.fn('image_jobs.approve')(function* (input: {
  jobId: number;
  userId: string;
}) {
  const outcome = yield* dbTransaction('image_jobs.approve', async (tx) => {
    const locked = await lockJob(tx, input.jobId);
    if (!locked) return missing();
    const { job, target } = locked;
    if (job.status !== 'ready_for_review' || job.image_asset_id === null) {
      return refused('No image waits for a review here');
    }
    if (!target) {
      return refused(
        job.word_batch_item_id === null
          ? 'The word of this image was deleted'
          : 'Accept the proposed word to save its image with it'
      );
    }
    const { lessonId, word } = target;
    const saved = await setWordImage(tx, {
      lessonId,
      wordId: word.id,
      imageId: job.image_asset_id
    });
    if (!saved) return refused('The word of this image was deleted');
    await tx
      .update(word_image_jobs)
      .set({
        status: 'applied',
        replaced_image_id: word.image_id === job.image_asset_id ? null : word.image_id,
        error_code: null,
        error: null,
        reviewed_by: input.userId,
        reviewed_at: new Date()
      })
      .where(eq(word_image_jobs.id, job.id));
    return {
      ok: true as const,
      result: {
        applied: true as const,
        word_id: word.id,
        lesson_id: lessonId,
        revision: saved.revision,
        image_asset_id: job.image_asset_id
      }
    };
  });
  if (!outcome.ok) return yield* Effect.fail(outcome.error);
  yield* refreshLessonCache(outcome.result.lesson_id);
  return outcome.result;
});

/**
 * Turn a picture down and delete it, if nothing else uses it. One already on its word is only taken
 * back when asked to: the word gets the picture it had before, unless it was changed since.
 */
export const rejectImageJob = Effect.fn('image_jobs.reject')(function* (input: {
  jobId: number;
  userId: string;
  revertIfApplied?: boolean;
}) {
  const outcome = yield* dbTransaction('image_jobs.reject', async (tx) => {
    const locked = await lockJob(tx, input.jobId);
    if (!locked) return missing();
    const { job, target } = locked;
    if (job.status !== 'ready_for_review' && job.status !== 'applied') {
      return refused('No image to reject here');
    }
    if (job.status === 'applied' && !input.revertIfApplied) {
      return refused('This image is on its word already. Revert it to take it back.');
    }
    const onWord = job.status === 'applied' && target?.word.image_id === job.image_asset_id;
    const reverted =
      onWord && target && job.image_asset_id !== null
        ? await setWordImage(tx, {
            lessonId: target.lessonId,
            wordId: target.word.id,
            imageId: job.replaced_image_id
          })
        : null;
    await tx
      .update(word_image_jobs)
      .set({
        status: 'rejected',
        image_asset_id: null,
        reviewed_by: input.userId,
        reviewed_at: new Date()
      })
      .where(eq(word_image_jobs.id, job.id));
    return {
      ok: true as const,
      discardAssetIds: ownAsset(job),
      revertedLessonId: reverted && target ? target.lessonId : null
    };
  });
  if (!outcome.ok) return yield* Effect.fail(outcome.error);
  if (outcome.revertedLessonId !== null) yield* refreshLessonCache(outcome.revertedLessonId);
  yield* discardImageAssets(outcome.discardAssetIds);
  return { rejected: true as const, reverted: outcome.revertedLessonId !== null };
});

/** Another active job for the same word: a second one would break the unique index. */
async function hasOtherActiveJob(tx: DbTransaction, job: ImageJob) {
  const sameWord =
    job.word_id === null
      ? and(
          eq(word_image_jobs.word_batch_item_id, job.word_batch_item_id ?? 0),
          eq(word_image_jobs.word_snapshot, job.word_snapshot)
        )
      : eq(word_image_jobs.word_id, job.word_id);
  const [other] = await tx
    .select({ id: word_image_jobs.id })
    .from(word_image_jobs)
    .where(and(sameWord, activeImageJobs))
    .limit(1);
  return other !== undefined;
}

/** Why the job's picture cannot be made again, if it cannot. */
async function regenerateRefusal(tx: DbTransaction, job: ImageJob) {
  const dead = job.status === 'processing' && job.updated_at < staleImageJobBefore();
  if (isActiveImageJob(job.status) && !dead) {
    return ConflictError.make({ message: 'This image is still being generated' });
  }
  if (job.word_id === null) {
    if (job.word_batch_item_id === null) {
      return BadRequestError.make({ message: 'The word of this image was deleted' });
    }
    const [item] = await tx
      .select({ status: word_batch_items.status })
      .from(word_batch_items)
      .where(eq(word_batch_items.id, job.word_batch_item_id));
    if (item?.status !== 'proposed') {
      return BadRequestError.make({
        message: 'These words are not waiting for a review any more'
      });
    }
  }
  if (!dead && (await hasOtherActiveJob(tx, job))) {
    return ConflictError.make({ message: 'Another image is being generated for this word' });
  }
  return null;
}

/**
 * Make a job's picture again, from another prompt or through another transport if given. A picture
 * waiting for review is given up; one on its word stays there until the new one replaces it.
 */
export const regenerateImageJob = Effect.fn('image_jobs.regenerate')(function* (input: {
  jobId: number;
  prompt?: string;
  transport?: ImageTransport;
}) {
  const outcome = yield* dbTransaction('image_jobs.regenerate', async (tx) => {
    const locked = await lockJob(tx, input.jobId);
    if (!locked) return missing();
    const { job } = locked;
    const error = await regenerateRefusal(tx, job);
    if (error) return { ok: false as const, error };
    const [restarted] = await tx
      .update(word_image_jobs)
      .set({
        ...restartedImageJob(input.transport ?? job.transport),
        prompt_snapshot: input.prompt?.trim() || job.prompt_snapshot,
        image_asset_id: null
      })
      .where(eq(word_image_jobs.id, job.id))
      .returning({ ...dispatchableColumns, status: word_image_jobs.status });
    return { ok: true as const, job: restarted!, discardAssetIds: ownAsset(job) };
  });
  if (!outcome.ok) return yield* Effect.fail(outcome.error);
  yield* discardImageAssets(outcome.discardAssetIds);
  yield* dispatchImageJobs([outcome.job]);
  const { id, status, transport } = outcome.job;
  return { job_id: id, status, transport };
});

// ---------------------------------------------------------------- one word

/** Queue a picture for one saved word, unless one is on its way already. */
export const queueSingleWordImage = Effect.fn('image_jobs.queue_single')(function* (input: {
  wordId: number;
  prompt?: string;
  transport?: ImageTransport;
  /** Save it to the word without a review (default) */
  autoApply?: boolean;
}) {
  const [word] = yield* dbRun('image_jobs.single_word', (client) =>
    client
      .select({
        id: text_lesson_words.id,
        word: text_lesson_words.word,
        text_en: text_lesson_words.text_en,
        image_id: text_lesson_words.image_id,
        lesson_id: text_lessons.id,
        lang_id: text_lessons.lang_id,
        script_id: text_lessons.base_word_script_id
      })
      .from(text_lesson_words)
      .innerJoin(text_lessons, eq(text_lessons.id, text_lesson_words.text_lesson_id))
      .where(eq(text_lesson_words.id, input.wordId))
      .limit(1)
  );
  if (!word) {
    return yield* Effect.fail(
      NotFoundError.make({ resource: 'text_lesson_word', message: 'Word not found' })
    );
  }
  if (word.text_en.trim() === '' && !input.prompt?.trim()) {
    return yield* Effect.fail(
      BadRequestError.make({ message: 'The word needs an English meaning to draw' })
    );
  }
  const columns = { ...dispatchableColumns, status: word_image_jobs.status };
  const queued = yield* dbTransaction('image_jobs.queue_single', async (tx) => {
    const [job] = await tx
      .insert(word_image_jobs)
      .values(
        newImageJob({
          word: word.word,
          textEn: word.text_en,
          langId: word.lang_id,
          scriptId: word.script_id,
          transport: input.transport ?? DEFAULT_IMAGE_TRANSPORT,
          lessonId: word.lesson_id,
          prompt: input.prompt,
          origin: {
            word_id: word.id,
            auto_apply: input.autoApply ?? true,
            initial_image_id: word.image_id
          }
        })
      )
      .onConflictDoNothing()
      .returning(columns);
    if (job) return { job, already_active: false };
    const [active] = await tx
      .select(columns)
      .from(word_image_jobs)
      .where(and(eq(word_image_jobs.word_id, word.id), activeImageJobs));
    return active ? { job: active, already_active: true } : null;
  });
  if (!queued) {
    return yield* Effect.fail(
      ConflictError.make({ message: 'The image of this word changed just now. Try again.' })
    );
  }
  if (!queued.already_active) yield* dispatchImageJobs([queued.job]);
  const { id, status, transport } = queued.job;
  return { job_id: id, status, transport, already_active: queued.already_active };
});

const RECENT_JOB_MS = 7 * 24 * 60 * 60 * 1000;

/** Image jobs of a lesson's words, newest first: those going on, and those of the last week. */
export const listLessonImageJobs = Effect.fn('image_jobs.for_lesson')(function* (lessonId: number) {
  const jobs = yield* dbRun('image_jobs.for_lesson', (client) =>
    client
      .select({
        id: word_image_jobs.id,
        word_id: text_lesson_words.id,
        batch_id: word_image_jobs.batch_id,
        word_batch_item_id: word_image_jobs.word_batch_item_id,
        word_snapshot: word_image_jobs.word_snapshot,
        text_en_snapshot: word_image_jobs.text_en_snapshot,
        prompt_snapshot: word_image_jobs.prompt_snapshot,
        status: word_image_jobs.status,
        transport: word_image_jobs.transport,
        auto_apply: word_image_jobs.auto_apply,
        image_asset_id: word_image_jobs.image_asset_id,
        image_s3_key: image_assets.s3_key,
        error: word_image_jobs.error,
        cost: word_image_jobs.cost,
        created_at: word_image_jobs.created_at,
        finished_at: word_image_jobs.finished_at
      })
      .from(word_image_jobs)
      .innerJoin(text_lesson_words, eq(text_lesson_words.id, word_image_jobs.word_id))
      .leftJoin(image_assets, eq(image_assets.id, word_image_jobs.image_asset_id))
      .where(
        and(
          eq(text_lesson_words.text_lesson_id, lessonId),
          or(
            activeImageJobs,
            eq(word_image_jobs.status, 'ready_for_review'),
            gt(word_image_jobs.updated_at, new Date(Date.now() - RECENT_JOB_MS))
          )
        )
      )
      .orderBy(desc(word_image_jobs.id))
      .limit(200)
  );
  if (jobs.some(({ status }) => isActiveImageJob(status))) yield* healImageQueueInBackground();
  return jobs;
});
