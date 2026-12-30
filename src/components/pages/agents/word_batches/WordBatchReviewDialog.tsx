import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ComponentProps,
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  type SetStateAction
} from 'react';
import { Link } from '@tanstack/react-router';
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  ImagePlusIcon,
  Undo2Icon,
  XIcon
} from 'lucide-react';
import { AGENT_KIND_META } from '~/agents/agent_kinds';
import { coerceAgentModelId, type AgentModelId } from '~/agents/models';
import { WORD_BATCH_ITEM_STATUS_META } from '~/agents/word_batch';
import { Button } from '~/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '~/components/ui/dialog';
import { Label } from '~/components/ui/label';
import { Skeleton } from '~/components/ui/skeleton';
import { Spinner } from '~/components/ui/spinner';
import { Switch } from '~/components/ui/switch';
import { cn } from '~/lib/utils';
import { BatchStatusBadge } from '../batches/BatchStatusBadge';
import { KeyHint } from '../review/KeyHint';
import type { ApplyMode, ProposalRow, WordEdit, WordEdits } from '../word/proposal_words';
import { Badge, ProposalWordRow } from '../word/ProposalWordRow';
import { blockedReason, ModeChoice, Notice, PickButtons, wordCount } from '../word/review_controls';
import type { ImageDecision, ImageDecisions } from './coupled_image';
import { CoupledImageSlot } from './CoupledImageSlot';
import {
  useCoupledImageActions,
  type CoupledImageActions,
  type WordBatchActions
} from './use_word_batch_actions';
import { ConflictBadge, CostTag, RevisingBadge } from './WordItemBadges';
import type { WordBatchDetail, WordBatchItem, WordBatchProposal } from './word_batch_queries';
import {
  lessonListLabel,
  neighbourOf,
  nextToReview,
  plannedImages,
  reviewPlan,
  stillProposedIn,
  type WordReviewSession
} from './word_review';
import {
  escapeAction,
  isTypingTarget,
  ownsArrowKeys,
  resolveWordReviewKey
} from './word_review_keys';
import { useSteerLesson, WordSteerBar } from './WordSteerBar';

type ReviewDraft = {
  /** The proposal the edits were made on: a newer one starts afresh */
  toolCallId: string | null;
  edits: WordEdits;
  /** Left out: as the batch was set up */
  mode?: ApplyMode;
  reuse?: boolean;
  images?: ImageDecisions;
};

/** By batch item */
export type ReviewDrafts = Readonly<Record<number, ReviewDraft>>;

type BatchConfig = WordBatchDetail['batch']['word_config'];

/** The proposal on show with the admin's edits, and what accepting it does. */
function useLessonReview(input: {
  row: WordBatchProposal | undefined;
  config: BatchConfig;
  drafts: ReviewDrafts;
  onDraftsChange: Dispatch<SetStateAction<ReviewDrafts>>;
}) {
  const { row, config, drafts, onDraftsChange } = input;
  if (!row) return null;
  const toolCallId = row.tool_call_id;
  const draftIn = (all: ReviewDrafts): ReviewDraft => {
    const draft = all[row.id];
    return draft?.toolCallId === toolCallId ? draft : { toolCallId, edits: {} };
  };
  const change = (patch: (draft: ReviewDraft) => Partial<ReviewDraft>) =>
    onDraftsChange((all) => {
      const draft = draftIn(all);
      return { ...all, [row.id]: { ...draft, ...patch(draft) } };
    });
  const draft = draftIn(drafts);
  const reuse = draft.reuse ?? config.reuse_cross_lesson_media;
  const review = reviewPlan(row, draft.mode ?? config.apply_mode, draft.edits, {
    reuse,
    decisions: draft.images
  });
  return {
    row,
    review,
    reuse,
    setMode: (mode: ApplyMode) => change(() => ({ mode })),
    setReuse: (reuse: boolean) => change(() => ({ reuse })),
    editRow: (index: number, edit: WordEdit) =>
      change(({ edits }) => ({ edits: { ...edits, [index]: { ...edits[index], ...edit } } })),
    decideImage: (jobId: number, decision: ImageDecision) =>
      change(({ images }) => ({ images: { ...images, [jobId]: decision } })),
    pickRows: (isPicked: (row: ProposalRow) => boolean) =>
      change(({ edits }) => ({
        edits: Object.fromEntries(
          review.rows.map((word) => [word.index, { ...edits[word.index], picked: isPicked(word) }])
        )
      }))
  };
}

/** The drafts without what was decided about one picture. */
const forgetImage = (drafts: ReviewDrafts, jobId: number): ReviewDrafts =>
  Object.fromEntries(
    Object.entries(drafts).map(([itemId, draft]) => [
      itemId,
      draft.images?.[jobId] ? { ...draft, images: { ...draft.images, [jobId]: {} } } : draft
    ])
  );

type LessonReview = NonNullable<ReturnType<typeof useLessonReview>>;

/** Why accepting waits for a second press, if it does. */
function confirmLabel({ review }: LessonReview, conflict: boolean): string | null {
  const removed = review.plan.removed.length;
  if (conflict) {
    return removed > 0
      ? `Remove ${wordCount(removed)}, save on latest revision`
      : 'Accept against latest revision';
  }
  return removed > 0 ? `Remove ${wordCount(removed)} and save` : null;
}

function ReviewHeader({
  item,
  row,
  position,
  total,
  prevId,
  nextId,
  onStep
}: {
  item: WordBatchItem;
  row: WordBatchProposal | undefined;
  position: number;
  total: number;
  prevId: number | null;
  nextId: number | null;
  onStep: (itemId: number) => void;
}) {
  const words = row?.existing_words.length ?? item.existing_word_count;
  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-border/70 py-2.5 pr-12 pl-3">
      <div className="flex items-center gap-0.5 text-xs text-muted-foreground">
        <Button
          size="sm"
          variant="ghost"
          className="px-1.5"
          disabled={prevId === null}
          onClick={() => prevId !== null && onStep(prevId)}
          aria-label="Previous lesson (K)"
          title="Previous lesson"
        >
          <ChevronLeftIcon />
          <KeyHint className="ml-0 max-sm:hidden">K</KeyHint>
        </Button>
        <span className="min-w-14 text-center tabular-nums">
          <span className="font-medium text-foreground">{position}</span> / {total}
        </span>
        <Button
          size="sm"
          variant="ghost"
          className="px-1.5"
          disabled={nextId === null}
          onClick={() => nextId !== null && onStep(nextId)}
          aria-label="Next lesson (J)"
          title="Next lesson"
        >
          <KeyHint className="ml-0 max-sm:hidden">J</KeyHint>
          <ChevronRightIcon />
        </Button>
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <DialogTitle className="text-3xl leading-tight font-semibold">
          <span className="sr-only">Words for </span>
          {item.text}
        </DialogTitle>
        <div className="flex min-w-0 flex-col text-xs text-muted-foreground">
          <span className="truncate">{item.category ?? 'Uncategorized'}</span>
          <Link
            to="/lessons/edit/$id"
            params={{ id: String(item.text_lesson_id) }}
            target="_blank"
            title="Open the lesson in the editor"
            className="inline-flex items-center gap-1 underline decoration-dotted underline-offset-2 hover:text-primary"
          >
            {words > 0 ? `${wordCount(words)} in the lesson` : 'No words in the lesson'}
            <ExternalLinkIcon className="size-3" aria-hidden />
          </Link>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {item.chat_streaming ? <RevisingBadge /> : null}
        {item.revision_conflict ? <ConflictBadge /> : null}
        {item.status === 'proposed' ? null : (
          <BatchStatusBadge
            status={item.status}
            stuck={item.stuck}
            meta={WORD_BATCH_ITEM_STATUS_META}
          />
        )}
        <CostTag toolCallId={item.tool_call_id} cost={item.cost} />
      </div>
    </header>
  );
}

/** The words the lesson has now; edited since the run, they come with a warning. */
function LessonWordsNow({ row, conflict }: { row: WordBatchProposal; conflict: boolean }) {
  const words = row.existing_words.map(({ word, text_en }) => `${word} (${text_en})`).join(', ');
  if (conflict) {
    return (
      <Notice>
        This lesson was edited since the run started.{' '}
        {words ? <>It now has {words}.</> : 'It has no words now.'} Compare, then accept against the
        latest revision.
      </Notice>
    );
  }
  if (!words) return null;
  return (
    <p className="text-xs text-muted-foreground">
      <span className="font-medium text-foreground">In the lesson now:</span> {words}
    </p>
  );
}

function ProposedWords({
  lesson,
  conflict,
  disabled,
  images,
  isWaiting
}: {
  lesson: LessonReview;
  conflict: boolean;
  disabled: boolean;
  images: {
    /** Left out for a batch without pictures, until the admin asks for them */
    shown: boolean;
    onShow: () => void;
    actions: CoupledImageActions;
  };
  isWaiting: (itemId: number) => boolean;
}) {
  const { row, review, reuse } = lesson;
  const { proposal } = row;
  return (
    <>
      {proposal.summary ? <p className="text-sm text-foreground/90">{proposal.summary}</p> : null}
      <LessonWordsNow row={row} conflict={conflict} />
      {proposal.warnings.map((warning) => (
        <Notice key={warning}>{warning}</Notice>
      ))}
      <div className="flex flex-wrap items-center gap-1">
        <div className="min-w-0 flex-1">
          <PickButtons rows={review.rows} disabled={disabled} onPick={lesson.pickRows} />
        </div>
        {images.shown ? null : (
          <Button
            size="xs"
            variant="ghost"
            className="text-muted-foreground"
            title="Show image controls beside the words"
            onClick={images.onShow}
          >
            <ImagePlusIcon />
            Add images
          </Button>
        )}
      </div>
      <ul aria-label="Proposed words" className="flex flex-col gap-1.5">
        {review.rows.map((word) => {
          const proposed = proposal.words[word.index];
          const slot = images.shown ? review.slots[word.index] : undefined;
          const also = proposed && !word.wordEdited ? stillProposedIn(proposed, isWaiting) : [];
          return (
            <ProposalWordRow
              key={word.index}
              row={word}
              lessonText={row.lesson_text}
              scriptId={row.base_word_script_id}
              reuse={reuse}
              copies={review.mode === 'replace' || !word.in_lesson}
              disabled={disabled}
              onEdit={(edit) => lesson.editRow(word.index, edit)}
              imageSlot={
                slot && slot.kind !== 'hidden' ? (
                  <CoupledImageSlot
                    slot={slot}
                    itemId={row.id}
                    row={word}
                    disabled={disabled}
                    actions={images.actions}
                    onDecide={lesson.decideImage}
                  />
                ) : null
              }
              extraBadges={
                also.length > 0 ? (
                  <Badge title={`Still to review in this batch: ${lessonListLabel(also, 12)}`}>
                    Also proposed in: {lessonListLabel(also)}
                  </Badge>
                ) : null
              }
            />
          );
        })}
      </ul>
    </>
  );
}

/** The lesson was settled (here or elsewhere), or runs again. */
function SettledPanel({
  item,
  remaining,
  actions,
  onClose
}: {
  item: WordBatchItem;
  /** There are other lessons to review in this session */
  remaining: boolean;
  actions: WordBatchActions;
  onClose: () => void;
}) {
  const restorable = item.status === 'rejected' || item.status === 'superseded';
  return (
    <div className="flex flex-col items-center gap-3 py-14 text-center">
      <p className="text-sm text-muted-foreground" role="status">
        {WORD_BATCH_ITEM_STATUS_META[item.status].hint}.
        {remaining ? '' : ' Every lesson of this round is reviewed.'}
      </p>
      <div className="flex gap-2">
        {restorable ? (
          <Button
            size="sm"
            variant="outline"
            disabled={actions.pendingOf(item.id) !== undefined}
            onClick={() => actions.restore(item.id)}
          >
            {actions.pendingOf(item.id) ? <Spinner className="size-3.5" /> : <Undo2Icon />}
            Restore to review
          </Button>
        ) : null}
        {remaining ? null : (
          <Button size="sm" onClick={onClose}>
            Back to the batch
          </Button>
        )}
      </div>
    </div>
  );
}

/** How accepted words are saved: append or replace, and with other lessons' media. */
function SaveOptions({ lesson, disabled }: { lesson: LessonReview; disabled: boolean }) {
  const { row, review, reuse } = lesson;
  const written = review.rows.filter(
    (word) => word.picked && (review.mode === 'replace' || !word.in_lesson)
  );
  // for an edited word the server looks for media when it is saved
  const mayReuse = written.some((word) => word.reusable !== null || word.wordEdited);
  const lessonWords = row.existing_words.length;
  if (lessonWords === 0 && !mayReuse) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
      {lessonWords > 0 ? (
        <ModeChoice
          mode={review.mode}
          lessonWords={lessonWords}
          disabled={disabled}
          onChange={lesson.setMode}
        />
      ) : null}
      {mayReuse ? (
        <Label className="flex w-fit cursor-pointer items-center gap-2 text-xs font-medium">
          <Switch size="sm" checked={reuse} disabled={disabled} onCheckedChange={lesson.setReuse} />
          Reuse existing image/audio
        </Label>
      ) : null}
    </div>
  );
}

const acceptHint = 'border-primary-foreground/30 bg-primary-foreground/15 text-inherit';

function ReviewFooter({
  lesson,
  blocked,
  armed,
  confirm,
  pending,
  canReject,
  more,
  onAccept,
  onReject,
  onDisarm
}: {
  lesson: LessonReview;
  blocked: string | null;
  /** The first press was made: the next one saves */
  armed: boolean;
  /** What the second press does; null when one is enough */
  confirm: string | null;
  pending: ReturnType<WordBatchActions['pendingOf']>;
  canReject: boolean;
  more: boolean;
  onAccept: () => void;
  onReject: () => void;
  onDisarm: () => void;
}) {
  const { plan, mode } = lesson.review;
  const icon = pending === 'accept' ? <Spinner className="size-3.5" /> : <CheckIcon />;
  const saves = [wordCount(plan.count), plannedImages(lesson.review)].filter(Boolean).join(' · ');
  const verb = mode === 'replace' ? 'Replace' : 'Accept';
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p aria-live="polite" className="min-w-0 flex-1 text-xs text-muted-foreground tabular-nums">
        {blocked ??
          (armed
            ? `Removes ${plan.removed.join(', ') || 'nothing'}. Press again to save ${saves}.`
            : `Saves ${saves}`)}
      </p>
      {armed ? (
        <Button size="sm" variant="outline" onClick={onDisarm}>
          Cancel
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          className="text-destructive hover:text-destructive"
          disabled={!canReject}
          onClick={onReject}
        >
          {pending === 'reject' ? <Spinner className="size-3.5" /> : <XIcon />}
          Reject
          <KeyHint>R</KeyHint>
        </Button>
      )}
      <Button
        size="sm"
        variant={armed && plan.removed.length > 0 ? 'destructive' : 'default'}
        disabled={blocked !== null || pending !== undefined}
        onClick={onAccept}
      >
        {icon}
        {armed && confirm ? confirm : more ? `${verb} & Next` : verb}
        <KeyHint
          className={
            armed && plan.removed.length > 0
              ? 'border-current/30 bg-transparent text-inherit'
              : acceptHint
          }
        >
          A
        </KeyHint>
      </Button>
    </div>
  );
}

/** Why these words cannot be accepted right now, if so. */
function acceptBlocked(item: WordBatchItem, lesson: LessonReview, sending: boolean) {
  if (item.chat_streaming || sending) return 'Wait for the revised words, or go on.';
  if (item.tool_call_id !== lesson.row.tool_call_id) return 'Loading the newest words…';
  return blockedReason(lesson.review.plan);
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

type DialogProps = {
  batch: WordBatchDetail['batch'];
  session: WordReviewSession;
  onStep: (itemId: number) => void;
  onClose: () => void;
  itemOf: (itemId: number) => WordBatchItem | undefined;
  isWaiting: (itemId: number) => boolean;
  /** The proposal of the session's lesson, once downloaded */
  row: WordBatchProposal | undefined;
  actions: WordBatchActions;
  drafts: ReviewDrafts;
  onDraftsChange: Dispatch<SetStateAction<ReviewDrafts>>;
};

/** What can be done with the lesson on show right now. */
function lessonState(input: {
  item: WordBatchItem | undefined;
  lesson: LessonReview | null;
  pending: ReturnType<WordBatchActions['pendingOf']>;
  sending: boolean;
}) {
  const { item, lesson, pending, sending } = input;
  const waiting = item?.status === 'proposed';
  const revising = item?.chat_streaming === true || sending;
  const conflict = item?.revision_conflict === true;
  const blocked = item && lesson ? acceptBlocked(item, lesson, sending) : 'Loading…';
  const free = waiting && pending === undefined;
  return {
    waiting,
    revising,
    conflict,
    blocked,
    /** Fields and options are locked while it is saved or revised */
    locked: pending !== undefined || revising,
    canAccept: free && blocked === null,
    canReject: free && !revising,
    canSteer: waiting && !revising,
    confirm: lesson ? confirmLabel(lesson, conflict) : null
  };
}

/** Accept with, where it removes words or overrides a conflict, a second press to confirm. */
function useAccept(input: {
  lesson: LessonReview | null;
  state: ReturnType<typeof lessonState>;
  actions: WordBatchActions;
}) {
  const { lesson, state, actions } = input;
  const [armedKey, setArmedKey] = useState<string | null>(null);
  // the second press must be about the very save the first one was
  const saveKey = lesson
    ? JSON.stringify([
        lesson.row.id,
        lesson.row.tool_call_id,
        lesson.row.current_revision,
        lesson.review.mode,
        lesson.review.words,
        lesson.review.plan.removed
      ])
    : null;
  const armed =
    state.confirm !== null && state.canAccept && armedKey !== null && armedKey === saveKey;
  const accept = () => {
    if (!state.canAccept || !lesson) return;
    if (state.confirm && !armed) {
      setArmedKey(saveKey);
      return;
    }
    setArmedKey(null);
    actions.accept(lesson.row, lesson.review, {
      reuseMedia: lesson.reuse,
      overrideRevision: state.conflict
    });
  };
  return { armed, accept, disarm: () => setArmedKey(null) };
}

/** The keyboard of the dialog, and what Escape does in it. */
function useReviewKeys(input: {
  popupRef: RefObject<HTMLDivElement | null>;
  steerRef: RefObject<HTMLInputElement | null>;
  state: ReturnType<typeof lessonState>;
  saving: ReturnType<typeof useAccept>;
  prevId: number | null;
  nextId: number | null;
  onStep: (itemId: number) => void;
  onReject: () => void;
  onClose: () => void;
}) {
  const { popupRef, steerRef, state, saving, prevId, nextId, onStep, onReject, onClose } = input;
  const handleKey = (event: KeyboardEvent, insideDialog: boolean) => {
    const action = resolveWordReviewKey({
      key: event.key,
      defaultPrevented: event.defaultPrevented,
      repeat: event.repeat,
      hasModifier: event.metaKey || event.ctrlKey || event.altKey,
      insideDialog,
      isTyping: isTypingTarget(event.target),
      ownsArrows: ownsArrowKeys(event.target),
      hasNext: nextId !== null,
      hasPrev: prevId !== null,
      canAccept: state.canAccept,
      canReject: state.canReject,
      canSteer: state.canSteer
    });
    if (!action) return;
    // also keeps the F out of the field it moves to
    event.preventDefault();
    if (action === 'next' && nextId !== null) onStep(nextId);
    else if (action === 'prev' && prevId !== null) onStep(prevId);
    else if (action === 'accept') saving.accept();
    else if (action === 'reject') onReject();
    else if (action === 'steer') steerRef.current?.focus();
  };
  // A press on a toast (Undo) leaves the focus on nothing once the toast is gone: keys pressed then
  // are still meant for the dialog.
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
        confirming: saving.armed
      });
      if (action !== 'close') {
        details.cancel();
        if (action === 'leave_field') popupRef.current?.focus({ preventScroll: true });
        if (action === 'disarm') saving.disarm();
        return;
      }
    }
    onClose();
  };
  return { onKeyDown, onOpenChange };
}

/**
 * Steps through the lessons of a word batch by keyboard: J/K (or the arrows) move, A accepts the
 * picked words and goes on, R rejects, F asks the agent for changes.
 */
export function WordBatchReviewDialog({
  batch,
  session,
  onStep,
  onClose,
  itemOf,
  isWaiting,
  row,
  actions,
  drafts,
  onDraftsChange
}: DialogProps) {
  const popupRef = useRef<HTMLDivElement>(null);
  const steerRef = useRef<HTMLInputElement>(null);
  const { itemId, itemIds } = session;
  const item = itemOf(itemId);
  const [notes, setNotes] = useState<Readonly<Record<number, string>>>({});
  const [model, setModel] = useState<AgentModelId>(() =>
    coerceAgentModelId(batch.model, AGENT_KIND_META.word_creator.defaultModel)
  );
  const note = notes[itemId] ?? '';
  const setNote = (id: number, text: string) => setNotes((prev) => ({ ...prev, [id]: text }));
  const steer = useSteerLesson(batch.id, (id) => setNote(id, ''));
  const sending = steer.isSending(itemId);

  const lesson = useLessonReview({ row, config: batch.word_config, drafts, onDraftsChange });
  const imageActions = useCoupledImageActions(batch.id, (jobId) =>
    onDraftsChange((all) => forgetImage(all, jobId))
  );
  const [imagesAsked, setImagesAsked] = useState(false);
  const showImages =
    imagesAsked ||
    batch.word_config.image_mode === 'on_proposal' ||
    (row?.coupled_images.length ?? 0) > 0;
  const pending = actions.pendingOf(itemId);
  const state = lessonState({ item, lesson, pending, sending });
  const saving = useAccept({ lesson, state, actions });
  const reject = () => {
    if (state.canReject) actions.reject(itemId);
  };
  const prevId = neighbourOf(session, -1);
  const nextId = neighbourOf(session, 1);
  const more = nextToReview(session, isWaiting) !== null;
  const keys = useReviewKeys({
    popupRef,
    steerRef,
    state,
    saving,
    prevId,
    nextId,
    onStep,
    onReject: reject,
    onClose
  });
  useFocusKept(popupRef, JSON.stringify([itemId, item?.status, state.locked, saving.armed]));

  return (
    <Dialog open onOpenChange={keys.onOpenChange}>
      <DialogContent
        ref={popupRef}
        initialFocus={popupRef}
        onKeyDown={keys.onKeyDown}
        className={cn(
          'flex h-[min(94dvh,56rem)] flex-col gap-0 overflow-hidden p-0',
          showImages ? 'sm:max-w-4xl' : 'sm:max-w-3xl'
        )}
      >
        {item ? (
          <>
            <ReviewHeader
              item={item}
              row={row}
              position={itemIds.indexOf(itemId) + 1}
              total={itemIds.length}
              prevId={prevId}
              nextId={nextId}
              onStep={onStep}
            />
            <div
              // another lesson or proposal starts at the top, with its fields closed
              key={`${itemId}:${row?.tool_call_id}`}
              className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3"
            >
              {!state.waiting ? (
                <SettledPanel item={item} remaining={more} actions={actions} onClose={onClose} />
              ) : lesson ? (
                <ProposedWords
                  lesson={lesson}
                  conflict={state.conflict}
                  disabled={state.locked}
                  images={{
                    shown: showImages,
                    onShow: () => setImagesAsked(true),
                    actions: imageActions
                  }}
                  isWaiting={isWaiting}
                />
              ) : (
                Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-16 w-full" />)
              )}
            </div>
            {state.waiting && lesson ? (
              <footer className="flex flex-col gap-2.5 border-t border-border/70 bg-muted/30 px-4 py-3">
                <WordSteerBar
                  key={itemId}
                  item={item}
                  inputRef={steerRef}
                  text={note}
                  onTextChange={(text) => setNote(itemId, text)}
                  model={model}
                  onModelChange={setModel}
                  sending={sending}
                  onSend={() => steer.send({ item_id: itemId, text: note.trim(), model })}
                />
                <SaveOptions lesson={lesson} disabled={state.locked} />
                <ReviewFooter
                  lesson={lesson}
                  blocked={state.blocked}
                  armed={saving.armed}
                  confirm={state.confirm}
                  pending={pending}
                  canReject={state.canReject}
                  more={more}
                  onAccept={saving.accept}
                  onReject={reject}
                  onDisarm={saving.disarm}
                />
              </footer>
            ) : null}
          </>
        ) : (
          <div className="p-10 text-center text-sm text-muted-foreground">
            <DialogTitle className="sr-only">Lesson</DialogTitle>
            This lesson is no longer in the batch.
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
