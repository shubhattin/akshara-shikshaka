import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject
} from 'react';
import { Link } from '@tanstack/react-router';
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  ExternalLinkIcon,
  Undo2Icon,
  XIcon,
  ZapIcon
} from 'lucide-react';
import {
  IMAGE_INSTANT_COST_WARNING,
  WORD_IMAGE_JOB_STATUS_META,
  type ImageTransport,
  type WordImageJobStatus
} from '~/agents/image_batch';
import { Button } from '~/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '~/components/ui/dialog';
import { Label } from '~/components/ui/label';
import { Spinner } from '~/components/ui/spinner';
import { Textarea } from '~/components/ui/textarea';
import { KeyHint } from '../review/KeyHint';
import { Notice } from '../word/review_controls';
import { escapeAction, isTypingTarget, ownsArrowKeys } from '../word_batches/word_review_keys';
import {
  canRegenerate,
  comparisonOf,
  formatImageCost,
  isActiveStatus,
  isReused,
  isUncertainSubmission,
  wasReplacedSince
} from './image_batch_filters';
import type { ImageJob } from './image_batch_queries';
import {
  neighbourOf,
  nextAlike,
  resolveImageReviewKey,
  type ImageReviewSession
} from './image_review';
import { JobStatusBadge, LessonBadge, TransportPill } from './ImageJobBadges';
import { revertOutcome } from './ImageJobGrid';
import { SurfaceFrame, SurfaceToggle, WordImage, type Surface } from './ImageSurface';
import { UncertainRetryDialog } from './UncertainRetryDialog';
import type { ImageJobActions } from './use_image_job_actions';

const PROMPT_MAX = 8000;

/** What can be done with the image on show right now. */
function reviewState(job: ImageJob | undefined, actions: ImageJobActions) {
  const pending = job && actions.pendingOf(job.id);
  const free = job !== undefined && pending === undefined && actions.bulk === null;
  const ready = job?.status === 'ready_for_review';
  return {
    pending,
    canApprove: free && ready && job.word_id !== null,
    canReject: free && (ready || job.status === 'applied'),
    canRegenerate: free && canRegenerate(job)
  };
}
type ReviewState = ReturnType<typeof reviewState>;

function ReviewHeader({
  job,
  session,
  surface,
  onSurfaceChange,
  onStep
}: {
  job: ImageJob;
  session: ImageReviewSession;
  surface: Surface;
  onSurfaceChange: (surface: Surface) => void;
  onStep: (jobId: number) => void;
}) {
  const prevId = neighbourOf(session, -1);
  const nextId = neighbourOf(session, 1);
  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-border/70 py-2.5 pr-12 pl-3">
      <div className="flex items-center gap-0.5 text-xs text-muted-foreground">
        <Button
          size="sm"
          variant="ghost"
          className="px-1.5"
          disabled={prevId === null}
          onClick={() => prevId !== null && onStep(prevId)}
          aria-label="Previous image (K)"
          title="Previous image"
        >
          <ChevronLeftIcon />
          <KeyHint className="ml-0 max-sm:hidden">K</KeyHint>
        </Button>
        <span className="min-w-14 text-center tabular-nums">
          <span className="font-medium text-foreground">{session.jobIds.indexOf(job.id) + 1}</span>{' '}
          / {session.jobIds.length}
        </span>
        <Button
          size="sm"
          variant="ghost"
          className="px-1.5"
          disabled={nextId === null}
          onClick={() => nextId !== null && onStep(nextId)}
          aria-label="Next image (J)"
          title="Next image"
        >
          <KeyHint className="ml-0 max-sm:hidden">J</KeyHint>
          <ChevronRightIcon />
        </Button>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <DialogTitle className="truncate text-xl leading-tight font-semibold">
          <span className="sr-only">Image of </span>
          {job.word_snapshot}
        </DialogTitle>
        <p className="truncate text-xs text-muted-foreground" title={job.text_en_snapshot}>
          {job.text_en_snapshot}
        </p>
      </div>
      <SurfaceToggle surface={surface} onChange={onSurfaceChange} />
    </header>
  );
}

function LabelledImage({
  label,
  s3Key,
  alt,
  surface
}: {
  label: string;
  s3Key: string;
  alt: string;
  surface: Surface;
}) {
  return (
    <figure className="flex min-w-0 flex-1 flex-col gap-1">
      <SurfaceFrame
        surface={surface}
        className="aspect-square w-full rounded-lg border border-border/60"
      >
        <WordImage s3Key={s3Key} alt={alt} eager className="p-1" />
      </SurfaceFrame>
      <figcaption className="text-center text-xs text-muted-foreground">{label}</figcaption>
    </figure>
  );
}

/** Where a picture would be: why there is none. */
function NoImage({ job }: { job: ImageJob }) {
  const working = isActiveStatus(job.status) && !job.stuck;
  return (
    <div
      className="flex max-w-60 flex-col items-center gap-2 p-4 text-center text-sm"
      role="status"
    >
      {working ? <Spinner className="size-5 opacity-70" /> : null}
      <span className="font-medium">{WORD_IMAGE_JOB_STATUS_META[job.status].label}</span>
      <span className="text-xs opacity-75">{WORD_IMAGE_JOB_STATUS_META[job.status].hint}</span>
    </div>
  );
}

function ImagePane({ job, surface }: { job: ImageJob; surface: Surface }) {
  const comparison = job.image_s3_key ? comparisonOf(job) : null;
  return (
    <div className="flex flex-col gap-3">
      <SurfaceFrame
        surface={surface}
        className="mx-auto aspect-square w-full max-w-md rounded-xl border border-border/60"
      >
        {job.image_s3_key ? (
          <WordImage
            // another picture never shows through while it loads
            key={job.image_s3_key}
            s3Key={job.image_s3_key}
            alt={`${job.word_snapshot}: ${job.text_en_snapshot}`}
            eager
            className="p-3"
          />
        ) : (
          <NoImage job={job} />
        )}
      </SurfaceFrame>
      {comparison && job.image_s3_key ? (
        <div className="mx-auto flex w-full max-w-72 gap-2">
          <LabelledImage
            label={comparison.label}
            s3Key={comparison.s3_key}
            alt={`${comparison.label} image of ${job.word_snapshot}`}
            surface={surface}
          />
          <LabelledImage
            label={comparison.ownLabel}
            s3Key={job.image_s3_key}
            alt={`${comparison.ownLabel} image of ${job.word_snapshot}`}
            surface={surface}
          />
        </div>
      ) : null}
    </div>
  );
}

function JobFacts({ job }: { job: ImageJob }) {
  const { lesson_id: lessonId, lesson_text: lessonText } = job;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
        <JobStatusBadge job={job} />
        {isReused(job) ? (
          <span title="Copied from the same word elsewhere">Reused · $0</span>
        ) : (
          <TransportPill transport={job.transport} />
        )}
        {job.cost > 0 ? <span>{formatImageCost(job.cost)}</span> : null}
        {lessonId !== null && lessonText !== null ? (
          <Link
            to="/lessons/edit/$id"
            params={{ id: String(lessonId) }}
            target="_blank"
            title="Open the lesson in the editor"
            className="ml-auto inline-flex items-center gap-1.5 underline decoration-dotted underline-offset-2 hover:text-primary"
          >
            <LessonBadge text={lessonText} />
            Open lesson
            <ExternalLinkIcon className="size-3" aria-hidden />
          </Link>
        ) : null}
      </div>
      {job.error && job.status !== 'applied' ? <Notice>{job.error}</Notice> : null}
      {job.word_id === null ? (
        <Notice>The word was deleted, so this image cannot be applied to it.</Notice>
      ) : null}
      {wasReplacedSince(job) ? <Notice>The word has another image by now.</Notice> : null}
    </div>
  );
}

function PromptEditor({
  job,
  inputRef,
  draft,
  state,
  onDraftChange,
  onRegenerate
}: {
  job: ImageJob;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  draft: string | undefined;
  state: ReviewState;
  /** Undefined takes the edits back */
  onDraftChange: (draft: string | undefined) => void;
  onRegenerate: (transport: ImageTransport) => void;
}) {
  const id = useId();
  const prompt = draft ?? job.prompt_snapshot;
  const edited = prompt.trim() !== job.prompt_snapshot.trim();
  const blocked = !state.canRegenerate || prompt.trim() === '';
  const working = state.pending === 'regenerate';
  return (
    <section className="flex flex-col gap-2">
      <div className="flex h-6 items-center gap-1">
        <Label htmlFor={id}>Prompt</Label>
        <KeyHint>E</KeyHint>
        {edited ? (
          <Button
            size="xs"
            variant="ghost"
            className="ml-auto text-muted-foreground"
            onClick={() => onDraftChange(undefined)}
          >
            <Undo2Icon />
            Undo edits
          </Button>
        ) : null}
      </div>
      <Textarea
        ref={inputRef}
        id={id}
        value={prompt}
        onChange={(event) => onDraftChange(event.currentTarget.value)}
        maxLength={PROMPT_MAX}
        rows={8}
        className="field-sizing-fixed max-h-72 min-h-32 text-xs leading-relaxed"
      />
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          disabled={blocked}
          onClick={() => onRegenerate('openai_batch')}
        >
          {working ? <Spinner className="size-3.5" /> : <ClockIcon />}
          Regenerate (OpenAI Batch · 50% off)
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={blocked}
          title={IMAGE_INSTANT_COST_WARNING}
          onClick={() => onRegenerate('instant')}
        >
          <ZapIcon />
          Regenerate now (Instant · 2×)
        </Button>
      </div>
      {job.status === 'applied' ? (
        <p className="text-xs text-pretty text-muted-foreground">
          The word keeps this image until the new one is ready.
        </p>
      ) : null}
    </section>
  );
}

function ReviewFooter({
  job,
  state,
  armed,
  more,
  onApprove,
  onReject,
  onDisarm,
  onClose
}: {
  job: ImageJob;
  state: ReviewState;
  /** The first press on Revert was made: the next one takes the image back */
  armed: boolean;
  more: boolean;
  onApprove: () => void;
  onReject: () => void;
  onDisarm: () => void;
  onClose: () => void;
}) {
  const ready = job.status === 'ready_for_review';
  const onWord = job.status === 'applied';
  const rejectIcon =
    state.pending === 'reject' ? (
      <Spinner className="size-3.5" />
    ) : onWord ? (
      <Undo2Icon />
    ) : (
      <XIcon />
    );
  return (
    <footer className="flex flex-wrap items-center gap-2 border-t border-border/70 bg-muted/30 px-4 py-3">
      <p aria-live="polite" className="min-w-0 flex-1 text-xs text-pretty text-muted-foreground">
        {armed ? `${revertOutcome(job)} Press X again to revert.` : null}
        {!armed && !more ? 'The last image of this round.' : null}
      </p>
      {armed ? (
        <Button size="sm" variant="outline" onClick={onDisarm}>
          Keep image
        </Button>
      ) : null}
      {ready || onWord ? (
        <Button
          size="sm"
          variant={armed ? 'destructive' : 'outline'}
          className={armed ? undefined : 'text-destructive hover:text-destructive'}
          disabled={!state.canReject}
          onClick={onReject}
        >
          {rejectIcon}
          {onWord ? 'Revert & reject' : 'Reject'}
          <KeyHint className={armed ? 'border-current/30 bg-transparent text-inherit' : undefined}>
            X
          </KeyHint>
        </Button>
      ) : (
        <Button size="sm" variant="outline" onClick={onClose}>
          Back to the batch
        </Button>
      )}
      {ready ? (
        <Button size="sm" disabled={!state.canApprove} onClick={onApprove}>
          {state.pending === 'approve' ? <Spinner className="size-3.5" /> : <CheckIcon />}
          {more ? 'Approve & Next' : 'Approve'}
          <KeyHint className="border-primary-foreground/30 bg-primary-foreground/15 text-inherit">
            A
          </KeyHint>
        </Button>
      ) : null}
    </footer>
  );
}

/** A control that disables itself drops the focus, and the shortcuts with it: keep it here. */
function useFocusKept(popupRef: RefObject<HTMLDivElement | null>, signature: string) {
  useEffect(() => {
    const popup = popupRef.current;
    const focused = document.activeElement;
    if (!popup || !focused) return;
    const lost =
      focused === document.body || (popup.contains(focused) && focused.matches(':disabled'));
    if (lost) popup.focus({ preventScroll: true });
  }, [popupRef, signature]);
}

/** The keyboard of the dialog, and what Escape does in it. */
function useReviewKeys(input: {
  popupRef: RefObject<HTMLDivElement | null>;
  promptRef: RefObject<HTMLTextAreaElement | null>;
  session: ImageReviewSession;
  state: ReviewState;
  armed: boolean;
  onStep: (jobId: number) => void;
  onApprove: () => void;
  onReject: () => void;
  onDisarm: () => void;
  onClose: () => void;
}) {
  const { popupRef, promptRef, session, state } = input;
  const prevId = neighbourOf(session, -1);
  const nextId = neighbourOf(session, 1);
  const handleKey = (event: KeyboardEvent, insideDialog: boolean) => {
    const action = resolveImageReviewKey({
      key: event.key,
      defaultPrevented: event.defaultPrevented,
      repeat: event.repeat,
      hasModifier: event.metaKey || event.ctrlKey || event.altKey,
      insideDialog,
      target: event.target instanceof HTMLElement ? event.target : null,
      ownsArrows: ownsArrowKeys(event.target),
      hasNext: nextId !== null,
      hasPrev: prevId !== null,
      canApprove: state.canApprove,
      canReject: state.canReject,
      canEdit: true
    });
    if (!action) return;
    // also keeps the E out of the field it moves to
    event.preventDefault();
    if (action === 'next' && nextId !== null) input.onStep(nextId);
    else if (action === 'prev' && prevId !== null) input.onStep(prevId);
    else if (action === 'approve') input.onApprove();
    else if (action === 'reject') input.onReject();
    else if (action === 'edit') promptRef.current?.focus();
  };
  // A press on a toast (Regenerate) leaves the focus on nothing once the toast is gone: keys
  // pressed then are still meant for the dialog.
  const handleStrayKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.target !== document.body) return;
    popupRef.current?.focus({ preventScroll: true });
    handleKey(event, true);
  });
  useEffect(() => {
    document.addEventListener('keydown', handleStrayKey);
    return () => document.removeEventListener('keydown', handleStrayKey);
  }, []);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) =>
    handleKey(
      event.nativeEvent,
      event.target instanceof Node && event.currentTarget.contains(event.target)
    );
  const onOpenChange: ComponentProps<typeof Dialog>['onOpenChange'] = (open, details) => {
    if (open) return;
    if (details.reason === 'escape-key') {
      const action = escapeAction({
        isTyping: isTypingTarget(details.event.target),
        handled: details.event.defaultPrevented,
        confirming: input.armed
      });
      if (action !== 'close') {
        details.cancel();
        if (action === 'leave_field') popupRef.current?.focus({ preventScroll: true });
        if (action === 'disarm') input.onDisarm();
        return;
      }
    }
    input.onClose();
  };
  return { onKeyDown, onOpenChange };
}

/**
 * Steps through the images of a batch by keyboard: J/K (or the arrows) move, A approves and goes on,
 * X rejects (or, pressed twice, takes an applied image back), E edits the prompt.
 */
export function ImageBatchReviewDialog({
  session,
  job,
  statusOf,
  actions,
  surface,
  onSurfaceChange,
  onStep,
  onClose
}: {
  session: ImageReviewSession;
  /** The image on show; gone when the batch no longer has it */
  job: ImageJob | undefined;
  statusOf: (jobId: number) => WordImageJobStatus | undefined;
  actions: ImageJobActions;
  surface: Surface;
  onSurfaceChange: (surface: Surface) => void;
  onStep: (jobId: number) => void;
  onClose: () => void;
}) {
  const popupRef = useRef<HTMLDivElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  /** Edited prompts by job, kept while stepping */
  const [drafts, setDrafts] = useState<ReadonlyMap<number, string>>(new Map());
  const [armedId, setArmedId] = useState<number | null>(null);
  /** How to make the image again, once the admin accepts that OpenAI may have it already */
  const [confirming, setConfirming] = useState<ImageTransport | null>(null);

  const state = reviewState(job, actions);
  const armed = job !== undefined && armedId === job.id && state.canReject;
  const setDraft = (jobId: number, draft: string | undefined) =>
    setDrafts((prev) => {
      const next = new Map(prev);
      if (draft === undefined) next.delete(jobId);
      else next.set(jobId, draft);
      return next;
    });

  const approve = () => {
    if (job && state.canApprove) actions.approve(job.id);
  };
  const reject = () => {
    if (!job || !state.canReject) return;
    if (job.status === 'applied' && !armed) {
      setArmedId(job.id);
      return;
    }
    setArmedId(null);
    actions.reject(job);
  };
  const sendRegenerate = (transport: ImageTransport) => {
    if (!job || !state.canRegenerate) return;
    // the edits stay until they are the job's prompt, so a failed request does not lose them
    actions.regenerate(job.id, {
      transport,
      prompt: drafts.get(job.id)?.trim() || undefined
    });
  };
  const regenerate = (transport: ImageTransport) => {
    if (job && isUncertainSubmission(job)) setConfirming(transport);
    else sendRegenerate(transport);
  };
  const step = (jobId: number) => {
    setArmedId(null);
    onStep(jobId);
  };
  const keys = useReviewKeys({
    popupRef,
    promptRef,
    session,
    state,
    armed,
    onStep: step,
    onApprove: approve,
    onReject: reject,
    onDisarm: () => setArmedId(null),
    onClose
  });
  useFocusKept(popupRef, JSON.stringify([session.jobId, job?.status, state.pending, armed]));

  return (
    <Dialog open onOpenChange={keys.onOpenChange}>
      <DialogContent
        ref={popupRef}
        initialFocus={popupRef}
        onKeyDown={keys.onKeyDown}
        className="flex h-[min(94dvh,52rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl"
      >
        {job ? (
          <>
            <ReviewHeader
              job={job}
              session={session}
              surface={surface}
              onSurfaceChange={onSurfaceChange}
              onStep={step}
            />
            <div
              // another image starts at the top
              key={job.id}
              className="grid min-h-0 flex-1 grid-cols-1 content-start gap-5 overflow-y-auto overscroll-contain px-4 py-4 md:grid-cols-[1.1fr_1fr]"
            >
              <ImagePane job={job} surface={surface} />
              <div className="flex min-w-0 flex-col gap-4">
                <JobFacts job={job} />
                <PromptEditor
                  job={job}
                  inputRef={promptRef}
                  draft={drafts.get(job.id)}
                  state={state}
                  onDraftChange={(draft) => setDraft(job.id, draft)}
                  onRegenerate={regenerate}
                />
              </div>
            </div>
            <ReviewFooter
              job={job}
              state={state}
              armed={armed}
              more={nextAlike(session, job.status, statusOf) !== null}
              onApprove={approve}
              onReject={reject}
              onDisarm={() => setArmedId(null)}
              onClose={onClose}
            />
            <UncertainRetryDialog
              open={confirming !== null}
              count={1}
              actionLabel="Regenerate anyway"
              onConfirm={() => {
                if (confirming) sendRegenerate(confirming);
                setConfirming(null);
              }}
              onClose={() => setConfirming(null)}
            />
          </>
        ) : (
          <div className="p-10 text-center text-sm text-muted-foreground">
            <DialogTitle className="sr-only">Image</DialogTitle>
            This image is no longer in the batch.
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
