import { ClockIcon, ZapIcon } from 'lucide-react';
import {
  OPENAI_BATCH_STATUS_META,
  WORD_IMAGE_JOB_STATUS_META,
  type ImageTransport,
  type OpenAiBatchStatus,
  type WordImageJobStatus
} from '~/agents/image_batch';
import { cn } from '~/lib/utils';
import type { ImageJobCounts } from './image_batch_filters';

const tag =
  'inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-px text-[11px] leading-4 font-medium';

export function TransportPill({
  transport,
  className
}: {
  transport: ImageTransport;
  className?: string;
}) {
  const instant = transport === 'instant';
  const Icon = instant ? ZapIcon : ClockIcon;
  return (
    <span
      title={
        instant
          ? 'Generated at once, 4 at a time, for about twice the price'
          : 'Generated in the background by the OpenAI Batch API, at half the price'
      }
      className={cn(tag, 'border-border text-muted-foreground', className)}
    >
      <Icon className="size-3" aria-hidden />
      {instant ? 'Instant' : 'OpenAI Batch · 50% off'}
    </span>
  );
}

/** Finished images go to their lessons by themselves. */
export function AutoApplyPill({ className }: { className?: string }) {
  return (
    <span
      title="Finished images are saved to their lessons without a review"
      className={cn(tag, 'border-border text-muted-foreground', className)}
    >
      Auto-apply
    </span>
  );
}

const STATUS_TONE = {
  staged: 'border-border text-muted-foreground',
  queued: 'border-border text-muted-foreground',
  submitted: 'border-blue-500/40 text-blue-700 dark:text-blue-400',
  processing: 'border-blue-500/40 text-blue-700 dark:text-blue-400',
  ready_for_review: 'border-amber-500/40 text-amber-700 dark:text-amber-300',
  applied: 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400',
  rejected: 'border-border text-muted-foreground',
  failed: 'border-destructive/40 text-destructive',
  cancelled: 'border-border text-muted-foreground'
} satisfies Record<WordImageJobStatus, string>;

type BadgeJob = {
  status: WordImageJobStatus;
  stuck?: boolean;
  auto_apply: boolean;
  error: string | null;
  reviewed_at: Date | string | null;
};

function badgeText({ status, stuck, auto_apply, error, reviewed_at }: BadgeJob) {
  if (stuck) {
    return { label: 'Stuck', hint: 'It takes longer than an image may: its function was stopped' };
  }
  if (status === 'applied' && auto_apply && reviewed_at === null) {
    return { label: 'Auto-applied', hint: 'Saved to the word without a review' };
  }
  // also when it no longer applies itself: its batch was cancelled, or its word is gone
  if (status === 'ready_for_review' && error !== null) {
    return { label: 'Needs review', hint: error };
  }
  return WORD_IMAGE_JOB_STATUS_META[status];
}

export function JobStatusBadge({ job }: { job: BadgeJob }) {
  const { label, hint } = badgeText(job);
  return (
    <span title={hint} className={cn(tag, STATUS_TONE[job.stuck ? 'failed' : job.status])}>
      {label}
    </span>
  );
}

const OPENAI_TONE = {
  submitting: STATUS_TONE.submitted,
  validating: STATUS_TONE.submitted,
  in_progress: STATUS_TONE.submitted,
  finalizing: STATUS_TONE.submitted,
  completed: STATUS_TONE.applied,
  failed: STATUS_TONE.failed,
  expired: STATUS_TONE.failed,
  cancelling: STATUS_TONE.cancelled,
  cancelled: STATUS_TONE.cancelled
} satisfies Record<OpenAiBatchStatus, string>;

export function OpenAiStatusBadge({ status }: { status: OpenAiBatchStatus }) {
  const { label, hint } = OPENAI_BATCH_STATUS_META[status];
  return (
    <span title={hint} className={cn(tag, OPENAI_TONE[status])}>
      {label}
    </span>
  );
}

/** The lesson of a word, by its letter. */
export function LessonBadge({ text, className }: { text: string; className?: string }) {
  return (
    <span
      title={`Lesson ${text}`}
      className={cn(
        'grid h-5 min-w-5 shrink-0 place-items-center rounded border border-border/70 bg-muted/60 px-1 text-xs leading-none text-foreground/80',
        className
      )}
    >
      {text}
    </span>
  );
}

/** Done on the left, then what is on its way, then what went nowhere. */
const BAR: readonly { status: WordImageJobStatus; fill: string }[] = [
  { status: 'applied', fill: 'bg-emerald-500' },
  { status: 'ready_for_review', fill: 'bg-amber-500' },
  { status: 'processing', fill: 'bg-blue-500' },
  { status: 'submitted', fill: 'bg-blue-500/60' },
  { status: 'queued', fill: 'bg-muted-foreground/40' },
  { status: 'staged', fill: 'bg-muted-foreground/30' },
  { status: 'failed', fill: 'bg-destructive' },
  { status: 'rejected', fill: 'bg-muted-foreground/50' },
  { status: 'cancelled', fill: 'bg-muted-foreground/20' }
];

/** Stacked bar of where every image stands, with a count per state below it. */
export function ImageBatchProgress({
  counts,
  compact = false
}: {
  counts: ImageJobCounts & { total: number };
  /** Only the bar (thinner), no count row */
  compact?: boolean;
}) {
  const total = Math.max(1, counts.total);
  const shown = BAR.filter(({ status }) => counts[status] > 0);
  const label = shown
    .map(({ status }) => `${counts[status]} ${WORD_IMAGE_JOB_STATUS_META[status].label}`)
    .join(', ');
  return (
    <div className="flex flex-col gap-1.5">
      <div
        className={cn('flex overflow-hidden rounded-full bg-muted', compact ? 'h-1.5' : 'h-2')}
        role="img"
        aria-label={`${counts.total} images: ${label}`}
      >
        {shown.map(({ status, fill }) => (
          <span
            key={status}
            title={`${WORD_IMAGE_JOB_STATUS_META[status].label}: ${counts[status]}`}
            style={{ width: `${(counts[status] / total) * 100}%` }}
            className={cn('h-full', fill)}
          />
        ))}
      </div>
      {compact ? null : (
        <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
          {shown.map(({ status }) => (
            <span key={status} title={WORD_IMAGE_JOB_STATUS_META[status].hint}>
              <span className="font-medium text-foreground">{counts[status]}</span>{' '}
              {WORD_IMAGE_JOB_STATUS_META[status].label.toLowerCase()}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}
