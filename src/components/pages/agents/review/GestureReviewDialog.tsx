import { useCallback, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Provider as JotaiProvider } from 'jotai';
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  MessagesSquareIcon,
  SendIcon,
  SparklesIcon,
  TriangleAlertIcon,
  XIcon,
  ZapIcon
} from 'lucide-react';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import type { AppRouter } from '~/api/trpc_router';
import type { ProposedGesture } from '~/agents/gesture_creator/schemas';
import { GesturePreview, type InspectOptions } from '~/components/gesture/GesturePreview';
import Practice from '~/components/pages/practice/Practice';
import { Button } from '~/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '~/components/ui/dialog';
import { Input } from '~/components/ui/input';
import { Skeleton } from '~/components/ui/skeleton';
import { Spinner } from '~/components/ui/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '~/components/ui/tabs';
import { get_script_from_id } from '~/state/lang_list';
import type { Gesture } from '~/tools/stroke_data/types';
import type { inferRouterOutputs } from '@trpc/server';
import { invalidateBatch } from '../batches/batch_invalidate';
import { formatUsd } from '../batches/batch_format';
import { useGlyphBackground } from '../gesture/use_glyph_background';
import { GestureChats } from '../gesture_hub/GestureChats';
import { GestureHistory } from '../gesture_hub/GestureHistory';
import { AgentNotesEditor } from '../gesture_hub/GestureReview';
import { useRefreshGesture } from '../gesture_hub/use_refresh_gesture';
import type { ReviewSession } from './ReviewDialogContext';

type ReviewTab = 'review' | 'practice' | 'details';
type RouterOutputs = inferRouterOutputs<AppRouter>;
type ReviewData = RouterOutputs['agents']['gesture_review'];
type LatestProposal = NonNullable<ReviewData['latest_proposal']>;

const savedStrokesOf = (gestures: Gesture[]) =>
  [...gestures].sort((a, b) => a.index - b.index).filter((g) => g.points.length > 0);

function didGlyphChange(
  current: { font_family: string; font_size: number; text_center_offset: [number, number] },
  proposal: ProposedGesture
) {
  return (
    current.font_family !== proposal.font_family ||
    current.font_size !== proposal.font_size ||
    current.text_center_offset[0] !== proposal.text_center_offset[0] ||
    current.text_center_offset[1] !== proposal.text_center_offset[1]
  );
}

function isEditableTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function ProposalSourceTitle({
  latest,
  hasSaved
}: {
  latest: LatestProposal | null;
  hasSaved: boolean;
}) {
  if (!latest) return <span>{hasSaved ? 'Saved gesture' : 'No strokes yet'}</span>;
  if (latest.kind === 'chat') {
    const suffix = latest.batch_id ? ` · ${latest.batch_title || `Batch #${latest.batch_id}`}` : '';
    return <span>Latest Chat Proposal{suffix}</span>;
  }
  return (
    <>
      <span>Proposal · {latest.batch_title || `Batch #${latest.batch_id}`}</span>
      {latest.is_transfer ? (
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 px-1.5 py-px text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
          <ZapIcon className="size-3" />
          Transferred · $0.00
        </span>
      ) : (
        <span className="inline-flex items-center gap-1 rounded-full border border-primary/40 px-1.5 py-px text-[11px] font-medium text-primary">
          <SparklesIcon className="size-3" />
          LLM · {formatUsd(latest.cost)}
        </span>
      )}
    </>
  );
}

function ReviewHeader({
  gestureId,
  gesture,
  latest,
  savedCount,
  steeringActive,
  activeChatId,
  index,
  total,
  onOpenChat
}: {
  gestureId: number;
  gesture: ReviewData['gesture'] | undefined;
  latest: LatestProposal | null;
  savedCount: number;
  steeringActive: boolean;
  activeChatId: string | null;
  index: number;
  total: number;
  onOpenChat: (chatId: string) => void;
}) {
  const script = gesture
    ? (get_script_from_id(gesture.script_id) ?? String(gesture.script_id))
    : '';
  return (
    <DialogHeader className="flex flex-row items-center gap-3 border-b border-border/70 px-4 py-3 text-left">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted/40 text-2xl leading-none font-semibold">
        {gesture?.text ?? '…'}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <DialogTitle className="flex flex-wrap items-center gap-2 text-sm font-semibold">
          <ProposalSourceTitle latest={latest} hasSaved={savedCount > 0} />
          {steeringActive ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2 py-px text-[11px] font-medium text-primary">
              <Spinner className="size-3" />
              Replying…
            </span>
          ) : null}
        </DialogTitle>
        <p className="truncate text-xs text-muted-foreground">
          {gesture ? `${script} #${gesture.id} · v${gesture.revision}` : `#${gestureId}`}
          {gesture?.category ? ` · ${gesture.category}` : ''}
          {savedCount > 0 ? ` · ${savedCount} saved strokes` : ' · empty'}
        </p>
      </div>
      <div className="mr-6 flex shrink-0 items-center gap-1">
        {activeChatId ? (
          <Button size="xs" variant="outline" onClick={() => onOpenChat(activeChatId)}>
            <MessagesSquareIcon />
            Chat
          </Button>
        ) : null}
        <Button
          size="xs"
          variant="outline"
          nativeButton={false}
          render={
            <a href={`/gestures/edit/${gestureId}?agent=list`} target="_blank" rel="noreferrer" />
          }
        >
          Editor
          <ExternalLinkIcon />
        </Button>
        {total > 1 ? (
          <span className="ml-1 rounded-md border border-border/70 bg-muted/50 px-2 py-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
            {index + 1} / {total}
          </span>
        ) : null}
      </div>
    </DialogHeader>
  );
}

function ReviewStage({
  gesture,
  latest,
  saved,
  proposed,
  currentBg,
  proposalBg,
  glyphChanged,
  changedSinceRun,
  steerText,
  onSteerTextChange,
  steerPending,
  onSubmitSteer
}: {
  gesture: ReviewData['gesture'];
  latest: LatestProposal | null;
  saved: Gesture[];
  proposed: Gesture[];
  currentBg?: string;
  proposalBg?: string;
  glyphChanged: boolean;
  changedSinceRun: boolean;
  steerText: string;
  onSteerTextChange: (value: string) => void;
  steerPending: boolean;
  onSubmitSteer: () => void;
}) {
  const compareInspect: InspectOptions | undefined = latest
    ? saved.length > 0
      ? {
          title: `${gesture.text} — saved v${gesture.revision} vs new proposal`,
          panes: [
            { label: `Saved · v${gesture.revision}`, gestures: saved, backgroundSrc: currentBg },
            { label: 'New proposal', gestures: proposed, backgroundSrc: proposalBg, accent: true }
          ]
        }
      : {
          title: `${gesture.text} — new proposal`,
          panes: [
            { label: 'New proposal', gestures: proposed, backgroundSrc: proposalBg, accent: true }
          ]
        }
    : undefined;

  return (
    <div className="flex flex-col gap-3">
      {latest ? (
        <>
          {saved.length > 0 ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <figure className="flex flex-col gap-1.5">
                <figcaption className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  Saved · v{gesture.revision} · {saved.length} strokes
                </figcaption>
                <GesturePreview
                  gestures={saved}
                  backgroundSrc={currentBg}
                  inspect={compareInspect}
                />
              </figure>
              <figure className="flex flex-col gap-1.5">
                <figcaption className="text-xs font-semibold tracking-wide text-primary uppercase">
                  New proposal · {proposed.length} strokes
                </figcaption>
                <div className="rounded-xl ring-1 ring-primary/60">
                  <GesturePreview
                    gestures={proposed}
                    backgroundSrc={proposalBg}
                    inspect={compareInspect}
                  />
                </div>
              </figure>
            </div>
          ) : (
            <div className="mx-auto flex w-full max-w-sm flex-col gap-1.5">
              <span className="text-xs font-semibold tracking-wide text-primary uppercase">
                New proposal · {proposed.length} strokes
              </span>
              <div className="rounded-xl ring-1 ring-primary/60">
                <GesturePreview
                  gestures={proposed}
                  backgroundSrc={proposalBg}
                  inspect={compareInspect}
                />
              </div>
            </div>
          )}

          <p className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-sm text-foreground/90">
            {latest.proposal.summary}
          </p>

          {glyphChanged ? (
            <p className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
              <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
              The glyph’s font, size, or offset changed since this was traced. Steer below to
              retrace it.
            </p>
          ) : null}

          {changedSinceRun && latest.kind === 'batch' ? (
            <p className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
              <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
              Saved again since this run (now v{gesture.revision}, run saw v
              {latest.based_on_revision}). Open the chat to apply manually or steer a fresh trace
              below.
            </p>
          ) : null}
        </>
      ) : saved.length > 0 ? (
        <div className="mx-auto flex w-full max-w-sm flex-col gap-1.5">
          <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Saved · v{gesture.revision} · {saved.length} strokes
          </span>
          <GesturePreview
            gestures={saved}
            backgroundSrc={currentBg}
            inspect={{
              title: `${gesture.text} — saved v${gesture.revision}`,
              label: `Saved · v${gesture.revision}`
            }}
          />
        </div>
      ) : (
        <p className="mx-auto flex aspect-square w-full max-w-xs items-center justify-center rounded-xl border border-dashed text-sm text-muted-foreground">
          No strokes saved or proposed yet
        </p>
      )}

      <form
        className="flex items-center gap-2 rounded-lg border border-border/70 bg-muted/30 p-2"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmitSteer();
        }}
      >
        <Input
          value={steerText}
          onChange={(event) => onSteerTextChange(event.currentTarget.value)}
          placeholder={
            latest
              ? 'Steer & re-run in background (e.g. “Draw headline last, extend right”)…'
              : 'Ask Gesture Creator to trace this gesture in background (e.g. “Trace it”)…'
          }
          disabled={steerPending}
          className="h-8 border-0 bg-transparent shadow-none focus-visible:ring-0"
        />
        <Button
          size="xs"
          type="submit"
          variant="secondary"
          disabled={!steerText.trim() || steerPending}
        >
          {steerPending ? <Spinner className="size-3.5" /> : <SendIcon />}
          Send
        </Button>
      </form>
    </div>
  );
}

function ReviewDetailsTab({
  data,
  onClose,
  onSelectSibling
}: {
  data: ReviewData;
  onClose: () => void;
  onSelectSibling: (gestureId: number) => void;
}) {
  const { gesture, chats, siblings } = data;
  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-2 rounded-xl border border-border/70 p-3">
        <h3 className="text-sm font-semibold">Notes for the agent</h3>
        <AgentNotesEditor key={gesture.id} gestureId={gesture.id} notes={gesture.agent_notes} />
      </section>

      <section className="flex flex-col gap-2 rounded-xl border border-border/70 p-3">
        <h3 className="text-sm font-semibold">History (1-click Undo / Restore)</h3>
        <GestureHistory gestureId={gesture.id} text={gesture.text} />
      </section>

      <div className="grid gap-3 sm:grid-cols-2">
        <section className="flex flex-col gap-2 rounded-xl border border-border/70 p-3">
          <h3 className="text-sm font-semibold">Chats ({chats.length})</h3>
          <GestureChats
            chats={chats}
            renderLink={(chat, content, className) => (
              <Link
                to="/admin/agents/$chatId"
                params={{ chatId: chat.id }}
                onClick={onClose}
                className={className}
              >
                {content}
              </Link>
            )}
          />
        </section>

        {siblings.length > 0 ? (
          <section className="flex flex-col gap-2 rounded-xl border border-border/70 p-3">
            <h3 className="text-sm font-semibold">Other scripts</h3>
            <ul className="flex flex-col gap-0.5">
              {siblings.map((sibling) => (
                <li key={sibling.id}>
                  <button
                    type="button"
                    onClick={() => onSelectSibling(sibling.id)}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-left text-sm hover:bg-muted/60"
                  >
                    <span className="w-7 text-center text-lg leading-none">{sibling.text}</span>
                    <span className="min-w-0 flex-1 truncate">
                      {get_script_from_id(sibling.script_id) ?? sibling.script_id}
                    </span>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {sibling.strokes > 0 ? `${sibling.strokes} str` : 'empty'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  );
}

function ReviewFooter({
  total,
  hasPrev,
  hasNext,
  hasProposal,
  canAccept,
  canReject,
  acceptPending,
  rejectPending,
  busy,
  onPrev,
  onNext,
  onAccept,
  onReject,
  onClose
}: {
  total: number;
  hasPrev: boolean;
  hasNext: boolean;
  hasProposal: boolean;
  canAccept: boolean;
  canReject: boolean;
  acceptPending: boolean;
  rejectPending: boolean;
  busy: boolean;
  onPrev: () => void;
  onNext: () => void;
  onAccept: () => void;
  onReject: () => void;
  onClose: () => void;
}) {
  return (
    <footer className="flex flex-wrap items-center gap-2 border-t border-border/70 bg-muted/30 px-4 py-2.5">
      {total > 1 ? (
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" disabled={!hasPrev} onClick={onPrev}>
            <ChevronLeftIcon />
            Prev
            <kbd className="ml-1 rounded border border-border bg-muted px-1 font-mono text-[10px] text-muted-foreground">
              K
            </kbd>
          </Button>
          <Button size="sm" variant="ghost" disabled={!hasNext} onClick={onNext}>
            Next
            <kbd className="ml-1 rounded border border-border bg-muted px-1 font-mono text-[10px] text-muted-foreground">
              J
            </kbd>
            <ChevronRightIcon />
          </Button>
        </div>
      ) : null}
      <span className="flex-1" />
      {hasProposal ? (
        <>
          {canReject ? (
            <Button
              size="sm"
              variant="outline"
              className="text-destructive hover:text-destructive"
              disabled={busy}
              onClick={onReject}
            >
              {rejectPending ? <Spinner className="size-3.5" /> : <XIcon />}
              Reject
              <kbd className="ml-1 rounded border border-border bg-muted px-1 font-mono text-[10px] text-muted-foreground">
                R
              </kbd>
            </Button>
          ) : null}
          <Button size="sm" disabled={!canAccept} onClick={onAccept}>
            {acceptPending ? <Spinner className="size-3.5" /> : <CheckIcon />}
            {hasNext ? 'Accept & Next' : 'Accept & Save'}
            <kbd className="ml-1 rounded border border-primary-foreground/30 bg-primary-foreground/15 px-1 font-mono text-[10px]">
              A
            </kbd>
          </Button>
        </>
      ) : (
        <Button size="sm" variant="outline" onClick={onClose}>
          Close
        </Button>
      )}
    </footer>
  );
}

function useReviewKeybindings({
  hasNext,
  hasPrev,
  canAccept,
  canReject,
  onNext,
  onPrev,
  onAccept,
  onReject
}: {
  hasNext: boolean;
  hasPrev: boolean;
  canAccept: boolean;
  canReject: boolean;
  onNext: () => void;
  onPrev: () => void;
  onAccept: () => void;
  onReject: () => void;
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || isEditableTarget(event.target)) return;
      const key = event.key.toLowerCase();
      if ((key === 'j' || event.key === 'ArrowRight') && hasNext) {
        event.preventDefault();
        onNext();
      } else if ((key === 'k' || event.key === 'ArrowLeft') && hasPrev) {
        event.preventDefault();
        onPrev();
      } else if (key === 'a' && canAccept) {
        event.preventDefault();
        onAccept();
      } else if (key === 'r' && canReject) {
        event.preventDefault();
        onReject();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canAccept, canReject, hasNext, hasPrev, onAccept, onNext, onPrev, onReject]);
}

function useReviewMutations({
  gestureText,
  latest,
  sessionBatchId,
  onSettled,
  onSteered
}: {
  gestureText: string | undefined;
  latest: LatestProposal | null;
  sessionBatchId: number | undefined;
  onSettled: (affectedBatchId?: number | null) => void;
  onSteered: () => void;
}) {
  const trpc = useTRPC();
  const batchTarget = latest ? latest.batch_id : sessionBatchId;

  const { mutate: acceptBatch, isPending: acceptBatchPending } = useMutation(
    trpc.agents.accept_batch_item.mutationOptions({
      onSuccess: () => {
        toast.success(`Saved ${gestureText ?? 'gesture'}`);
        onSettled(batchTarget);
      },
      onError: (error) => toast.error(error.message)
    })
  );

  const { mutate: rejectBatch, isPending: rejectBatchPending } = useMutation(
    trpc.agents.reject_batch_item.mutationOptions({
      onSuccess: () => {
        toast.success(`Rejected ${gestureText ?? 'proposal'}`);
        onSettled(batchTarget);
      },
      onError: (error) => toast.error(error.message)
    })
  );

  const { mutate: applyChat, isPending: applyChatPending } = useMutation(
    trpc.agents.apply_gesture.mutationOptions({
      onSuccess: () => {
        toast.success(`Saved ${gestureText ?? 'gesture'}`);
        onSettled(batchTarget);
      },
      onError: (error) => toast.error(error.message)
    })
  );

  const { mutate: steerGesture, isPending: steerPending } = useMutation(
    trpc.agents.steer_gesture.mutationOptions({
      onSuccess: () => {
        toast.success('Sent to agent — running in background');
        onSteered();
      },
      onError: (error) => toast.error(error.message)
    })
  );

  return {
    acceptBatch,
    rejectBatch,
    applyChat,
    steerGesture,
    acceptPending: acceptBatchPending || applyChatPending,
    rejectPending: rejectBatchPending,
    steerPending,
    busy: acceptBatchPending || applyChatPending || rejectBatchPending
  };
}

function ReviewTabsBody({
  isError,
  errorMessage,
  data,
  tab,
  saved,
  proposed,
  currentBg,
  proposalBg,
  glyphChanged,
  changedSinceRun,
  steerText,
  onSteerTextChange,
  steerPending,
  onSubmitSteer,
  onClose,
  onSelectSibling
}: {
  isError: boolean;
  errorMessage: string | undefined;
  data: ReviewData | undefined;
  tab: ReviewTab;
  saved: Gesture[];
  proposed: Gesture[];
  currentBg?: string;
  proposalBg?: string;
  glyphChanged: boolean;
  changedSinceRun: boolean;
  steerText: string;
  onSteerTextChange: (value: string) => void;
  steerPending: boolean;
  onSubmitSteer: () => void;
  onClose: () => void;
  onSelectSibling: (gestureId: number) => void;
}) {
  if (isError) {
    return <p className="py-10 text-center text-sm text-destructive">{errorMessage}</p>;
  }
  if (!data) {
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        <Skeleton className="aspect-square w-full" />
        <Skeleton className="aspect-square w-full" />
      </div>
    );
  }
  const { gesture, latest_proposal: latest } = data;
  const practiceStrokes = latest ? proposed : saved;
  return (
    <>
      <TabsContent value="review" className="mt-0">
        <ReviewStage
          gesture={gesture}
          latest={latest}
          saved={saved}
          proposed={proposed}
          currentBg={currentBg}
          proposalBg={proposalBg}
          glyphChanged={glyphChanged}
          changedSinceRun={changedSinceRun}
          steerText={steerText}
          onSteerTextChange={onSteerTextChange}
          steerPending={steerPending}
          onSubmitSteer={onSubmitSteer}
        />
      </TabsContent>

      <TabsContent value="practice" className="mt-0 flex justify-center">
        {tab === 'practice' && practiceStrokes.length > 0 ? (
          <JotaiProvider key={`${gesture.id}-${latest?.tool_call_id ?? gesture.revision}`}>
            <Practice
              sandbox
              play_gesture_on_mount
              text_data={{
                id: gesture.id,
                uuid: gesture.uuid,
                text: gesture.text,
                script_id: gesture.script_id,
                gestures: practiceStrokes
              }}
            />
          </JotaiProvider>
        ) : null}
      </TabsContent>

      <TabsContent value="details" className="mt-0">
        <ReviewDetailsTab data={data} onClose={onClose} onSelectSibling={onSelectSibling} />
      </TabsContent>
    </>
  );
}

/**
 * Run-First Review Dialog: opens in place over the sidebar or batch board, puts the latest
 * generated proposal front and center, supports instant 1-click Accept & Next (A), Reject (R),
 * inline background steering, Practice sandbox, Notes, and revision Undo/History.
 */
export function GestureReviewDialog({
  session,
  onSessionChange,
  onClose
}: {
  session: ReviewSession;
  onSessionChange: (next: ReviewSession | null) => void;
  onClose: () => void;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const refreshGesture = useRefreshGesture();

  const gestureId = session.gestureIds[session.index]!;
  const total = session.gestureIds.length;
  const hasPrev = session.index > 0;
  const hasNext = session.index < total - 1;

  const [tab, setTab] = useState<ReviewTab>('review');
  const [steerText, setSteerText] = useState('');
  const [steerPolling, setSteerPolling] = useState(false);

  const [seenGestureId, setSeenGestureId] = useState(gestureId);
  if (seenGestureId !== gestureId) {
    setSeenGestureId(gestureId);
    setTab('review');
    setSteerText('');
    setSteerPolling(false);
  }

  useEffect(() => {
    if (!steerPolling) return;
    const timer = setTimeout(() => setSteerPolling(false), 15_000);
    return () => clearTimeout(timer);
  }, [steerPolling]);

  const review_q = useQuery(
    trpc.agents.gesture_review.queryOptions(
      { gesture_id: gestureId, batch_id: session.batchId },
      {
        retry: false,
        refetchInterval: (query) => {
          if (query.state.data?.chats.some((c) => c.streaming)) return 2500;
          return steerPolling ? 2000 : false;
        }
      }
    )
  );

  const data = review_q.data;
  const gesture = data?.gesture;
  const latest = data?.latest_proposal ?? null;
  const saved = gesture ? savedStrokesOf(gesture.gestures) : [];
  const proposed = latest ? savedStrokesOf(latest.proposal.gestures) : [];
  const anyStreaming = data?.chats.some((c) => c.streaming) ?? false;

  const currentBg = useGlyphBackground(gesture ?? null);
  const proposalBg = useGlyphBackground(latest?.proposal ?? null);

  const goPrev = useCallback(() => {
    if (hasPrev) onSessionChange({ ...session, index: session.index - 1 });
  }, [hasPrev, onSessionChange, session]);

  const goNext = useCallback(() => {
    if (hasNext) onSessionChange({ ...session, index: session.index + 1 });
  }, [hasNext, onSessionChange, session]);

  const advanceOrRefresh = useCallback(
    (affectedBatchId?: number | null) => {
      refreshGesture(gestureId);
      const batchIdToInvalidate = affectedBatchId ?? session.batchId;
      if (batchIdToInvalidate) invalidateBatch(queryClient, trpc, batchIdToInvalidate);
      if (hasNext) onSessionChange({ ...session, index: session.index + 1 });
    },
    [gestureId, hasNext, onSessionChange, queryClient, refreshGesture, session, trpc]
  );

  const mutations = useReviewMutations({
    gestureText: gesture?.text,
    latest,
    sessionBatchId: session.batchId,
    onSettled: advanceOrRefresh,
    onSteered: () => {
      setSteerText('');
      setSteerPolling(true);
      refreshGesture(gestureId);
    }
  });

  const glyphChanged = !!gesture && !!latest && didGlyphChange(gesture, latest.proposal);
  const changedSinceRun =
    !!gesture &&
    latest?.kind === 'batch' &&
    latest.based_on_revision !== null &&
    gesture.revision !== latest.based_on_revision;

  const canAccept = !!gesture && !!latest && !glyphChanged && !changedSinceRun && !mutations.busy;
  const canReject = latest?.kind === 'batch' && !mutations.busy;

  const { acceptBatch, applyChat, rejectBatch } = mutations;
  const handleAccept = useCallback(() => {
    if (!canAccept || !gesture || !latest) return;
    if (latest.kind === 'batch') {
      acceptBatch({ item_id: latest.item_id });
      return;
    }
    applyChat({
      chat_id: latest.chat_id,
      tool_call_id: latest.tool_call_id,
      replace_existing: true,
      expected_revision: gesture.revision
    });
  }, [acceptBatch, applyChat, canAccept, gesture, latest]);

  const handleReject = useCallback(() => {
    if (canReject && latest?.kind === 'batch') rejectBatch({ item_id: latest.item_id });
  }, [canReject, latest, rejectBatch]);

  useReviewKeybindings({
    hasNext,
    hasPrev,
    canAccept,
    canReject,
    onNext: goNext,
    onPrev: goPrev,
    onAccept: handleAccept,
    onReject: handleReject
  });

  const activeChatId =
    latest?.chat_id ?? data?.chats.find((c) => c.focused)?.id ?? data?.chats[0]?.id ?? null;
  const hasPractice = (latest ? proposed : saved).length > 0;
  const reviewTabLabel = latest ? (saved.length > 0 ? 'Compare' : 'Proposal') : 'Saved';

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[94dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl">
        <ReviewHeader
          gestureId={gestureId}
          gesture={gesture}
          latest={latest}
          savedCount={saved.length}
          steeringActive={anyStreaming || steerPolling}
          activeChatId={activeChatId}
          index={session.index}
          total={total}
          onOpenChat={(chatId) => {
            onClose();
            void navigate({ to: '/admin/agents/$chatId', params: { chatId } });
          }}
        />

        <Tabs
          value={tab}
          onValueChange={(value) =>
            setTab(value === 'practice' || value === 'details' ? value : 'review')
          }
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="border-b border-border/60 bg-muted/20 px-4 py-1.5">
            <TabsList>
              <TabsTrigger value="review">{reviewTabLabel}</TabsTrigger>
              <TabsTrigger value="practice" disabled={!hasPractice}>
                Practice
              </TabsTrigger>
              <TabsTrigger value="details">
                Notes &amp; History{gesture ? ` (v${gesture.revision})` : ''}
              </TabsTrigger>
            </TabsList>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
            <ReviewTabsBody
              isError={review_q.isError}
              errorMessage={review_q.error?.message}
              data={data}
              tab={tab}
              saved={saved}
              proposed={proposed}
              currentBg={currentBg}
              proposalBg={proposalBg}
              glyphChanged={glyphChanged}
              changedSinceRun={changedSinceRun}
              steerText={steerText}
              onSteerTextChange={setSteerText}
              steerPending={mutations.steerPending}
              onSubmitSteer={() => {
                const text = steerText.trim();
                if (!text || mutations.steerPending) return;
                mutations.steerGesture({ gesture_id: gestureId, chat_id: activeChatId, text });
              }}
              onClose={onClose}
              onSelectSibling={(id) => onSessionChange({ gestureIds: [id], index: 0 })}
            />
          </div>
        </Tabs>

        <ReviewFooter
          total={total}
          hasPrev={hasPrev}
          hasNext={hasNext}
          hasProposal={!!latest}
          canAccept={canAccept}
          canReject={canReject}
          acceptPending={mutations.acceptPending}
          rejectPending={mutations.rejectPending}
          busy={mutations.busy}
          onPrev={goPrev}
          onNext={goNext}
          onAccept={handleAccept}
          onReject={handleReject}
          onClose={onClose}
        />
      </DialogContent>
    </Dialog>
  );
}
