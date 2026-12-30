import { Effect } from 'effect';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import {
  agent_batches,
  image_assets,
  text_lesson_words,
  word_batch_items,
  word_image_jobs
} from '~/db/schema';
import type { ImageTransport } from '~/agents/image_batch';
import {
  word_batch_config_schema,
  type WordBatchAcceptWord,
  type WordBatchConfig
} from '~/agents/word_batch';
import type { ProposeLessonWordsOutput } from '~/agents/word_creator/schemas';
import { dbRun, dbTransaction, type DbTransaction } from '~/effect/database';
import { BadRequestError, NotFoundError } from '~/effect/errors';
import { lockLesson, type AppliedLessonWord, type NewLessonWord } from './apply_lesson_words';
import { dispatchImageJobs } from './image_dispatch';
import {
  activeImageJobs,
  dispatchableColumns,
  isActiveImageJob,
  isPlaqueWord,
  newImageJob,
  nfcWord,
  type ImageJob,
  type NewImageJob
} from './image_jobs';

/**
 * Pictures of a word batch's proposals. Their jobs belong to the item (`word_batch_item_id`) and
 * have no word until the proposal is accepted: then a finished picture is saved with its word, one
 * still being made follows its word, and the others are given up.
 *
 * Locks are always taken in one order: the lesson, the item, its image jobs.
 */

type Meaning = { word: string; textEn: string };
const sameMeaning = (a: Meaning, b: Meaning) =>
  nfcWord(a.word) === nfcWord(b.word) &&
  a.textEn.trim().toLowerCase() === b.textEn.trim().toLowerCase();

// ---------------------------------------------------------------- queueing

type CoupledItem = { id: number; text_lesson_id: number };

/** Recommended words of a proposal that will need a picture once they are accepted. */
const wordsNeedingImages = (
  proposal: ProposeLessonWordsOutput,
  config: Pick<WordBatchConfig, 'reuse_cross_lesson_media'>
) =>
  proposal.words.filter(
    (word) =>
      word.recommended &&
      !word.is_letter_plaque &&
      !isPlaqueWord(word.word) &&
      !word.already_in_lesson &&
      word.text_en.trim() !== '' &&
      !(config.reuse_cross_lesson_media && word.cross_lesson_match?.image_id != null)
  );

/** The item, locked with its lesson, while it still waits for a review; its batch's state too. */
async function lockProposedItem(tx: DbTransaction, item: CoupledItem) {
  await lockLesson(tx, item.text_lesson_id);
  const [locked] = await tx
    .select({ status: word_batch_items.status, tool_call_id: word_batch_items.tool_call_id })
    .from(word_batch_items)
    .where(eq(word_batch_items.id, item.id))
    .for('update');
  return locked?.status === 'proposed' ? locked : null;
}

const insertJobs = async (tx: DbTransaction, jobs: readonly NewImageJob[]) =>
  jobs.length === 0
    ? []
    : await tx
        .insert(word_image_jobs)
        .values([...jobs])
        // one picture at a time per word
        .onConflictDoNothing()
        .returning(dispatchableColumns);

/**
 * Queue pictures for the recommended words of a proposal that was just put on the board. Nothing is
 * queued once it was reviewed or replaced meanwhile, or its batch cancelled; a word whose picture an
 * earlier run of the item made (or is making) is left out.
 */
export const queueProposalImages = Effect.fn('coupled_images.queue_proposal')(function* (input: {
  batchId: number;
  item: CoupledItem;
  toolCallId: string;
  proposal: ProposeLessonWordsOutput;
  config: WordBatchConfig;
}) {
  const { item, proposal, config, toolCallId } = input;
  const words = wordsNeedingImages(proposal, config);
  if (words.length === 0) return { queued: 0 };
  const jobs = yield* dbTransaction('coupled_images.queue', async (tx) => {
    const locked = await lockProposedItem(tx, item);
    if (locked?.tool_call_id !== toolCallId) return [];
    const [batch] = await tx
      .select({ cancelled_at: agent_batches.cancelled_at })
      .from(agent_batches)
      .where(eq(agent_batches.id, input.batchId));
    if (!batch || batch.cancelled_at) return [];
    const present = await tx
      .select({ word: word_image_jobs.word_snapshot, textEn: word_image_jobs.text_en_snapshot })
      .from(word_image_jobs)
      .where(
        and(
          eq(word_image_jobs.word_batch_item_id, item.id),
          or(activeImageJobs, eq(word_image_jobs.status, 'ready_for_review'))
        )
      );
    return await insertJobs(
      tx,
      words
        .filter(
          ({ word, text_en }) => !present.some((job) => sameMeaning(job, { word, textEn: text_en }))
        )
        .map(({ word, text_en }) =>
          newImageJob({
            word,
            textEn: text_en,
            langId: proposal.lang_id,
            scriptId: proposal.base_word_script_id,
            transport: config.image_transport,
            lessonId: item.text_lesson_id,
            origin: { word_batch_item_id: item.id, proposal_tool_call_id: toolCallId }
          })
        )
    );
  });
  yield* dispatchImageJobs(jobs);
  return { queued: jobs.length };
});

/** Queue pictures for words an auto-accepted proposal just added, saved to them once they are made. */
export const queueAcceptedWordImages = Effect.fn('coupled_images.queue_accepted')(
  function* (input: {
    item: CoupledItem;
    toolCallId: string;
    proposal: Pick<ProposeLessonWordsOutput, 'lang_id' | 'base_word_script_id'>;
    words: readonly AppliedLessonWord[];
    transport: ImageTransport;
  }) {
    const { item, proposal } = input;
    const jobs = input.words
      .filter(
        ({ status, image_id, word }) =>
          status === 'added' && image_id === null && !isPlaqueWord(word)
      )
      .map(({ id, word, text_en }) =>
        newImageJob({
          word,
          textEn: text_en,
          langId: proposal.lang_id,
          scriptId: proposal.base_word_script_id,
          transport: input.transport,
          lessonId: item.text_lesson_id,
          origin: {
            word_batch_item_id: item.id,
            proposal_tool_call_id: input.toolCallId,
            word_id: id,
            auto_apply: true
          }
        })
      );
    if (jobs.length === 0) return { queued: 0 };
    const queued = yield* dbTransaction('coupled_images.queue', (tx) => insertJobs(tx, jobs));
    yield* dispatchImageJobs(queued);
    return { queued: queued.length };
  }
);

/** Queue a picture for one word of a proposal under review, recommended or not. */
export const enqueueCoupledWordImage = Effect.fn('coupled_images.enqueue')(function* (input: {
  itemId: number;
  word: string;
  textEn: string;
  prompt?: string;
  /** Left out: as the batch was set up */
  transport?: ImageTransport;
}) {
  const word = nfcWord(input.word);
  if (isPlaqueWord(word)) {
    return yield* Effect.fail(
      BadRequestError.make({ message: 'A letter plaque is drawn when its word is accepted' })
    );
  }
  const [item] = yield* dbRun('coupled_images.item', (client) =>
    client
      .select({
        id: word_batch_items.id,
        text_lesson_id: word_batch_items.text_lesson_id,
        proposal: word_batch_items.proposal,
        word_config: agent_batches.word_config
      })
      .from(word_batch_items)
      .innerJoin(agent_batches, eq(agent_batches.id, word_batch_items.batch_id))
      .where(eq(word_batch_items.id, input.itemId))
      .limit(1)
  );
  if (!item) {
    return yield* Effect.fail(
      NotFoundError.make({ resource: 'word_batch_item', message: 'Batch item not found' })
    );
  }
  const { proposal } = item;
  const notWaiting = BadRequestError.make({
    message: 'These words are not waiting for a review any more'
  });
  if (!proposal) return yield* Effect.fail(notWaiting);
  const config = word_batch_config_schema.parse(item.word_config ?? {});
  const outcome = yield* dbTransaction('coupled_images.enqueue', async (tx) => {
    const locked = await lockProposedItem(tx, item);
    if (!locked) return null;
    const [job] = await tx
      .insert(word_image_jobs)
      .values(
        newImageJob({
          word,
          textEn: input.textEn,
          langId: proposal.lang_id,
          scriptId: proposal.base_word_script_id,
          transport: input.transport ?? config.image_transport,
          lessonId: item.text_lesson_id,
          prompt: input.prompt,
          origin: { word_batch_item_id: item.id, proposal_tool_call_id: locked.tool_call_id }
        })
      )
      .onConflictDoNothing()
      .returning({ ...dispatchableColumns, status: word_image_jobs.status });
    if (job) return { job, already_active: false };
    const [active] = await tx
      .select({ ...dispatchableColumns, status: word_image_jobs.status })
      .from(word_image_jobs)
      .where(
        and(
          eq(word_image_jobs.word_batch_item_id, item.id),
          eq(word_image_jobs.word_snapshot, word),
          isNull(word_image_jobs.word_id),
          activeImageJobs
        )
      );
    return active ? { job: active, already_active: true } : null;
  });
  if (!outcome) return yield* Effect.fail(notWaiting);
  if (!outcome.already_active) yield* dispatchImageJobs([outcome.job]);
  return {
    job_id: outcome.job.id,
    status: outcome.job.status,
    transport: outcome.job.transport,
    already_active: outcome.already_active
  };
});

// ---------------------------------------------------------------- accepting

const coupledJobColumns = {
  id: word_image_jobs.id,
  word_id: word_image_jobs.word_id,
  word_snapshot: word_image_jobs.word_snapshot,
  text_en_snapshot: word_image_jobs.text_en_snapshot,
  proposal_tool_call_id: word_image_jobs.proposal_tool_call_id,
  status: word_image_jobs.status,
  image_asset_id: word_image_jobs.image_asset_id,
  cost: word_image_jobs.cost
};
type CoupledJob = Pick<ImageJob, keyof typeof coupledJobColumns>;

/** The image jobs of these items, newest first, locked until the transaction ends. */
export const lockCoupledJobs = (
  tx: DbTransaction,
  itemIds: readonly number[]
): Promise<CoupledJob[]> =>
  itemIds.length === 0
    ? Promise.resolve([])
    : Promise.resolve(
        tx
          .select(coupledJobColumns)
          .from(word_image_jobs)
          .where(inArray(word_image_jobs.word_batch_item_id, [...itemIds]))
          .orderBy(desc(word_image_jobs.id))
          .for('update')
      );

type CoupledPick = Pick<WordBatchAcceptWord, 'image_asset_id' | 'attach_pending_image'>;

/** Made for this exact word and meaning (for this proposal or an earlier one). */
const madeFor = (job: CoupledJob, word: NewLessonWord, _toolCallId: string | null) =>
  sameMeaning(
    { word: job.word_snapshot, textEn: job.text_en_snapshot },
    { word: word.word, textEn: word.text_en }
  );

type PickedImage = {
  job: CoupledJob;
  assetId: number;
  /** The admin chose it: it also replaces a picture the lesson's word has */
  chosen: boolean;
};

/**
 * The finished picture each accepted word is saved with: the one the admin chose, or without a
 * choice the newest one ready for it. Only pictures of the item's own jobs count.
 */
export function pickReadyImages(
  jobs: readonly CoupledJob[],
  words: readonly NewLessonWord[],
  picks: readonly CoupledPick[],
  toolCallId: string | null
): (PickedImage | null)[] {
  const taken = new Set<number>();
  return words.map((word, index) => {
    const wanted = picks[index]?.image_asset_id;
    // a plaque was drawn for the word already
    if (wanted === null || word.image_id != null) return null;
    const job = jobs.find(
      (candidate) =>
        !taken.has(candidate.id) &&
        candidate.image_asset_id !== null &&
        (wanted === undefined
          ? candidate.status === 'ready_for_review' && madeFor(candidate, word, toolCallId)
          : candidate.image_asset_id === wanted &&
            (candidate.status === 'ready_for_review' || candidate.status === 'applied'))
    );
    if (!job || job.image_asset_id === null) return null;
    taken.add(job.id);
    return { job, assetId: job.image_asset_id, chosen: wanted !== undefined };
  });
}

/** What the reviewer turned down is generated by us, and so theirs to delete; reused media is not. */
const ownAssets = (jobs: readonly CoupledJob[]) =>
  jobs.flatMap(({ image_asset_id, cost }) =>
    image_asset_id !== null && cost > 0 ? [image_asset_id] : []
  );

const idsOf = (jobs: readonly CoupledJob[]) => jobs.map(({ id }) => id);

/** Finished pictures nobody took: rejected. Returns those to delete once this is committed. */
async function rejectReadyJobs(
  tx: DbTransaction,
  jobs: readonly CoupledJob[],
  userId: string
): Promise<number[]> {
  const ready = jobs.filter(({ status }) => status === 'ready_for_review');
  if (ready.length === 0) return [];
  await tx
    .update(word_image_jobs)
    .set({
      status: 'rejected',
      image_asset_id: null,
      reviewed_by: userId,
      reviewed_at: new Date()
    })
    .where(inArray(word_image_jobs.id, idsOf(ready)));
  return ownAssets(ready);
}

async function cancelJobs(tx: DbTransaction, jobs: readonly CoupledJob[], reason: string) {
  if (jobs.length === 0) return;
  await tx
    .update(word_image_jobs)
    .set({ status: 'cancelled', error: reason, finished_at: new Date() })
    .where(inArray(word_image_jobs.id, idsOf(jobs)));
}

/** Words that a job outside `jobs` is making a picture for already. */
async function wordsWithOtherJobs(
  tx: DbTransaction,
  wordIds: readonly number[],
  jobs: readonly CoupledJob[]
) {
  if (wordIds.length === 0) return new Set<number | null>();
  const own = new Set(idsOf(jobs));
  const rows = await tx
    .select({ id: word_image_jobs.id, word_id: word_image_jobs.word_id })
    .from(word_image_jobs)
    .where(and(inArray(word_image_jobs.word_id, [...wordIds]), activeImageJobs));
  return new Set(rows.flatMap(({ id, word_id }) => (own.has(id) ? [] : [word_id])));
}

type SaveContext = {
  jobs: readonly CoupledJob[];
  /** The words as accepted, each with its pick and the finished picture it got */
  accepted: readonly { word: NewLessonWord; pick: CoupledPick; image: PickedImage | null }[];
  saved: readonly AppliedLessonWord[];
  toolCallId: string | null;
  userId: string;
};

/** Mark the pictures saved with their words applied; a chosen one replaces the word's old one. */
async function applyPickedImages(tx: DbTransaction, { accepted, saved, userId }: SaveContext) {
  const words = new Map(saved.map((word) => [word.word, word]));
  const used = new Set<number>();
  for (const { word, image } of accepted) {
    const target = words.get(nfcWord(word.word));
    if (!image || !target) continue;
    const replaces = target.image_id !== image.assetId;
    // without a choice of the admin, the picture the lesson's word has stays
    if (replaces && !image.chosen) continue;
    if (replaces) {
      await tx
        .update(text_lesson_words)
        .set({ image_id: image.assetId })
        .where(eq(text_lesson_words.id, target.id));
      words.set(target.word, { ...target, image_id: image.assetId, reused_image: false });
    }
    used.add(image.job.id);
    // a picture applied before stays that word's; this one only shows it too
    if (image.job.status === 'applied' && image.job.word_id !== null) continue;
    await tx
      .update(word_image_jobs)
      .set({
        status: 'applied',
        word_id: target.id,
        replaced_image_id: replaces ? target.image_id : null,
        error: null,
        reviewed_by: userId,
        reviewed_at: new Date()
      })
      .where(eq(word_image_jobs.id, image.job.id));
  }
  return { words: saved.map((word) => words.get(word.word) ?? word), used };
}

/** Let pictures still being made follow their words: each is saved to its word once done. */
async function linkPendingJobs(
  tx: DbTransaction,
  { jobs, accepted, toolCallId }: SaveContext,
  words: readonly AppliedLessonWord[]
) {
  const byWord = new Map(words.map((word) => [word.word, word]));
  const pending = jobs.filter(({ status, word_id }) => isActiveImageJob(status) && !word_id);
  const matches = accepted.flatMap(({ word, pick }) => {
    const target = byWord.get(nfcWord(word.word));
    if (!target || target.image_id !== null || pick.attach_pending_image === false) return [];
    const job = pending.find(
      (candidate) =>
        madeFor(candidate, word, toolCallId) ||
        (pick.attach_pending_image === true && candidate.word_snapshot === target.word)
    );
    return job ? [{ job, wordId: target.id, imageId: target.image_id }] : [];
  });
  const busy = await wordsWithOtherJobs(
    tx,
    matches.map(({ wordId }) => wordId),
    jobs
  );
  const linked = matches.filter(({ wordId }) => !busy.has(wordId));
  for (const { job, wordId, imageId } of linked) {
    await tx
      .update(word_image_jobs)
      .set({ word_id: wordId, auto_apply: true, initial_image_id: imageId })
      .where(eq(word_image_jobs.id, job.id));
  }
  return new Set(linked.map(({ job }) => job.id));
}

/**
 * Settle an accepted item's image jobs with the words just saved, in the same transaction. Pictures
 * of words that were not accepted are given up, finished or not.
 */
export async function settleCoupledJobs(tx: DbTransaction, context: SaveContext) {
  if (context.jobs.length === 0) {
    return { words: [...context.saved], attached: 0, pending: 0, discardAssetIds: [] };
  }
  const { words, used } = await applyPickedImages(tx, context);
  const linked = await linkPendingJobs(tx, context, words);
  const left = context.jobs.filter(
    ({ id, word_id }) => word_id === null && !used.has(id) && !linked.has(id)
  );
  const discardAssetIds = await rejectReadyJobs(tx, left, context.userId);
  await cancelJobs(
    tx,
    left.filter(({ status }) => isActiveImageJob(status)),
    'The proposal was accepted without this picture'
  );
  return { words, attached: used.size, pending: linked.size, discardAssetIds };
}

// ---------------------------------------------------------------- giving up

/** Jobs OpenAI or the image model has not been sent yet, so cancelling them saves their cost. */
const isUnsent = ({ status }: CoupledJob) => status === 'staged' || status === 'queued';

/**
 * Give up the pictures of rejected proposals: those not sent yet are cancelled, finished ones
 * rejected. One already paid for and on its way goes on, as the proposal may be restored. Pictures
 * of words that were saved are left alone. Returns the pictures to delete once this is committed.
 */
export async function rejectCoupledJobs(
  tx: DbTransaction,
  input: { itemIds: readonly number[]; userId: string }
): Promise<number[]> {
  const jobs = await lockCoupledJobs(tx, input.itemIds);
  const unsaved = jobs.filter(({ word_id }) => word_id === null);
  await cancelJobs(tx, unsaved.filter(isUnsent), 'The proposal was rejected');
  return await rejectReadyJobs(tx, unsaved, input.userId);
}

/** As `rejectCoupledJobs` for items about to be deleted: nothing can be reviewed any more. */
export async function dropCoupledJobs(
  tx: DbTransaction,
  input: { itemIds: readonly number[]; userId: string }
): Promise<number[]> {
  const jobs = await lockCoupledJobs(tx, input.itemIds);
  const unsaved = jobs.filter(({ word_id }) => word_id === null);
  await cancelJobs(
    tx,
    unsaved.filter(({ status }) => isActiveImageJob(status)),
    'The word batch was deleted'
  );
  return await rejectReadyJobs(tx, unsaved, input.userId);
}

/** Do not start pictures of a cancelled batch's proposals; those of saved words still come. */
export const cancelUnsentCoupledJobs = (tx: DbTransaction, batchId: number) =>
  tx
    .update(word_image_jobs)
    .set({ status: 'cancelled', error: 'The word batch was cancelled', finished_at: new Date() })
    .where(
      and(
        inArray(
          word_image_jobs.word_batch_item_id,
          tx
            .select({ id: word_batch_items.id })
            .from(word_batch_items)
            .where(eq(word_batch_items.batch_id, batchId))
        ),
        isNull(word_image_jobs.word_id),
        inArray(word_image_jobs.status, ['staged', 'queued'])
      )
    );

// ---------------------------------------------------------------- monitoring

export type CoupledImageSummary = {
  /** Every picture asked for, the rejected and cancelled ones too */
  total: number;
  /** Waiting for review */
  ready: number;
  /** Still being made */
  active: number;
  /** Saved to their words */
  applied: number;
  failed: number;
};

const NO_IMAGES: CoupledImageSummary = { total: 0, ready: 0, active: 0, applied: 0, failed: 0 };

export const addImageSummaries = (summaries: readonly CoupledImageSummary[]): CoupledImageSummary =>
  summaries.reduce(
    (sum, item) => ({
      total: sum.total + item.total,
      ready: sum.ready + item.ready,
      active: sum.active + item.active,
      applied: sum.applied + item.applied,
      failed: sum.failed + item.failed
    }),
    NO_IMAGES
  );

/** How the pictures of each item of these word batches are doing. */
export const coupledImageSummaries = Effect.fn('coupled_images.summaries')(function* (
  batchIds: readonly number[]
) {
  const countOf = (condition: ReturnType<typeof eq>) =>
    sql<number>`count(*) filter (where ${condition})`.mapWith(Number);
  const rows =
    batchIds.length === 0
      ? []
      : yield* dbRun('coupled_images.summaries', (client) =>
          client
            .select({
              item_id: word_batch_items.id,
              total: sql<number>`count(*)`.mapWith(Number),
              ready: countOf(eq(word_image_jobs.status, 'ready_for_review')),
              active: countOf(activeImageJobs),
              applied: countOf(eq(word_image_jobs.status, 'applied')),
              failed: countOf(eq(word_image_jobs.status, 'failed'))
            })
            .from(word_image_jobs)
            .innerJoin(
              word_batch_items,
              eq(word_batch_items.id, word_image_jobs.word_batch_item_id)
            )
            .where(inArray(word_batch_items.batch_id, [...batchIds]))
            .groupBy(word_batch_items.id)
        );
  const byItem = new Map(rows.map(({ item_id, ...summary }) => [item_id, summary]));
  return (itemId: number): CoupledImageSummary => byItem.get(itemId) ?? NO_IMAGES;
});

/** The image jobs of these items, newest first, for the review board. */
export const coupledImagesOf = Effect.fn('coupled_images.list')(function* (
  itemIds: readonly number[]
) {
  const rows =
    itemIds.length === 0
      ? []
      : yield* dbRun('coupled_images.list', (client) =>
          client
            .select({
              item_id: word_image_jobs.word_batch_item_id,
              id: word_image_jobs.id,
              word_id: word_image_jobs.word_id,
              word_snapshot: word_image_jobs.word_snapshot,
              text_en_snapshot: word_image_jobs.text_en_snapshot,
              prompt_snapshot: word_image_jobs.prompt_snapshot,
              status: word_image_jobs.status,
              transport: word_image_jobs.transport,
              image_asset_id: word_image_jobs.image_asset_id,
              image_s3_key: image_assets.s3_key,
              error: word_image_jobs.error,
              cost: word_image_jobs.cost,
              proposal_tool_call_id: word_image_jobs.proposal_tool_call_id,
              created_at: word_image_jobs.created_at
            })
            .from(word_image_jobs)
            .leftJoin(image_assets, eq(image_assets.id, word_image_jobs.image_asset_id))
            .where(inArray(word_image_jobs.word_batch_item_id, [...itemIds]))
            .orderBy(desc(word_image_jobs.id))
        );
  return (itemId: number) =>
    rows.flatMap(({ item_id, ...job }) => (item_id === itemId ? [job] : []));
});
