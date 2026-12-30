import { Effect } from 'effect';
import { and, eq, sql } from 'drizzle-orm';
import { text_lesson_words, word_image_jobs } from '~/db/schema';
import { BATCH_CANCELLED_CODE } from '~/agents/image_batch';
import { dbRun, dbTransaction, type DbTransaction } from '~/effect/database';
import { lockLesson, refreshLessonCache } from './apply_lesson_words';
import {
  deleteImageAssetIfUnreferenced,
  discardImageAssets,
  saveGeneratedImageBuffer
} from './image_job_assets';
import { nfcWord, setWordImage, type ImageJob } from './image_jobs';

/**
 * From a generated picture to its word, the same for both transports. The caller has claimed the
 * job (`processing`). Each step is recorded, so a job claimed again after its function died goes on
 * where it stopped and never pays for, saves or applies its picture twice.
 */

/** Note the saved picture and its cost on the job. False when it is not the job's: throw it away. */
const recordPicture = Effect.fn('image_jobs.record_picture')(function* (
  jobId: number,
  assetId: number,
  cost: number
) {
  const [job] = yield* dbRun('image_jobs.record_picture', (client) =>
    client
      .update(word_image_jobs)
      .set({
        // spent whatever becomes of the picture; earlier ones of the job count too
        cost: sql`${word_image_jobs.cost} + ${cost}`,
        // a job cancelled meanwhile takes no picture, and one that has a picture keeps it
        image_asset_id: sql`case when ${word_image_jobs.status} = 'processing'
          then coalesce(${word_image_jobs.image_asset_id}, ${assetId})
          else ${word_image_jobs.image_asset_id} end`
      })
      .where(eq(word_image_jobs.id, jobId))
      .returning({ image_asset_id: word_image_jobs.image_asset_id })
  );
  return job?.image_asset_id === assetId;
});

type SettledJob =
  | { kind: 'applied'; lessonId: number; revision: number }
  | { kind: 'ready_for_review' }
  /** Not the caller's any more (cancelled, or settled by another run); its picture, if to delete */
  | { kind: 'dropped'; assetId: number | null }
  /** The job was given a word just now (its proposal was accepted): look again */
  | { kind: 'moved' };

/** The word a job is for, read without a lock to know which lesson to lock. */
async function selectTarget(tx: DbTransaction, jobId: number) {
  const [target] = await tx
    .select({
      word_id: word_image_jobs.word_id,
      lesson_id: text_lesson_words.text_lesson_id
    })
    .from(word_image_jobs)
    .leftJoin(text_lesson_words, eq(text_lesson_words.id, word_image_jobs.word_id))
    .where(eq(word_image_jobs.id, jobId))
    .limit(1);
  return { wordId: target?.word_id ?? null, lessonId: target?.lesson_id ?? null };
}

async function lockJob(tx: DbTransaction, jobId: number) {
  const [job] = await tx
    .select({
      id: word_image_jobs.id,
      status: word_image_jobs.status,
      auto_apply: word_image_jobs.auto_apply,
      word_id: word_image_jobs.word_id,
      word_batch_item_id: word_image_jobs.word_batch_item_id,
      word_snapshot: word_image_jobs.word_snapshot,
      text_en_snapshot: word_image_jobs.text_en_snapshot,
      image_asset_id: word_image_jobs.image_asset_id,
      initial_image_id: word_image_jobs.initial_image_id,
      error_code: word_image_jobs.error_code
    })
    .from(word_image_jobs)
    .where(eq(word_image_jobs.id, jobId))
    .for('update');
  return job;
}
type LockedJob = NonNullable<Awaited<ReturnType<typeof lockJob>>>;

/** The job was settled or cancelled meanwhile; a cancelled one gives its picture up. */
async function dropJob(tx: DbTransaction, job: LockedJob | undefined): Promise<SettledJob> {
  if (job?.status !== 'cancelled' || job.image_asset_id === null) {
    return { kind: 'dropped', assetId: null };
  }
  await tx
    .update(word_image_jobs)
    .set({ image_asset_id: null })
    .where(eq(word_image_jobs.id, job.id));
  return { kind: 'dropped', assetId: job.image_asset_id };
}

type CurrentWord = { id: number; word: string; text_en: string; image_id: number | null };

async function selectWord(
  tx: DbTransaction,
  lessonId: number,
  wordId: number
): Promise<CurrentWord | undefined> {
  const [word] = await tx
    .select({
      id: text_lesson_words.id,
      word: text_lesson_words.word,
      text_en: text_lesson_words.text_en,
      image_id: text_lesson_words.image_id
    })
    .from(text_lesson_words)
    .where(and(eq(text_lesson_words.id, wordId), eq(text_lesson_words.text_lesson_id, lessonId)));
  return word;
}

const sameMeaning = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const WORD_DELETED = 'The word was deleted meanwhile, so its picture was only kept';

/** What happened to a job that does not apply its picture by itself (any more), if anything did. */
function heldBackReason(job: LockedJob): string | null {
  if (job.error_code === BATCH_CANCELLED_CODE) {
    return 'The batch was cancelled before this picture was done';
  }
  return job.word_id === null && job.word_batch_item_id === null ? WORD_DELETED : null;
}

/** Why a picture that should go on its word by itself waits for a review instead, if it does. */
function reviewReason(job: LockedJob, word: CurrentWord | undefined): string | null {
  if (!word) return WORD_DELETED;
  if (nfcWord(word.word) !== job.word_snapshot) {
    return `The word is “${word.word}” now; the picture is of the old one`;
  }
  if (!sameMeaning(word.text_en, job.text_en_snapshot)) {
    return 'The word’s meaning changed since this image was queued';
  }
  if (word.image_id !== job.initial_image_id) {
    return 'The word’s image was changed since this image was queued';
  }
  return null;
}

async function leaveForReview(
  tx: DbTransaction,
  jobId: number,
  reason: string | null
): Promise<SettledJob> {
  await tx
    .update(word_image_jobs)
    .set({ status: 'ready_for_review', error_code: null, error: reason, finished_at: new Date() })
    .where(eq(word_image_jobs.id, jobId));
  return { kind: 'ready_for_review' };
}

const trySettle = (jobId: number) =>
  dbTransaction('image_jobs.settle', async (tx): Promise<SettledJob> => {
    const target = await selectTarget(tx, jobId);
    // the lesson first, then the job: the order in which accepting a proposal locks them
    const lesson = target.lessonId === null ? undefined : await lockLesson(tx, target.lessonId);
    const job = await lockJob(tx, jobId);
    if (job?.status !== 'processing' || job.image_asset_id === null) return dropJob(tx, job);
    if (job.word_id !== target.wordId) return { kind: 'moved' };
    if (!job.auto_apply || job.error_code === BATCH_CANCELLED_CODE) {
      return leaveForReview(tx, jobId, heldBackReason(job));
    }

    const word =
      lesson && job.word_id !== null ? await selectWord(tx, lesson.id, job.word_id) : undefined;
    const reason = reviewReason(job, word);
    const saved =
      lesson && word && reason === null
        ? await setWordImage(tx, {
            lessonId: lesson.id,
            wordId: word.id,
            imageId: job.image_asset_id
          })
        : null;
    if (!lesson || !word || !saved) return leaveForReview(tx, jobId, reason);
    await tx
      .update(word_image_jobs)
      .set({
        status: 'applied',
        error_code: null,
        error: null,
        replaced_image_id: word.image_id,
        finished_at: new Date()
      })
      .where(eq(word_image_jobs.id, jobId));
    return { kind: 'applied', lessonId: lesson.id, revision: saved.revision };
  });

/** Apply a job's saved picture to its word, or leave it to review. */
const settleImageJob = Effect.fn('image_jobs.settle')(function* (jobId: number) {
  let settled = yield* trySettle(jobId).pipe(Effect.retry({ times: 2 }));
  // a job is given its word once, when the proposal is accepted
  while (settled.kind === 'moved') settled = yield* trySettle(jobId);
  if (settled.kind === 'applied') yield* refreshLessonCache(settled.lessonId);
  if (settled.kind === 'dropped' && settled.assetId !== null) {
    yield* discardImageAssets([settled.assetId]);
  }
  return settled.kind;
});

/** Get a claimed job's picture (unless an earlier run saved it), save it, and settle the job. */
export const completeImageJob = <E, R>(
  job: Pick<ImageJob, 'id' | 'image_asset_id' | 'word_snapshot' | 'text_en_snapshot'>,
  picture: Effect.Effect<Buffer, E, R>,
  cost: number
) =>
  Effect.gen(function* () {
    if (job.image_asset_id === null) {
      const buffer = yield* picture;
      const asset = yield* saveGeneratedImageBuffer({
        buffer,
        word: job.word_snapshot,
        textEn: job.text_en_snapshot
      });
      const discard = deleteImageAssetIfUnreferenced(asset.id).pipe(Effect.ignore);
      const recorded = yield* recordPicture(job.id, asset.id, cost).pipe(
        Effect.tapError(() => discard)
      );
      if (!recorded) yield* discard;
    }
    return yield* settleImageJob(job.id);
  });
