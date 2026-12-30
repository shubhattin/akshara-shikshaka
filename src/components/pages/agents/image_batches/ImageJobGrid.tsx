import { useState } from 'react';
import {
  CheckIcon,
  ClockIcon,
  PencilIcon,
  RotateCcwIcon,
  Undo2Icon,
  XIcon,
  ZapIcon
} from 'lucide-react';
import type { ImageTransport } from '~/agents/image_batch';
import { Button } from '~/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '~/components/ui/dropdown-menu';
import { Spinner } from '~/components/ui/spinner';
import { Notice } from '../word/review_controls';
import { ConfirmDialog } from '../word_batches/ConfirmDialog';
import {
  canRegenerate,
  isReused,
  isUncertainSubmission,
  wasReplacedSince
} from './image_batch_filters';
import type { ImageJob } from './image_batch_queries';
import { JobStatusBadge, LessonBadge } from './ImageJobBadges';
import { SurfaceFrame, WordImage, type Surface } from './ImageSurface';
import { UncertainRetryDialog } from './UncertainRetryDialog';
import type { ImageJobActions } from './use_image_job_actions';

/**
 * Make the image again, one way or the other, or change its prompt first. Asks before one is sent
 * again that OpenAI may have already.
 */
export function RegenerateMenu({
  job,
  actions,
  onEditPrompt
}: {
  job: ImageJob;
  actions: ImageJobActions;
  onEditPrompt: () => void;
}) {
  const pending = actions.pendingOf(job.id);
  const [confirming, setConfirming] = useState<ImageTransport | null>(null);
  const regenerate = (transport: ImageTransport) => {
    if (isUncertainSubmission(job)) setConfirming(transport);
    else actions.regenerate(job.id, { transport });
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={pending !== undefined || !canRegenerate(job)}
          render={
            <Button
              size="icon-sm"
              variant="outline"
              aria-label={`Regenerate the image of ${job.word_snapshot}`}
              title="Regenerate"
            />
          }
        >
          {pending === 'regenerate' ? <Spinner className="size-3.5" /> : <RotateCcwIcon />}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuItem onClick={() => regenerate('openai_batch')}>
            <ClockIcon />
            OpenAI Batch · 50% off
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => regenerate('instant')}>
            <ZapIcon />
            Instant · 2× the price
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={onEditPrompt}>
            <PencilIcon />
            Edit the prompt first…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <UncertainRetryDialog
        open={confirming !== null}
        count={1}
        actionLabel="Regenerate anyway"
        onConfirm={() => {
          if (confirming) actions.regenerate(job.id, { transport: confirming });
          setConfirming(null);
        }}
        onClose={() => setConfirming(null)}
      />
    </>
  );
}

function CardActions({
  job,
  actions,
  onOpen,
  onRevert
}: {
  job: ImageJob;
  actions: ImageJobActions;
  onOpen: () => void;
  onRevert: () => void;
}) {
  const pending = actions.pendingOf(job.id);
  const busy = pending !== undefined || actions.bulk !== null;
  const rejectIcon = pending === 'reject' ? <Spinner className="size-3.5" /> : null;
  return (
    <div className="flex items-center gap-1.5">
      {job.status === 'ready_for_review' ? (
        <>
          <Button
            size="sm"
            className="flex-1"
            disabled={busy || job.word_id === null}
            onClick={() => actions.approve(job.id)}
          >
            {pending === 'approve' ? <Spinner className="size-3.5" /> : <CheckIcon />}
            Approve
          </Button>
          <Button
            size="icon-sm"
            variant="outline"
            className="text-destructive hover:text-destructive"
            aria-label={`Reject the image of ${job.word_snapshot}`}
            title="Reject"
            disabled={busy}
            onClick={() => actions.reject(job)}
          >
            {rejectIcon ?? <XIcon />}
          </Button>
        </>
      ) : (
        <Button size="sm" variant="outline" className="flex-1" disabled={busy} onClick={onRevert}>
          {rejectIcon ?? <Undo2Icon />}
          Revert
        </Button>
      )}
      <RegenerateMenu job={job} actions={actions} onEditPrompt={onOpen} />
    </div>
  );
}

function ImageJobCard({
  job,
  surface,
  actions,
  onOpen,
  onRevert
}: {
  job: ImageJob;
  surface: Surface;
  actions: ImageJobActions;
  onOpen: () => void;
  onRevert: () => void;
}) {
  return (
    <li className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border/60 bg-card/40 transition-colors [contain-intrinsic-size:auto_20rem] [content-visibility:auto] hover:border-border">
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Review the image of ${job.word_snapshot}`}
        className="group/image relative cursor-pointer border-b border-border/60 outline-none focus-visible:ring-3 focus-visible:ring-ring/60 focus-visible:ring-inset"
      >
        <SurfaceFrame surface={surface} className="aspect-square w-full">
          {job.image_s3_key ? (
            <WordImage
              s3Key={job.image_s3_key}
              alt={`${job.word_snapshot}: ${job.text_en_snapshot}`}
              className="p-2 transition-transform duration-200 group-hover/image:scale-[1.03] motion-reduce:transition-none"
            />
          ) : (
            <span className="text-xs opacity-70">No image</span>
          )}
        </SurfaceFrame>
      </button>
      <div className="flex flex-1 flex-col gap-2 p-2.5">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-base leading-snug font-semibold" title={job.word_snapshot}>
              {job.word_snapshot}
            </h3>
            <p className="line-clamp-2 text-xs text-muted-foreground" title={job.text_en_snapshot}>
              {job.text_en_snapshot}
            </p>
          </div>
          {job.lesson_text ? <LessonBadge text={job.lesson_text} /> : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
          <JobStatusBadge job={job} />
          {isReused(job) ? (
            <span title="Copied from the same word elsewhere">Reused · $0</span>
          ) : null}
          {wasReplacedSince(job) ? <span>Word has another image now</span> : null}
        </div>
        {job.status === 'ready_for_review' && job.error ? <Notice>{job.error}</Notice> : null}
        <div className="mt-auto">
          <CardActions job={job} actions={actions} onOpen={onOpen} onRevert={onRevert} />
        </div>
      </div>
    </li>
  );
}

/** What taking an applied image back does to its word. */
export function revertOutcome(job: ImageJob) {
  if (wasReplacedSince(job)) return 'The word has another image by now, which stays.';
  return job.replaced_image_s3_key
    ? 'The word gets back the image it had before.'
    : 'The word is left without an image.';
}

/** A gallery of images, to review or to look over after they were applied. */
export function ImageJobGrid({
  jobs,
  surface,
  actions,
  onOpen
}: {
  jobs: readonly ImageJob[];
  surface: Surface;
  actions: ImageJobActions;
  onOpen: (jobId: number) => void;
}) {
  const [reverting, setReverting] = useState<ImageJob | null>(null);
  return (
    <>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
        {jobs.map((job) => (
          <ImageJobCard
            key={job.id}
            job={job}
            surface={surface}
            actions={actions}
            onOpen={() => onOpen(job.id)}
            onRevert={() => setReverting(job)}
          />
        ))}
      </ul>
      <ConfirmDialog
        open={reverting !== null}
        title={`Take back the image of ${reverting?.word_snapshot ?? 'this word'}?`}
        description={reverting ? revertOutcome(reverting) : ''}
        cancelLabel="Keep image"
        actionLabel="Revert image"
        destructive
        onConfirm={() => {
          if (reverting) actions.reject(reverting);
          setReverting(null);
        }}
        onClose={() => setReverting(null)}
      />
    </>
  );
}
