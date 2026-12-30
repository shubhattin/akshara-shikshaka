import { ACTIVE_IMAGE_JOB_STATUSES, type WordImageJobStatus } from '~/agents/image_batch';
import { isTypingField } from '../word_batches/word_review_keys';
import type { ImageJobCounts } from './image_batch_filters';

/** Stepping through the images of a batch by keyboard, and what the page shows after each step. */

export type ImageReviewAction = 'next' | 'prev' | 'approve' | 'reject' | 'edit';

export type ImageReviewKey = {
  key: string;
  defaultPrevented: boolean;
  repeat: boolean;
  hasModifier: boolean;
  /** Not in a menu or popup opened from the dialog */
  insideDialog: boolean;
  /** Where the key was pressed */
  target: { tagName: string; isContentEditable: boolean } | null;
  /** The focus is on a control that moves with the arrow keys itself */
  ownsArrows: boolean;
  hasNext: boolean;
  hasPrev: boolean;
  canApprove: boolean;
  canReject: boolean;
  canEdit: boolean;
};

const LETTERS = new Map<string, ImageReviewAction>([
  ['j', 'next'],
  ['k', 'prev'],
  ['a', 'approve'],
  ['x', 'reject'],
  ['e', 'edit']
]);

function actionOf({ key, ownsArrows }: ImageReviewKey): ImageReviewAction | null {
  if (key === 'ArrowRight') return ownsArrows ? null : 'next';
  if (key === 'ArrowLeft') return ownsArrows ? null : 'prev';
  return LETTERS.get(key.toLowerCase()) ?? null;
}

/** What a key does in the review dialog; null when it does nothing, or belongs to a field. */
export function resolveImageReviewKey(input: ImageReviewKey): ImageReviewAction | null {
  if (input.defaultPrevented || input.repeat || input.hasModifier || !input.insideDialog) {
    return null;
  }
  if (input.target && isTypingField(input.target)) return null;
  const action = actionOf(input);
  if (!action) return null;
  const available = {
    next: input.hasNext,
    prev: input.hasPrev,
    approve: input.canApprove,
    reject: input.canReject,
    edit: input.canEdit
  } satisfies Record<ImageReviewAction, boolean>;
  return available[action] ? action : null;
}

// ---------------------------------------------------------------- stepping

export type ImageReviewSession = {
  /** The images stepped through, as listed when the dialog was opened */
  jobIds: readonly number[];
  jobId: number;
};

/** The image `offset` places away, or null at the ends. */
export const neighbourOf = ({ jobIds, jobId }: ImageReviewSession, offset: 1 | -1) =>
  jobIds[jobIds.indexOf(jobId) + offset] ?? null;

type StatusOf = (jobId: number) => WordImageJobStatus | undefined;

/**
 * The next image in the state this one was in. Images to review are looked for from the start again
 * after the last; looking over applied ones only goes ahead, as those behind were seen.
 */
export function nextAlike(
  { jobIds, jobId }: ImageReviewSession,
  from: WordImageJobStatus,
  statusOf: StatusOf
): number | null {
  const at = jobIds.indexOf(jobId);
  const behind = from === 'ready_for_review' ? jobIds.slice(0, Math.max(at, 0)) : [];
  return [...jobIds.slice(at + 1), ...behind].find((id) => statusOf(id) === from) ?? null;
}

/** After `settledId` was dealt with: go on, unless the admin stepped to another image meanwhile. */
export function advanceAfterSettle(
  session: ImageReviewSession | null,
  settledId: number,
  from: WordImageJobStatus,
  statusOf: StatusOf
): ImageReviewSession | null {
  if (session?.jobId !== settledId) return session;
  const next = nextAlike(session, from, statusOf);
  return next === null ? session : { ...session, jobId: next };
}

// ---------------------------------------------------------------- the batch until its refetch

type CountedJobs<T> = { counts: ImageJobCounts; jobs: readonly T[] };

/** The batch with one job changed, and its counts with it. */
export function withJob<
  J extends { id: number; status: WordImageJobStatus },
  B extends CountedJobs<J>
>(batch: B, jobId: number, change: (job: J) => J): B {
  const before = batch.jobs.find((job) => job.id === jobId);
  if (!before) return batch;
  const after = change(before);
  const counts =
    before.status === after.status
      ? batch.counts
      : {
          ...batch.counts,
          [before.status]: batch.counts[before.status] - 1,
          [after.status]: batch.counts[after.status] + 1
        };
  return { ...batch, counts, jobs: batch.jobs.map((job) => (job.id === jobId ? after : job)) };
}

/** Failures first, as they wait for the admin, then what is closest to done. */
const QUEUE_ORDER: readonly WordImageJobStatus[] = [
  'failed',
  ...[...ACTIVE_IMAGE_JOB_STATUSES].reverse()
];
export const byQueueOrder = (
  a: { status: WordImageJobStatus },
  b: { status: WordImageJobStatus }
) => QUEUE_ORDER.indexOf(a.status) - QUEUE_ORDER.indexOf(b.status);
