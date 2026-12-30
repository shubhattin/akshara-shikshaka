import { useState } from 'react';
import { ClockIcon, TriangleAlertIcon, ZapIcon } from 'lucide-react';
import { IMAGE_INSTANT_COST_WARNING, type ImageTransport } from '~/agents/image_batch';
import { Button } from '~/components/ui/button';
import { Spinner } from '~/components/ui/spinner';
import { cn } from '~/lib/utils';
import { canRetry, canRetryUncertain, estimateLabel, isActiveStatus } from './image_batch_filters';
import type { ImageJob } from './image_batch_queries';
import { JobStatusBadge, LessonBadge, TransportPill } from './ImageJobBadges';
import { RegenerateMenu } from './ImageJobGrid';
import { UncertainRetryDialog } from './UncertainRetryDialog';
import type { ImageJobActions } from './use_image_job_actions';

/**
 * Send several failed (or cancelled) images again, the cheap way or at once. Those OpenAI may have
 * already are kept apart, and only sent after a warning.
 */
export function RetryBar({
  label,
  jobs,
  pending,
  onRetry
}: {
  /** What pressing does with this many images: "Retry 3 failed" */
  label: (count: number) => string;
  jobs: readonly ImageJob[];
  /** The retry on its way, if any */
  pending: ImageTransport | null;
  onRetry: (
    jobIds: number[],
    transport: ImageTransport,
    /** The admin accepts that these may be paid for twice */
    allowUncertain?: boolean
  ) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const ids = jobs.filter(canRetry).map((job) => job.id);
  const uncertainIds = jobs.filter(canRetryUncertain).map((job) => job.id);
  if (ids.length + uncertainIds.length === 0) return null;
  const icon = (transport: ImageTransport) => {
    if (pending === transport) return <Spinner className="size-3.5" />;
    return transport === 'instant' ? <ZapIcon /> : <ClockIcon />;
  };
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {ids.length > 0 ? (
        <>
          <Button
            size="sm"
            variant="outline"
            disabled={pending !== null}
            title={`About ${estimateLabel(ids.length, 'openai_batch')}`}
            onClick={() => onRetry(ids, 'openai_batch')}
          >
            {icon('openai_batch')}
            <span className="tabular-nums">{label(ids.length)} (OpenAI Batch)</span>
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="text-muted-foreground"
            disabled={pending !== null}
            title={`About ${estimateLabel(ids.length, 'instant')}. ${IMAGE_INSTANT_COST_WARNING}`}
            onClick={() => onRetry(ids, 'instant')}
          >
            {icon('instant')}
            <span className="tabular-nums">{label(ids.length)} (Instant · 2×)</span>
          </Button>
        </>
      ) : null}
      {uncertainIds.length > 0 ? (
        <Button
          size="sm"
          variant="outline"
          className="border-amber-500/60 text-amber-700 dark:border-amber-500/60 dark:text-amber-300"
          disabled={pending !== null}
          title="OpenAI may be making these already"
          onClick={() => setConfirming(true)}
        >
          <TriangleAlertIcon />
          <span className="tabular-nums">Retry {uncertainIds.length} uncertain…</span>
        </Button>
      ) : null}
      <UncertainRetryDialog
        open={confirming}
        count={uncertainIds.length}
        actionLabel="Retry anyway (OpenAI Batch)"
        onConfirm={() => {
          setConfirming(false);
          onRetry(uncertainIds, 'openai_batch', true);
        }}
        onClose={() => setConfirming(false)}
      />
    </div>
  );
}

function ImageJobRow({
  job,
  actions,
  onOpen
}: {
  job: ImageJob;
  actions: ImageJobActions;
  onOpen: () => void;
}) {
  const active = isActiveStatus(job.status) && !job.stuck;
  const working = active && job.status === 'processing';
  return (
    <li className="flex items-center gap-3 rounded-lg border border-border/60 px-3 py-2 [contain-intrinsic-size:auto_3.5rem] [content-visibility:auto]">
      {job.lesson_text ? <LessonBadge text={job.lesson_text} /> : null}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-sm font-medium">{job.word_snapshot}</span>
          <span className="min-w-0 truncate text-xs text-muted-foreground">
            {job.text_en_snapshot}
          </span>
        </p>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <JobStatusBadge job={job} />
          {active ? <TransportPill transport={job.transport} /> : null}
          {working ? (
            <Spinner className="size-3 text-blue-600 dark:text-blue-400" aria-label="Generating" />
          ) : null}
          {job.attempts > 1 ? <span>attempt {job.attempts}</span> : null}
          {job.word_id === null ? <span>the word was deleted</span> : null}
        </p>
        {job.error ? (
          <p
            className={cn(
              'text-xs break-words',
              job.status === 'failed' ? 'text-destructive' : 'text-muted-foreground'
            )}
          >
            {job.error}
          </p>
        ) : null}
      </div>
      {active ? null : <RegenerateMenu job={job} actions={actions} onEditPrompt={onOpen} />}
    </li>
  );
}

/** Images without a picture to show: on their way, failed, rejected or cancelled. */
export function ImageJobRows({
  label,
  jobs,
  actions,
  onOpen
}: {
  label: string;
  jobs: readonly ImageJob[];
  actions: ImageJobActions;
  onOpen: (jobId: number) => void;
}) {
  return (
    <ul aria-label={label} className="flex flex-col gap-1">
      {jobs.map((job) => (
        <ImageJobRow key={job.id} job={job} actions={actions} onOpen={() => onOpen(job.id)} />
      ))}
    </ul>
  );
}
