import { matchesCategory, type CategoryFilter } from '~/agents/gesture_review';
import {
  ACTIVE_IMAGE_JOB_STATUSES,
  estimateImageBatchCostUsd,
  MAX_IMAGE_BATCH_WORDS,
  UNCERTAIN_SUBMISSION_CODES,
  type ImageBatchConfig,
  type ImageTransport,
  type WordImageJobStatus
} from '~/agents/image_batch';
import { batchGroup, itemMatches, type SearchToken } from '../batches/batch_search';
import { categoryChoices } from '../word_batches/word_batch_filters';

/** Picking words for an image batch, and finding, sorting and pricing its images. */

export const isActiveStatus = (status: WordImageJobStatus) =>
  ACTIVE_IMAGE_JOB_STATUSES.some((active) => active === status);

export const imageCount = (count: number) => `${count} ${count === 1 ? 'image' : 'images'}`;

// ---------------------------------------------------------------- cost

/** Dollars, to a tenth of a cent below 10 cents: one image costs less than a cent. */
export const formatImageCost = (usd: number) => `$${usd.toFixed(usd > 0 && usd < 0.0995 ? 3 : 2)}`;

export const estimateLabel = (count: number, transport: ImageTransport) =>
  `~${formatImageCost(estimateImageBatchCostUsd(count, transport))}`;

// ---------------------------------------------------------------- word picker

export type PickableWord = {
  word_id: number;
  lesson_text: string;
  lesson_text_key: string;
  category_id: number | null;
  category_name: string | null;
  word: string;
  text_en: string;
  image_id: number | null;
  stale_image: boolean;
  is_plaque: boolean;
  active_job: { status: WordImageJobStatus } | null;
};

export const COVERAGES = [
  { value: 'missing', label: 'Missing image', hint: 'Words without any image' },
  { value: 'stale', label: 'Stale', hint: 'The word or its meaning changed since its image' },
  { value: 'all', label: 'All words', hint: 'Every word of the language' }
] as const;
export type Coverage = (typeof COVERAGES)[number]['value'];

export type PickerFilters = {
  coverage: Coverage;
  category: CategoryFilter;
  /** Leave out words whose image is being made, or waits for review */
  hideActive: boolean;
  tokens: readonly SearchToken[];
};

const matchesCoverage = (word: PickableWord, coverage: Coverage) => {
  if (coverage === 'missing') return word.image_id === null;
  return coverage === 'all' || word.stale_image;
};

type SearchableWord = {
  word: string;
  text_en: string;
  lesson_text: string | null;
  lesson_text_key: string | null;
};

/** Every part of the search must be in the word, its meaning, or stand for its lesson. */
export const wordMatches = (word: SearchableWord, tokens: readonly SearchToken[]) =>
  tokens.every((token) => {
    const raw = token.raw.normalize('NFC');
    return (
      word.word.normalize('NFC').includes(raw) ||
      word.text_en.toLowerCase().includes(raw.toLowerCase()) ||
      (word.lesson_text !== null &&
        itemMatches({ text: word.lesson_text, text_key: word.lesson_text_key ?? '' }, token))
    );
  });

export const filterPickerWords = <T extends PickableWord>(
  words: readonly T[],
  { coverage, category, hideActive, tokens }: PickerFilters
): T[] =>
  words.filter(
    (word) =>
      matchesCoverage(word, coverage) &&
      matchesCategory(word.category_id, category) &&
      !(hideActive && word.active_job) &&
      wordMatches(word, tokens)
  );

/** How many words each choice of a filter would list, given the other filters. */
export function pickerCounts(words: readonly PickableWord[], filters: PickerFilters) {
  const anyCoverage = filterPickerWords(words, { ...filters, coverage: 'all' });
  const inCoverage = filterPickerWords(words, { ...filters, category: 'all' });
  const counts = new Map(categoryChoices(inCoverage).map(({ value, count }) => [value, count]));
  const counted = (coverage: Coverage) =>
    anyCoverage.filter((word) => matchesCoverage(word, coverage)).length;
  return {
    coverage: {
      missing: counted('missing'),
      stale: counted('stale'),
      all: anyCoverage.length
    } satisfies Record<Coverage, number>,
    // every category stays on show, also one with nothing left under the other filters
    categories: categoryChoices(words).map((choice) => ({
      ...choice,
      count: counts.get(choice.value) ?? 0
    })),
    /** Left out only because their image is on its way already */
    hiddenActive: filterPickerWords(words, { ...filters, hideActive: false }).filter(
      (word) => word.active_job
    ).length
  };
}

/** What starting a batch with these words leaves out, as the server does, and what is left. */
export function planSelection(
  words: readonly PickableWord[],
  config: Pick<ImageBatchConfig, 'skip_plaques'>
) {
  const plan = { images: 0, plaques: 0, blankMeaning: 0, active: 0 };
  for (const word of words) {
    if (config.skip_plaques && word.is_plaque) plan.plaques++;
    else if (word.text_en.trim() === '') plan.blankMeaning++;
    else if (word.active_job && isActiveStatus(word.active_job.status)) plan.active++;
    else plan.images++;
  }
  return plan;
}
export type SelectionPlan = ReturnType<typeof planSelection>;

export const skippedSummary = ({ plaques, blankMeaning, active }: SelectionPlan) =>
  [
    plaques > 0 && `${plaques} ${plaques === 1 ? 'plaque' : 'plaques'} skipped`,
    blankMeaning > 0 && `${blankMeaning} without a meaning`,
    active > 0 && `${active} already on the way`
  ]
    .filter(Boolean)
    .join(' · ');

/** Why the batch cannot start yet, if so. */
export function startBlocked(selected: number, plan: SelectionPlan): string | null {
  if (selected === 0) return 'Select the words to illustrate.';
  if (selected > MAX_IMAGE_BATCH_WORDS)
    return `A batch takes at most ${MAX_IMAGE_BATCH_WORDS} words.`;
  return plan.images === 0 ? `No image to make: ${skippedSummary(plan)}.` : null;
}

/** From this many images on, a batch is worth sending by itself instead of waiting for others. */
const SEND_AT_ONCE_FROM = 10;
export const suggestsFlush = (images: number) => images >= SEND_AT_ONCE_FROM;

/** "Sanskrit · Svara · 12 images", "Hindi · 4 categories · 300 images". */
export function autoTitle(
  language: string,
  words: readonly Pick<PickableWord, 'category_name'>[],
  images: number
): string {
  if (words.length === 0) return '';
  const names = [...new Set(words.map((word) => word.category_name ?? 'Uncategorized'))];
  const what = names.length <= 2 ? names.join(' + ') : `${names.length} categories`;
  const count = ` · ${imageCount(images)}`;
  return `${`${language} · ${what}`.slice(0, 120 - count.length)}${count}`;
}

// ---------------------------------------------------------------- batches

export type ImageJobCounts = Record<WordImageJobStatus, number>;

export const activeCount = (counts: ImageJobCounts) =>
  ACTIVE_IMAGE_JOB_STATUSES.reduce((sum, status) => sum + counts[status], 0);

type CountedBatch = ImageJobCounts & { cancelled_at: Date | string | null };

/**
 * The batch in the terms of the other kinds, for the state pill and the Open filter they share. A
 * cancelled batch keeps `cancelled_at` when images of it are made again: it runs while they are.
 */
export const asBatchState = (batch: CountedBatch) => ({
  cancelled_at: activeCount(batch) > 0 ? null : batch.cancelled_at,
  queued: batch.staged + batch.queued,
  running: batch.submitted + batch.processing,
  proposed: batch.ready_for_review,
  failed: batch.failed,
  no_proposal: 0
});

export const imageBatchGroup = (batch: CountedBatch) => batchGroup(asBatchState(batch));

export type ImageBatchMatch = { matches: boolean; matchedIds: ReadonlySet<number> };

/** Every part of the search must be in the title or in a word; those on the card are ringed. */
export function matchImageBatch(
  batch: {
    title: string;
    previews: readonly { job_id: number; word: string }[];
    /** Every word of the batch: the card shows only the first ones */
    words?: readonly string[];
  },
  tokens: readonly SearchToken[]
): ImageBatchMatch {
  const title = batch.title.toLowerCase();
  const matchedIds = new Set<number>();
  const hits = tokens.map(({ raw }) => {
    const inWord = (word: string) => word.normalize('NFC').includes(raw.normalize('NFC'));
    const found = batch.previews.filter(({ word }) => inWord(word));
    for (const { job_id } of found) matchedIds.add(job_id);
    return (
      found.length > 0 || title.includes(raw.toLowerCase()) || (batch.words?.some(inWord) ?? false)
    );
  });
  return { matches: hits.every(Boolean), matchedIds };
}

/** Milliseconds to the next look at a batch: seldom while all that is left is at OpenAI. */
export function pollInterval(counts: ImageJobCounts): number | false {
  const active = activeCount(counts);
  if (active === 0) return false;
  return counts.staged + counts.submitted === active ? 30_000 : 5000;
}

/** The same for a list of batches: as often as the busiest one needs. */
export function listPollInterval(batches: readonly ImageJobCounts[]): number | false {
  const intervals = batches.map(pollInterval).filter((interval) => interval !== false);
  return intervals.length > 0 ? Math.min(...intervals) : false;
}

export type WorkspaceTab = 'review' | 'done' | 'queue';

export function tabOfStatus(status: WordImageJobStatus): WorkspaceTab {
  switch (status) {
    case 'ready_for_review':
      return 'review';
    case 'applied':
    case 'rejected':
    case 'cancelled':
      return 'done';
    case 'staged':
    case 'queued':
    case 'submitted':
    case 'processing':
    case 'failed':
      return 'queue';
  }
}

/** The tab shown until the admin picks one. */
export function autoTab(
  counts: ImageJobCounts,
  autoApply: boolean,
  /** Images to review were here: stay after the last one is settled */
  sawReview: boolean
): WorkspaceTab {
  if (counts.ready_for_review > 0 || sawReview) return 'review';
  if (activeCount(counts) > 0) return 'queue';
  const failedOnly = counts.failed > 0 && (!autoApply || counts.applied === 0);
  return failedOnly ? 'queue' : 'done';
}

// ---------------------------------------------------------------- jobs

type RetryableJob = {
  status: WordImageJobStatus;
  transport: ImageTransport;
  stuck: boolean;
  word_id: number | null;
  error_code: string | null;
};

/** Sending it to OpenAI failed, but OpenAI may have it: another try may be paid for twice. */
export const isUncertainSubmission = ({ error_code }: Pick<RetryableJob, 'error_code'>) =>
  UNCERTAIN_SUBMISSION_CODES.some((code) => code === error_code);

/**
 * The server takes these again without asking; a stuck OpenAI one is picked up by the next check
 * instead, and one OpenAI may have needs `canRetryUncertain`.
 */
export const canRetry = (job: RetryableJob) =>
  job.word_id !== null &&
  !isUncertainSubmission(job) &&
  (job.status === 'failed' ||
    job.status === 'cancelled' ||
    (job.stuck && job.transport === 'instant'));

/** Taken again only once the admin accepts that it may be paid for twice. */
export const canRetryUncertain = (job: Pick<RetryableJob, 'word_id' | 'status' | 'error_code'>) =>
  job.word_id !== null && job.status === 'failed' && isUncertainSubmission(job);

/** Another image can be asked for: none is on its way, and the word still exists. */
export const canRegenerate = ({
  status,
  stuck,
  word_id
}: Pick<RetryableJob, 'status' | 'stuck' | 'word_id'>) =>
  word_id !== null && (stuck || !isActiveStatus(status));

/**
 * Safe to approve without a look at each: one that should have applied itself and did not (its word
 * changed, say) says why in `error`, and is left for a single review.
 */
export const canBulkApprove = (job: {
  status: WordImageJobStatus;
  word_id: number | null;
  error: string | null;
}) => job.status === 'ready_for_review' && job.word_id !== null && job.error === null;

/** Copied from another lesson instead of generated. */
export const isReused = (job: { image_s3_key: string | null; cost: number }) =>
  job.image_s3_key !== null && job.cost === 0;

type ComparableJob = {
  status: WordImageJobStatus;
  image_asset_id: number | null;
  current_image_id: number | null;
  current_image_s3_key: string | null;
  replaced_image_s3_key: string | null;
};

/** The other picture worth seeing beside the job's own, and what the two are. */
export function comparisonOf(job: ComparableJob) {
  if (job.status === 'applied') {
    return job.replaced_image_s3_key === null
      ? null
      : { s3_key: job.replaced_image_s3_key, label: 'Before', ownLabel: 'Applied' };
  }
  if (job.current_image_s3_key === null || job.current_image_id === job.image_asset_id) return null;
  return { s3_key: job.current_image_s3_key, label: 'Current', ownLabel: 'New' };
}

/** The word was given yet another picture after this one was applied. */
export const wasReplacedSince = (job: ComparableJob) =>
  job.status === 'applied' && job.current_image_id !== job.image_asset_id;

// ---------------------------------------------------------------- OpenAI batches

/** "in 3 minutes" until the next automatic check. */
export function nextCheckLabel(nextPollAt: Date | string | null, now = Date.now()): string | null {
  if (nextPollAt === null) return null;
  const minutes = Math.round((new Date(nextPollAt).getTime() - now) / 60_000);
  if (minutes < 1) return 'any moment now';
  return `in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

// ---------------------------------------------------------------- one word, in the lesson editor

type WordText = { word: string; text_en: string };

/** Why the word cannot be queued from the lesson editor: the queue draws the word as it is saved. */
export function queueBlocked(
  edited: WordText & { id?: number },
  /** The words of the lesson as saved; null while they load */
  saved: readonly (WordText & { id: number })[] | null
): string | null {
  if (edited.id === undefined) return 'Save the lesson first to queue in OpenAI Batch.';
  if (edited.text_en.trim() === '') return 'Add the English meaning first.';
  if (saved === null) return null;
  const same = (a: string, b: string) => a.trim().normalize('NFC') === b.trim().normalize('NFC');
  const now = saved.find(({ id }) => id === edited.id);
  return now && same(now.word, edited.word) && same(now.text_en, edited.text_en)
    ? null
    : 'Save your changes to this word first: OpenAI Batch draws the saved word.';
}

/** The word's job that matters: one on its way, else the newest (jobs come newest first). */
export function jobOfWord<T extends { word_id: number; status: WordImageJobStatus }>(
  jobs: readonly T[],
  wordId: number | undefined
): T | null {
  const ofWord = jobs.filter((job) => job.word_id === wordId);
  return ofWord.find((job) => isActiveStatus(job.status)) ?? ofWord[0] ?? null;
}

/** Which version of the lesson the editor is based on, beside the lesson as saved now. */
type EditorBase = {
  lessonRevision: number;
  editorRevision: number;
  /** The word's image in the version the editor is based on */
  baseImageId: number | null;
};

/**
 * The applied image of a word, if putting it into the editor is all it takes to catch up with the
 * lesson. Null when the lesson changed in other ways too: catching up in place would let the next
 * save undo those, so only a reload will do.
 */
export function imageToLoad(
  job: { status: WordImageJobStatus; image_asset_id: number | null; image_s3_key: string | null },
  { lessonRevision, editorRevision, baseImageId }: EditorBase
): { image_asset_id: number; image_s3_key: string } | null {
  const { status, image_asset_id, image_s3_key } = job;
  if (status !== 'applied' || image_asset_id === null || image_s3_key === null) return null;
  // the editor's version had this image already: the change since was another one
  if (baseImageId === image_asset_id) return null;
  return lessonRevision === editorRevision + 1 ? { image_asset_id, image_s3_key } : null;
}
