import { Effect } from 'effect';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  agent_batches,
  text_lesson_words,
  text_lessons,
  word_batch_items,
  word_image_jobs
} from '~/db/schema';
import {
  ACTIVE_IMAGE_JOB_STATUSES,
  type ImageTransport,
  type WordImageJobStatus
} from '~/agents/image_batch';
import { dbRun, type DbTransaction } from '~/effect/database';
import { NotFoundError } from '~/effect/errors';
import { buildWordImagePrompt } from '~/effect/word_image_prompt';
import { get_lang_from_id, get_script_from_id } from '~/state/lang_list';

/** What every kind of image job (`word_image_jobs`) shares. */

export type ImageJob = typeof word_image_jobs.$inferSelect;
export type NewImageJob = typeof word_image_jobs.$inferInsert;

/** What sending a job on its way needs to know of it (`dispatchImageJobs`). */
export type DispatchableImageJob = Pick<ImageJob, 'id' | 'batch_id' | 'transport'>;
export const dispatchableColumns = {
  id: word_image_jobs.id,
  batch_id: word_image_jobs.batch_id,
  transport: word_image_jobs.transport
};

/** Longest a picture takes to generate and save: QStash's timeout, after which a job is dead. */
export const IMAGE_JOB_TIMEOUT_SECONDS = 600;

/** A job "processing" since before this has lost its function; it may be claimed again. */
export const staleImageJobBefore = () => new Date(Date.now() - IMAGE_JOB_TIMEOUT_SECONDS * 1000);

export const nfcWord = (word: string) => word.trim().normalize('NFC');

const PLAQUE_WORD_SUFFIX = '-कारः';
/** A letter's own name (क-कारः): its picture is a drawn plaque, not a generated one. */
export const isPlaqueWord = (word: string) => nfcWord(word).endsWith(PLAQUE_WORD_SUFFIX);

export const isActiveImageJob = (status: WordImageJobStatus) =>
  ACTIVE_IMAGE_JOB_STATUSES.some((active) => active === status);

/** Jobs whose picture is still to come. */
export const activeImageJobs = inArray(word_image_jobs.status, [...ACTIVE_IMAGE_JOB_STATUSES]);

/** Where a job waits for its transport. */
const waitingStatus = (transport: ImageTransport): 'queued' | 'staged' =>
  transport === 'instant' ? 'queued' : 'staged';

/**
 * Columns of a job sent (again) on its way: nothing left of an earlier run. Only this job goes on
 * when its image batch was cancelled; it applies by itself if the batch does (a cancel turns that
 * off), as long as its word keeps the picture it has now.
 */
export const restartedImageJob = (transport: ImageTransport) => ({
  transport,
  status: waitingStatus(transport),
  attempts: 0,
  openai_batch_local_id: null,
  qstash_message_id: null,
  error_code: null,
  error: null,
  auto_apply: sql<boolean>`coalesce((
    select ${agent_batches.auto_accept} from ${agent_batches}
    where ${agent_batches.id} = ${word_image_jobs.batch_id}
  ), ${word_image_jobs.auto_apply})`,
  initial_image_id: sql<number | null>`(
    select ${text_lesson_words.image_id} from ${text_lesson_words}
    where ${text_lesson_words.id} = ${word_image_jobs.word_id}
  )`,
  started_at: null,
  finished_at: null,
  reviewed_by: null,
  reviewed_at: null
});

/** A new job for a word, with the standard prompt unless one is given. */
export function newImageJob(input: {
  word: string;
  textEn: string;
  langId: number;
  scriptId: number;
  transport: ImageTransport;
  lessonId: number;
  prompt?: string;
  origin?: Pick<
    NewImageJob,
    | 'batch_id'
    | 'word_batch_item_id'
    | 'proposal_tool_call_id'
    | 'word_id'
    | 'auto_apply'
    | 'initial_image_id'
  >;
}): NewImageJob {
  const word = nfcWord(input.word);
  const textEn = input.textEn.trim();
  return {
    ...input.origin,
    text_lesson_id: input.lessonId,
    lang_id: input.langId,
    word_script_id: input.scriptId,
    word_snapshot: word,
    text_en_snapshot: textEn,
    prompt_snapshot:
      input.prompt?.trim() ||
      buildWordImagePrompt({
        word,
        textEn,
        lang: get_lang_from_id(input.langId),
        wordScript: get_script_from_id(input.scriptId)
      }),
    transport: input.transport,
    status: waitingStatus(input.transport)
  };
}

export const imageJobMissing = () =>
  NotFoundError.make({ resource: 'word_image_job', message: 'Image job not found' });

export const findImageJob = Effect.fn('image_jobs.find')(function* (jobId: number) {
  const [job] = yield* dbRun('image_jobs.find', (client) =>
    client.select().from(word_image_jobs).where(eq(word_image_jobs.id, jobId)).limit(1)
  );
  if (!job) return yield* Effect.fail(imageJobMissing());
  return job;
});

/**
 * The status of a job that ends without applying its picture. When the picture is saved already
 * (only applying it went wrong) it goes to review instead: it is paid for.
 */
export const endedAs = (status: 'failed' | 'cancelled') =>
  sql<WordImageJobStatus>`case when ${word_image_jobs.image_asset_id} is null then ${status} else 'ready_for_review' end`;

export const failImageJobs = (
  jobIds: readonly number[],
  from: readonly WordImageJobStatus[],
  failure: { code: string; message: string }
) =>
  jobIds.length === 0
    ? Effect.void
    : dbRun('image_jobs.fail', (client) =>
        client
          .update(word_image_jobs)
          .set({
            status: endedAs('failed'),
            error_code: failure.code,
            error: failure.message,
            finished_at: new Date()
          })
          .where(
            and(
              inArray(word_image_jobs.id, [...jobIds]),
              inArray(word_image_jobs.status, [...from])
            )
          )
      ).pipe(Effect.asVoid);

/**
 * Only pictures of the lesson changed on the way to `revision`, so word proposals waiting for a
 * review that were made for the revision before still fit. Older ones stay in conflict. Called with
 * the lesson locked.
 */
export const carryProposalsOver = (
  tx: DbTransaction,
  { lessonId, revision }: { lessonId: number; revision: number }
) =>
  tx
    .update(word_batch_items)
    .set({ based_on_revision: revision })
    .where(
      and(
        eq(word_batch_items.text_lesson_id, lessonId),
        eq(word_batch_items.status, 'proposed'),
        eq(word_batch_items.based_on_revision, revision - 1)
      )
    );

/**
 * Let go of words about to be deleted, in the same transaction: pictures not sent yet are
 * cancelled, those paid for and on their way still arrive, for a review. Their proposal is let go
 * of too: a newer job of it may be drawing the same word, and the two would clash once the deleted
 * word is gone from this one (`word_image_jobs_one_active_proposal_word_idx`).
 */
export async function detachJobsOfDeletedWords(tx: DbTransaction, wordIds: readonly number[]) {
  if (wordIds.length === 0) return;
  const ofWords = inArray(word_image_jobs.word_id, [...wordIds]);
  const detached = { word_id: null, word_batch_item_id: null, auto_apply: false };
  await tx
    .update(word_image_jobs)
    .set({
      ...detached,
      status: 'cancelled',
      error: 'The word was deleted',
      finished_at: new Date()
    })
    .where(and(ofWords, inArray(word_image_jobs.status, ['staged', 'queued'])));
  // what is still active is on its way (or went back to the queue just now)
  await tx.update(word_image_jobs).set(detached).where(and(ofWords, activeImageJobs));
}

/**
 * Give a word of a locked lesson another picture, as a save of the lesson does: its revision moves
 * on, with the word proposals waiting on it. Null when the word is gone.
 */
export async function setWordImage(
  tx: DbTransaction,
  input: { lessonId: number; wordId: number; imageId: number | null }
): Promise<{ revision: number } | null> {
  const [word] = await tx
    .update(text_lesson_words)
    .set({ image_id: input.imageId })
    .where(
      and(
        eq(text_lesson_words.id, input.wordId),
        eq(text_lesson_words.text_lesson_id, input.lessonId)
      )
    )
    .returning({ id: text_lesson_words.id });
  if (!word) return null;
  const [lesson] = await tx
    .update(text_lessons)
    .set({ revision: sql`${text_lessons.revision} + 1` })
    .where(eq(text_lessons.id, input.lessonId))
    .returning({ revision: text_lessons.revision });
  if (!lesson) return null;
  await carryProposalsOver(tx, { lessonId: input.lessonId, revision: lesson.revision });
  return lesson;
}
