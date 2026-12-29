import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
  type RefObject
} from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Provider as JotaiProvider } from 'jotai';
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  MessagesSquareIcon,
  PencilRulerIcon,
  SendIcon,
  SparklesIcon,
  TriangleAlertIcon,
  Undo2Icon,
  XIcon,
  ZapIcon
} from 'lucide-react';
import { toast } from 'sonner';
import { z } from 'zod';
import { useTRPC } from '~/api/client';
import type { AppRouter } from '~/api/trpc_router';
import type { DraftEditData, ProposedGesture } from '~/agents/gesture_creator/schemas';
import {
  draftFromStrokes,
  REORDERED_NOTE,
  type DraftSource
} from '~/agents/gesture_creator/draft_source';
import { GesturePreview, type InspectOptions } from '~/components/gesture/GesturePreview';
import {
  ReplayControls,
  usePlayTogether,
  useReplayPrefs,
  type ReplayPrefs
} from '~/components/gesture/ReplayControls';
import Practice from '~/components/pages/practice/Practice';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '~/components/ui/alert-dialog';
import { Button } from '~/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '~/components/ui/dialog';
import { Input } from '~/components/ui/input';
import { DictateButton } from '~/components/voice/DictateButton';
import { Skeleton } from '~/components/ui/skeleton';
import { Spinner } from '~/components/ui/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '~/components/ui/tabs';
import { cn } from '~/lib/utils';
import type { FontFamily } from '~/state/font_families';
import { fontLabel } from '~/state/font_scripts';
import { get_script_from_id } from '~/state/lang_list';
import type { StrokeOrderEntry } from '~/tools/stroke_data/stroke_order';
import type { Gesture } from '~/tools/stroke_data/types';
import type { inferRouterOutputs } from '@trpc/server';
import { formatUsd } from '../batches/batch_format';
import { useRestoreItem } from '../batches/use_restore_item';
import { DraftEditor, type DraftEditorControls } from '../gesture/DraftEditor';
import { buildDraftEdit, initialStrokes } from '../gesture/draft_state';
import { useGlyphBackground } from '../gesture/use_glyph_background';
import { GestureChats } from '../gesture_hub/GestureChats';
import { GestureHistory } from '../gesture_hub/GestureHistory';
import { AgentNotesEditor } from '../gesture_hub/GestureReview';
import { useRefreshGesture } from '../gesture_hub/use_refresh_gesture';
import type { ReviewSession, SetReviewSession } from './ReviewDialogContext';
import { KeyHint } from './KeyHint';
import { PublishDraftsToggle, usePublishDrafts } from './PublishDraftsToggle';
import { ReviewVariantBar } from './ReviewVariantBar';
import {
  advanceSessionAfterSettle,
  resolveReviewShortcut,
  reviewInput,
  withReviewFont
} from './review_shortcuts';
import { usePreloadNeighbours } from './use_preload_neighbours';
import { expectedRevisionOf, isStaleProposal, staleProposalText } from './variant_state';

type ReviewTab = 'review' | 'fix' | 'practice' | 'details';
type RouterOutputs = inferRouterOutputs<AppRouter>;
type ReviewData = RouterOutputs['agents']['gesture_review'];
type LatestProposal = NonNullable<ReviewData['latest_proposal']>;

const savedStrokesOf = (gestures: Gesture[]) =>
  [...gestures].sort((a, b) => a.index - b.index).filter((g) => g.points.length > 0);

/** Would the proposal's strokes no longer line up? A new variant takes the proposal's own glyph. */
function didGlyphChange(
  current: {
    variant_exists: boolean;
    font_family: string;
    font_size: number;
    text_center_offset: [number, number];
  },
  proposal: ProposedGesture
) {
  if (current.font_family !== proposal.font_family) return true;
  return (
    current.variant_exists &&
    (current.font_size !== proposal.font_size ||
      current.text_center_offset[0] !== proposal.text_center_offset[0] ||
      current.text_center_offset[1] !== proposal.text_center_offset[1])
  );
}

function isEditableElement(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function isInsideTabList(target: EventTarget | null) {
  return target instanceof HTMLElement && !!target.closest('[role="tablist"]');
}

const steer_error_schema = z.object({ error: z.string() });
const steer_response_schema = z.object({ chat_id: z.string() });

async function postSteerRequest(body: {
  gesture_id: number;
  font_family?: FontFamily;
  chat_id: string | null;
  text: string;
  draft_edit?: DraftEditData;
  batch_id?: number;
}): Promise<{ chat_id: string }> {
  const response = await fetch('/api/agents/steer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = steer_error_schema.safeParse(payload);
    throw new Error(error.success ? error.data.error : `Request failed (${response.status})`);
  }
  const parsed = steer_response_schema.safeParse(payload);
  if (parsed.success) return { chat_id: parsed.data.chat_id };
  throw new Error('Unexpected response from /api/agents/steer');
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
  runActive,
  activeChatId,
  index,
  total,
  onOpenChat,
  onSelectFont
}: {
  gestureId: number;
  gesture: ReviewData['gesture'] | undefined;
  latest: LatestProposal | null;
  savedCount: number;
  runActive: boolean;
  activeChatId: string | null;
  index: number;
  total: number;
  onOpenChat: (chatId: string) => void;
  /** Review another font of the gesture (not from a batch: it reviews one font) */
  onSelectFont?: (font: FontFamily) => void;
}) {
  const gestureDetails = gesture
    ? [
        `${get_script_from_id(gesture.script_id) ?? gesture.script_id} #${gesture.id}`,
        gesture.category
      ]
        .filter(Boolean)
        .join(' · ')
    : `#${gestureId}`;
  const variantDetails = gesture
    ? [
        gesture.variant_exists ? `v${gesture.revision}` : 'new font variant',
        savedCount > 0 ? `${savedCount} saved strokes` : gesture.variant_exists && 'empty'
      ]
        .filter(Boolean)
        .join(' · ')
    : null;
  return (
    <DialogHeader className="flex flex-row items-center gap-3 border-b border-border/70 px-4 py-3 text-left">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted/40 text-2xl leading-none font-semibold">
        {gesture?.text ?? '…'}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <DialogTitle className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            <ProposalSourceTitle latest={latest} hasSaved={savedCount > 0} />
            {runActive ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2 py-px text-[11px] font-medium text-primary">
                <Spinner className="size-3" />
                Replying…
              </span>
            ) : null}
          </DialogTitle>
          <span className="truncate text-xs text-muted-foreground">{gestureDetails}</span>
        </div>
        {gesture ? (
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <ReviewVariantBar gesture={gesture} onSelectFont={onSelectFont} />
            {variantDetails ? (
              <span className="truncate text-xs text-muted-foreground">{variantDetails}</span>
            ) : null}
          </div>
        ) : null}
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
            <Link
              to="/gestures/edit/$id"
              params={{ id: String(gestureId) }}
              search={{ agent: 'list', font: gesture?.font_family }}
              target="_blank"
            />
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

/** An agent is working on this gesture now (a batch run, or a steer from here or the chat). */
function AgentWorkingNote({ hasProposal }: { hasProposal: boolean }) {
  return (
    <p
      role="status"
      className="flex items-center gap-2 rounded-lg border border-primary/40 bg-primary/5 px-3 py-2 text-xs text-primary"
    >
      <Spinner className="size-3.5" />
      {hasProposal
        ? 'An agent is working on a new version. It replaces this proposal here when it lands; step to Next meanwhile.'
        : 'An agent is tracing this gesture. Its proposal appears here when it lands; step to Next meanwhile.'}
    </p>
  );
}

/** The proposal (dimmed while an agent replaces it). */
function ProposalFrame({ dimmed, children }: { dimmed: boolean; children: ReactNode }) {
  return (
    <div
      className={cn('rounded-xl ring-1 ring-primary/60 transition-opacity', dimmed && 'opacity-50')}
    >
      {children}
    </div>
  );
}

/** The font was saved, added or deleted since the run: the proposal can't be accepted as it is. */
function StaleNote({
  basedOn,
  gesture
}: {
  basedOn: number | null;
  gesture: ReviewData['gesture'];
}) {
  return (
    <p className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
      <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
      {staleProposalText(basedOn, gesture)}
      {gesture.variant_exists
        ? ' Open the chat to apply manually or steer a fresh trace below.'
        : ''}
    </p>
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
  runActive,
  steerText,
  onSteerTextChange,
  steerPending,
  onSubmitSteer,
  replay,
  onReplayChange,
  playToken,
  onPlay
}: {
  gesture: ReviewData['gesture'];
  latest: LatestProposal | null;
  saved: Gesture[];
  proposed: Gesture[];
  currentBg?: string;
  proposalBg?: string;
  glyphChanged: boolean;
  changedSinceRun: boolean;
  runActive: boolean;
  steerText: string;
  onSteerTextChange: (value: string) => void;
  steerPending: boolean;
  onSubmitSteer: () => void;
  replay: ReplayPrefs;
  onReplayChange: (patch: Partial<ReplayPrefs>) => void;
  playToken: number;
  onPlay: () => void;
}) {
  const steerInputRef = useRef<HTMLInputElement>(null);
  const previewProps = { speed: replay.speed, showStrokeOrder: replay.numbers, playToken };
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

  const steerDisabled = steerPending || runActive;
  const shown = latest ? proposed.length + saved.length : saved.length;

  return (
    <div className="flex flex-col gap-3">
      {runActive ? <AgentWorkingNote hasProposal={!!latest} /> : null}
      {shown > 0 ? (
        <ReplayControls
          prefs={replay}
          onChange={onReplayChange}
          onPlayAll={onPlay}
          playAllHint={<KeyHint>P</KeyHint>}
          playAllLabel={latest && saved.length > 0 ? 'Play both' : 'Play'}
          className="justify-end"
        />
      ) : null}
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
                  {...previewProps}
                />
              </figure>
              <figure className="flex flex-col gap-1.5">
                <figcaption className="text-xs font-semibold tracking-wide text-primary uppercase">
                  New proposal · {proposed.length} strokes
                </figcaption>
                <ProposalFrame dimmed={runActive}>
                  <GesturePreview
                    gestures={proposed}
                    backgroundSrc={proposalBg}
                    inspect={compareInspect}
                    {...previewProps}
                  />
                </ProposalFrame>
              </figure>
            </div>
          ) : (
            <div className="mx-auto flex w-full max-w-sm flex-col gap-1.5">
              <span className="text-xs font-semibold tracking-wide text-primary uppercase">
                New proposal · {proposed.length} strokes
              </span>
              <ProposalFrame dimmed={runActive}>
                <GesturePreview
                  gestures={proposed}
                  backgroundSrc={proposalBg}
                  inspect={compareInspect}
                  {...previewProps}
                />
              </ProposalFrame>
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
            <StaleNote basedOn={latest.based_on_revision} gesture={gesture} />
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
            {...previewProps}
          />
        </div>
      ) : (
        <p className="mx-auto flex aspect-square w-full max-w-xs items-center justify-center rounded-xl border border-dashed p-4 text-center text-sm text-muted-foreground">
          {gesture.variant_exists
            ? 'No strokes saved or proposed yet'
            : `No ${fontLabel(gesture.font_family)} variant yet. Accepting a proposal adds it.`}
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
          ref={steerInputRef}
          value={steerText}
          onChange={(event) => onSteerTextChange(event.currentTarget.value)}
          placeholder={
            runActive
              ? 'Agent run in progress… you can step to Next while it finishes.'
              : latest
                ? 'Steer & re-run in background (e.g. “Draw headline last, extend right”)…'
                : 'Ask Gesture Creator to trace this gesture in background (e.g. “Trace it”)…'
          }
          disabled={steerDisabled}
          className="h-8 border-0 bg-transparent shadow-none focus-visible:ring-0"
        />
        <DictateButton
          disabled={steerDisabled}
          fieldRef={steerInputRef}
          value={steerText}
          onChange={onSteerTextChange}
        />
        <Button
          size="xs"
          type="submit"
          variant="secondary"
          disabled={!steerText.trim() || steerDisabled}
        >
          {steerPending ? <Spinner className="size-3.5" /> : <SendIcon />}
          Send
        </Button>
      </form>
    </div>
  );
}

/** A fingerprint of strokes: a reorder saved meanwhile starts a fresh editor. */
const strokesFingerprint = (strokes: Gesture[]) =>
  strokes.map((g) => `${g.points.length}:${g.points[0]?.join(',') ?? ''}`).join('|');

/** The strokes to fix without an agent trace: the transferred proposal, or the saved strokes. */
function localFixSource(
  gesture: ReviewData['gesture'],
  latest: LatestProposal | null,
  saved: Gesture[],
  proposed: Gesture[]
) {
  if (latest) {
    return {
      kind: latest.kind === 'batch' ? ('proposal' as const) : ('chat' as const),
      source: draftFromStrokes({
        base:
          latest.kind === 'batch'
            ? { kind: latest.is_transfer ? 'transfer' : 'proposal', itemId: latest.item_id }
            : { kind: 'saved', revision: gesture.revision },
        gesture_id: gesture.id,
        glyph: {
          font_family: latest.proposal.font_family,
          font_size: latest.proposal.font_size,
          text_center_offset: latest.proposal.text_center_offset
        },
        strokes: proposed
      }),
      fingerprint: strokesFingerprint(proposed)
    };
  }
  return {
    kind: 'saved' as const,
    source: draftFromStrokes({
      base: { kind: 'saved', revision: gesture.revision },
      gesture_id: gesture.id,
      glyph: {
        font_family: gesture.font_family,
        font_size: gesture.font_size,
        text_center_offset: gesture.text_center_offset
      },
      strokes: saved
    }),
    fingerprint: strokesFingerprint(saved)
  };
}

type FixTabProps = {
  gesture: ReviewData['gesture'];
  latest: LatestProposal | null;
  saved: Gesture[];
  proposed: Gesture[];
  /** The tab is open (the draft loads only then) */
  active: boolean;
  /** An agent is replying, or a send is on its way */
  busy: boolean;
  /** A focused agent chat for this gesture exists (sending continues it) */
  hasChat: boolean;
  saveOrderPending: boolean;
  onSend: (edit: DraftEditData, note: string) => void;
  onSaveOrder: (target: 'proposal' | 'saved', order: StrokeOrderEntry[]) => void;
  editorRef: Ref<DraftEditorControls>;
};

/**
 * Strokes with no agent trace — a zero-LLM transfer, the saved strokes of a reviewed gesture, or
 * a proposal whose chat is gone — open for reordering without the agent (Save order); an agent
 * chat can be started on them from here.
 */
function LocalFix(props: FixTabProps) {
  const { gesture, latest, saved, proposed } = props;
  const [agentStarted, setAgentStarted] = useState(false);
  const strokes = latest ? proposed : saved;
  if (strokes.length === 0) {
    return (
      <p className="py-10 text-center text-sm text-muted-foreground">
        No strokes to fix yet. Ask the agent to trace it from the first tab.
      </p>
    );
  }
  const local = localFixSource(gesture, latest, saved, proposed);
  const target = local.kind === 'chat' ? null : local.kind;
  return (
    <DraftEditor
      key={`${local.source.id}|${local.fingerprint}`}
      source={local.source}
      title={latest ? 'Fix the proposal' : `Fix the saved strokes (v${gesture.revision})`}
      replying={props.busy}
      onSend={props.onSend}
      controlsRef={props.editorRef}
      playHint={<KeyHint>P</KeyHint>}
      local={{
        hint:
          target === 'proposal'
            ? 'Updates the proposal; Accept still saves it.'
            : 'Saves a new version right away.',
        pending: props.saveOrderPending,
        onSave: target ? (order) => props.onSaveOrder(target, order) : null,
        agentStarted,
        onStartAgent: () => setAgentStarted(true),
        hasChat: props.hasChat
      }}
    />
  );
}

/** The draft's strokes are exactly the proposal's, in the same order and direction. */
const sameStrokes = (draft: DraftSource, proposed: Gesture[]) =>
  draft.strokes.length === proposed.length &&
  draft.strokes.every(
    (stroke, i) => JSON.stringify(stroke.points) === JSON.stringify(proposed[i]!.points)
  );

/**
 * The agent's draft behind a proposal (its trace or the admin's earlier edit), loaded on open.
 * A batch proposal can also take a new stroke order without the agent (Save order). Once its
 * order was saved that way it no longer matches the draft: its own strokes open instead.
 */
function TracedFix(props: FixTabProps & { chatId: string; toolCallId: string }) {
  const trpc = useTRPC();
  const { latest, proposed } = props;
  const draft_q = useQuery(
    trpc.agents.review_draft.queryOptions(
      { chat_id: props.chatId, tool_call_id: props.toolCallId },
      { enabled: props.active, staleTime: 60_000 }
    )
  );
  if (draft_q.isError) {
    return <p className="py-10 text-center text-sm text-destructive">{draft_q.error.message}</p>;
  }
  if (draft_q.isPending) return <Skeleton className="aspect-square w-full max-w-md" />;
  const draft = draft_q.data;
  // the chat no longer holds the draft, or the order was changed since: fix the proposal's strokes
  if (!draft || (latest?.kind === 'batch' && !sameStrokes(draft, proposed))) {
    return <LocalFix {...props} />;
  }
  return (
    <DraftEditor
      key={draft.id}
      source={draft}
      title="Fix the proposal"
      replying={props.busy}
      onSend={props.onSend}
      controlsRef={props.editorRef}
      playHint={<KeyHint>P</KeyHint>}
      local={
        latest?.kind === 'batch'
          ? {
              hint: 'Updates the proposal; Accept still saves it.',
              pending: props.saveOrderPending,
              onSave: (order) => props.onSaveOrder('proposal', order),
              agentStarted: true,
              onStartAgent: () => undefined,
              hasChat: true
            }
          : undefined
      }
    />
  );
}

/**
 * The draft in the draft editor, as in the chat: ring areas with notes, reorder, reverse, split,
 * join or delete strokes, then send — the agent fixes it in the background. Without an agent
 * trace the strokes are fixed locally first (see `LocalFix`).
 */
function ReviewFixTab(props: FixTabProps) {
  const { latest } = props;
  const traced = !!latest && !(latest.kind === 'batch' && latest.is_transfer);
  if (traced && latest.chat_id && latest.tool_call_id) {
    return <TracedFix {...props} chatId={latest.chat_id} toolCallId={latest.tool_call_id} />;
  }
  return <LocalFix {...props} />;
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
        <GestureHistory
          gestureId={gesture.id}
          fontFamily={gesture.font_family}
          text={gesture.text}
        />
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
  isDraft,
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
  /** The gesture has no current font: accepting can publish it */
  isDraft: boolean;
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
            <KeyHint>K</KeyHint>
          </Button>
          <Button size="sm" variant="ghost" disabled={!hasNext} onClick={onNext}>
            Next
            <KeyHint>J</KeyHint>
            <ChevronRightIcon />
          </Button>
        </div>
      ) : null}
      <span className="flex-1" />
      {hasProposal ? (
        <>
          {isDraft ? <PublishDraftsToggle className="mr-1" /> : null}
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
              <KeyHint>R</KeyHint>
            </Button>
          ) : null}
          <Button size="sm" disabled={!canAccept} onClick={onAccept}>
            {acceptPending ? <Spinner className="size-3.5" /> : <CheckIcon />}
            {hasNext ? 'Accept & Next' : 'Accept & Save'}
            <KeyHint className="border-primary-foreground/30 bg-primary-foreground/15 text-inherit">
              A
            </KeyHint>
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

/** The gesture's newest batch proposal was rejected (or superseded): bring it back to review. */
function RestoreNote({
  item,
  text
}: {
  item: NonNullable<ReviewData['restorable_item']>;
  text: string;
}) {
  const { restore, pending } = useRestoreItem();
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-xs text-muted-foreground"
    >
      <span className="min-w-0 flex-1">
        Its batch proposal{item.is_transfer ? ' (transferred, no LLM)' : ''} was{' '}
        {item.status === 'rejected' ? 'rejected' : 'superseded'}. The strokes are kept: put it back
        on the Review Board to look at it again.
      </span>
      <Button
        size="xs"
        variant="outline"
        disabled={pending}
        onClick={() => restore(item.item_id, text)}
      >
        {pending ? <Spinner className="size-3" /> : <Undo2Icon />}
        Back to review
      </Button>
    </div>
  );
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
  runActive,
  steerText,
  onSteerTextChange,
  steerPending,
  onSubmitSteer,
  onSendEdit,
  hasChat,
  saveOrderPending,
  onSaveOrder,
  replay,
  onReplayChange,
  playToken,
  onPlay,
  editorRef,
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
  runActive: boolean;
  steerText: string;
  onSteerTextChange: (value: string) => void;
  steerPending: boolean;
  onSubmitSteer: () => void;
  onSendEdit: (edit: DraftEditData, note: string) => void;
  hasChat: boolean;
  saveOrderPending: boolean;
  onSaveOrder: (target: 'proposal' | 'saved', order: StrokeOrderEntry[]) => void;
  replay: ReplayPrefs;
  onReplayChange: (patch: Partial<ReplayPrefs>) => void;
  playToken: number;
  onPlay: () => void;
  editorRef: Ref<DraftEditorControls>;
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
  /** What is shown: another gesture, or another of its fonts, starts afresh */
  const shownKey = `${gesture.id}-${gesture.font_family}`;
  return (
    <>
      <TabsContent value="review" className="mt-0 flex flex-col gap-3">
        {data.restorable_item ? (
          <RestoreNote key={shownKey} item={data.restorable_item} text={gesture.text} />
        ) : null}
        <ReviewStage
          // a replay of the gesture before must not run on into this one
          key={shownKey}
          gesture={gesture}
          latest={latest}
          saved={saved}
          proposed={proposed}
          currentBg={currentBg}
          proposalBg={proposalBg}
          glyphChanged={glyphChanged}
          changedSinceRun={changedSinceRun}
          runActive={runActive}
          steerText={steerText}
          onSteerTextChange={onSteerTextChange}
          steerPending={steerPending}
          onSubmitSteer={onSubmitSteer}
          replay={replay}
          onReplayChange={onReplayChange}
          playToken={playToken}
          onPlay={onPlay}
        />
      </TabsContent>

      <TabsContent value="fix" className="mt-0">
        <ReviewFixTab
          key={shownKey}
          gesture={gesture}
          latest={latest}
          saved={saved}
          proposed={proposed}
          active={tab === 'fix'}
          busy={runActive || steerPending}
          hasChat={hasChat}
          saveOrderPending={saveOrderPending}
          onSend={onSendEdit}
          onSaveOrder={onSaveOrder}
          editorRef={editorRef}
        />
      </TabsContent>

      <TabsContent value="practice" className="mt-0 flex justify-center">
        {tab === 'practice' && practiceStrokes.length > 0 ? (
          <JotaiProvider key={`${shownKey}-${latest?.tool_call_id ?? gesture.revision}`}>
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

/** Save a new stroke order without the agent: into the pending proposal, or as a new version. */
function useSaveOrder({
  gesture,
  latest,
  onSaved
}: {
  gesture: ReviewData['gesture'] | undefined;
  latest: LatestProposal | null;
  /** After a save (the dialog shows the result on its first tab) */
  onSaved: () => void;
}) {
  const trpc = useTRPC();
  const refreshGesture = useRefreshGesture();
  const reorderProposal_mut = useMutation(trpc.agents.reorder_batch_proposal.mutationOptions());
  const reorderSaved_mut = useMutation(trpc.agents.reorder_saved_strokes.mutationOptions());

  const save = (target: 'proposal' | 'saved', order: StrokeOrderEntry[]) => {
    if (!gesture) return;
    const capturedId = gesture.id;
    const capturedText = gesture.text;
    const onSuccess = () => {
      toast.success(
        target === 'proposal'
          ? `Proposal order updated for ${capturedText}`
          : `Saved ${capturedText}`
      );
      refreshGesture(capturedId);
      onSaved();
    };
    const onError = (error: { message: string }) => toast.error(error.message);
    if (target === 'proposal') {
      if (latest?.kind !== 'batch') return;
      reorderProposal_mut.mutate({ item_id: latest.item_id, order }, { onSuccess, onError });
      return;
    }
    reorderSaved_mut.mutate(
      {
        gesture_id: capturedId,
        font_family: gesture.font_family,
        order,
        expected_revision: gesture.revision
      },
      { onSuccess, onError }
    );
  };

  return { save, pending: reorderProposal_mut.isPending || reorderSaved_mut.isPending };
}

/** What the review shows for one fetched gesture: strokes, flags and labels. */
function deriveReviewView(data: ReviewData | undefined) {
  const gesture = data?.gesture;
  const latest = data?.latest_proposal ?? null;
  const saved = gesture ? savedStrokesOf(gesture.gestures) : [];
  const proposed = latest ? savedStrokesOf(latest.proposal.gestures) : [];
  const chats = data?.chats ?? [];
  return {
    gesture,
    latest,
    saved,
    proposed,
    runActive: (data?.has_active_batch_run ?? false) || chats.some((c) => c.streaming),
    ...proposalFlags(gesture, latest),
    // Only reuse a focused chat for this gesture (never an unrelated free chat).
    activeChatId: latest?.chat_id ?? chats.find((c) => c.focused)?.id ?? null,
    hasPractice: (latest ? proposed : saved).length > 0,
    reviewTabLabel: reviewTabLabelOf(latest !== null, saved.length > 0)
  };
}

function proposalFlags(gesture: ReviewData['gesture'] | undefined, latest: LatestProposal | null) {
  if (!gesture || !latest) return { glyphChanged: false, changedSinceRun: false };
  return {
    glyphChanged: didGlyphChange(gesture, latest.proposal),
    changedSinceRun: latest.kind === 'batch' && isStaleProposal(latest.based_on_revision, gesture)
  };
}

function reviewTabLabelOf(hasProposal: boolean, hasSaved: boolean) {
  if (!hasProposal) return 'Saved';
  return hasSaved ? 'Compare' : 'Proposal';
}

/**
 * When a batch proposal's order was saved without the agent (it no longer matches the agent's
 * draft), builds an unchanged edit of it, so a text steer carries the order the admin saved.
 */
function useSavedOrderEdit(
  gesture: ReviewData['gesture'] | undefined,
  latest: LatestProposal | null,
  saved: Gesture[],
  proposed: Gesture[]
) {
  const trpc = useTRPC();
  // only a proposal whose order was saved in review can differ from its draft
  const traced =
    latest?.kind === 'batch' &&
    !latest.is_transfer &&
    latest.proposal.summary.includes(REORDERED_NOTE);
  const chatId = traced ? latest.chat_id : null;
  const toolCallId = traced ? latest.tool_call_id : null;
  const draft_q = useQuery(
    trpc.agents.review_draft.queryOptions(
      { chat_id: chatId ?? '', tool_call_id: toolCallId ?? '' },
      { enabled: !!chatId && !!toolCallId, staleTime: 60_000 }
    )
  );
  const draft = draft_q.data;
  if (!gesture || !draft || proposed.length === 0 || sameStrokes(draft, proposed)) return null;
  return () => {
    const source = localFixSource(gesture, latest, saved, proposed).source;
    return buildDraftEdit(source, initialStrokes(source), []);
  };
}

/**
 * Stateful controller for `GestureReviewDialog`: fetches review data, executes per-gesture
 * mutations (capturing gesture id & label per call so rapid stepping never drifts), and wires
 * keyboard actions.
 */
function useReviewDialogController(
  session: ReviewSession,
  onSessionChange: SetReviewSession,
  popupRef: RefObject<HTMLDivElement | null>,
  editorRef: RefObject<DraftEditorControls | null>
) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const refreshGesture = useRefreshGesture();

  const gestureId = session.gestureIds[session.index]!;
  const total = session.gestureIds.length;
  const hasPrev = session.index > 0;
  const hasNext = session.index < total - 1;

  const [tab, setTab] = useState<ReviewTab>('review');
  const [steerText, setSteerText] = useState('');
  // the action outlives `open`, so the dialog keeps its text while it closes
  const [confirm, setConfirm] = useState<{ action: 'accept' | 'reject'; open: boolean }>({
    action: 'reject',
    open: false
  });
  const closeConfirm = () => setConfirm((prev) => ({ ...prev, open: false }));
  const [seenGestureId, setSeenGestureId] = useState(gestureId);
  if (seenGestureId !== gestureId) {
    setSeenGestureId(gestureId);
    setTab('review');
    setSteerText('');
    closeConfirm();
  }

  const review_q = useQuery(
    trpc.agents.gesture_review.queryOptions(reviewInput(session, gestureId), {
      retry: false,
      // show what was preloaded at once, but always check for a newer proposal
      staleTime: 0,
      // another font of the same gesture replaces this one once it is loaded
      placeholderData: (prev) => (prev?.gesture.id === gestureId ? prev : undefined),
      refetchInterval: (query) => {
        const d = query.state.data;
        if (!d) return false;
        return d.has_active_batch_run || d.chats.some((c) => c.streaming) ? 2500 : false;
      }
    })
  );

  const data = review_q.data;
  usePreloadNeighbours(session, data !== undefined);
  const view = deriveReviewView(data);
  const { gesture, latest, saved, proposed, runActive, glyphChanged, changedSinceRun } = view;

  const currentBg = useGlyphBackground(gesture ?? null);
  const proposalBg = useGlyphBackground(latest?.proposal ?? null);

  const [publishDrafts] = usePublishDrafts();

  const settle = useCallback(
    (settledGestureId: number, acceptedStrokes?: Gesture[]) => {
      // the proposal is gone right away, not when the refetch lands: another A or R meanwhile
      // (on the last gesture, or after stepping back) must not send it again
      queryClient.setQueryData(
        trpc.agents.gesture_review.queryKey(reviewInput(session, settledGestureId)),
        (prev) =>
          prev && {
            ...prev,
            latest_proposal: null,
            gesture: {
              ...prev.gesture,
              gestures: acceptedStrokes ?? prev.gesture.gestures,
              variant_exists: prev.gesture.variant_exists || acceptedStrokes !== undefined
            }
          }
      );
      refreshGesture(settledGestureId);
      onSessionChange((prev) => advanceSessionAfterSettle(prev, settledGestureId));
    },
    [onSessionChange, queryClient, refreshGesture, session, trpc]
  );

  const acceptBatch_mut = useMutation(trpc.agents.accept_batch_item.mutationOptions());
  const rejectBatch_mut = useMutation(trpc.agents.reject_batch_item.mutationOptions());
  const applyChat_mut = useMutation(trpc.agents.apply_gesture.mutationOptions());
  const steer_mut = useMutation({ mutationFn: postSteerRequest });

  const acceptPending = acceptBatch_mut.isPending || applyChat_mut.isPending;
  const rejectPending = rejectBatch_mut.isPending;
  // (or another font is still loading: what is shown is the one before)
  const busy = acceptPending || rejectPending || review_q.isPlaceholderData;
  // a steer on its way will replace this proposal
  const agentBusy = runActive || steer_mut.isPending;
  const canAccept =
    !!gesture && !!latest && !glyphChanged && !changedSinceRun && !agentBusy && !busy;
  const canReject = latest?.kind === 'batch' && !agentBusy && !busy;
  const canFix = !!latest || saved.length > 0;

  const selectFont = (font: FontFamily) =>
    onSessionChange((prev) => prev && withReviewFont(prev, gestureId, font));

  const goPrev = () => {
    if (hasPrev) onSessionChange((prev) => (prev ? { ...prev, index: prev.index - 1 } : null));
  };
  const goNext = () => {
    if (hasNext) onSessionChange((prev) => (prev ? { ...prev, index: prev.index + 1 } : null));
  };

  const handleAccept = () => {
    if (!canAccept || !gesture || !latest) return;
    const capturedId = gesture.id;
    const capturedText = gesture.text;
    const callbacks = {
      onSuccess: () => {
        toast.success(`Saved ${capturedText}`);
        settle(capturedId, latest.proposal.gestures);
      },
      onError: (error: { message: string }) => {
        toast.error(error.message);
        // it may have failed because what is shown here is out of date
        refreshGesture(capturedId);
      }
    };
    if (latest.kind === 'batch') {
      acceptBatch_mut.mutate(
        {
          item_id: latest.item_id,
          expected_tool_call_id: latest.tool_call_id,
          set_current: publishDrafts
        },
        callbacks
      );
      return;
    }
    applyChat_mut.mutate(
      {
        chat_id: latest.chat_id,
        tool_call_id: latest.tool_call_id,
        replace_existing: true,
        expected_revision: expectedRevisionOf(gesture),
        set_current: publishDrafts
      },
      callbacks
    );
  };

  /** Accepts right away; asks first only when fixes in the open editor would be lost. */
  const requestAccept = () => {
    if (editorRef.current?.isDirty()) setConfirm({ action: 'accept', open: true });
    else handleAccept();
  };

  const { token: playToken, playAll } = usePlayTogether();
  const canPlay = tab === 'fix' || (tab === 'review' && proposed.length + saved.length > 0);
  const handlePlay = () => {
    if (tab === 'fix') editorRef.current?.togglePlay();
    else playAll();
  };

  const requestReject = () => setConfirm({ action: 'reject', open: true });
  const handleReject = () => {
    if (!canReject || !gesture || latest?.kind !== 'batch') return;
    const capturedId = gesture.id;
    const capturedText = gesture.text;
    rejectBatch_mut.mutate(
      { item_id: latest.item_id },
      {
        onSuccess: () => {
          toast.success(`Rejected ${capturedText}`);
          settle(capturedId);
        },
        onError: (error) => toast.error(error.message)
      }
    );
  };

  const activeChatId = view.activeChatId;

  const savedOrderEdit = useSavedOrderEdit(gesture, latest, saved, proposed);

  const sendSteer = (input: { text: string; draftEdit?: DraftEditData }) => {
    if (steer_mut.isPending || runActive) return;
    if (!input.text && !input.draftEdit) return;
    const capturedId = gestureId;
    steer_mut.mutate(
      {
        gesture_id: capturedId,
        font_family: gesture?.font_family,
        chat_id: activeChatId,
        text: input.text,
        // a text steer after Save order: show the agent the saved order, or it re-proposes its trace
        draft_edit: input.draftEdit ?? savedOrderEdit?.(),
        batch_id: session.batchId ?? latest?.batch_id ?? undefined
      },
      {
        onSuccess: () => {
          if (input.draftEdit) setTab('review');
          else setSteerText('');
          toast.success('Sent to agent — working in the background');
          // the review, the board and the sidebar pick up "working" now and poll until it lands
          refreshGesture(capturedId);
        },
        onError: (error) => toast.error(error.message)
      }
    );
  };
  const saveOrder = useSaveOrder({
    gesture,
    latest,
    onSaved: () => setTab('review')
  });

  useEffect(() => {
    // a control that disables (Accept while it saves, the steer field while it sends) drops the focus,
    // and the shortcuts with it: keep it in the dialog
    const popup = popupRef.current;
    const focused = document.activeElement;
    if (!popup || (focused !== document.body && !focused?.matches(':disabled'))) return;
    if (focused === document.body || popup.contains(focused)) popup.focus({ preventScroll: true });
  }, [tab, gestureId, busy, agentBusy, saveOrder.pending, popupRef]);

  const handleSteer = () => sendSteer({ text: steerText.trim() });
  const handleSendEdit = (edit: DraftEditData, note: string) =>
    sendSteer({ text: note, draftEdit: edit });

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const insideDialog = event.target instanceof Node && event.currentTarget.contains(event.target);
    const action = resolveReviewShortcut({
      key: event.key,
      defaultPrevented: event.defaultPrevented,
      repeat: event.repeat,
      hasModifier: event.metaKey || event.ctrlKey || event.altKey,
      insideDialog,
      isEditable: isEditableElement(event.target),
      inTabList: isInsideTabList(event.target),
      hasNext,
      hasPrev,
      canAccept,
      canReject,
      canFix: canFix && tab !== 'fix',
      canPlay,
      inFixTab: tab === 'fix',
      hasUnsavedFix: editorRef.current?.isDirty() ?? false
    });
    if (!action) return;
    event.preventDefault();
    if (action === 'next') goNext();
    else if (action === 'prev') goPrev();
    else if (action === 'accept') requestAccept();
    else if (action === 'reject') requestReject();
    else if (action === 'fix') setTab('fix');
    else if (action === 'play') handlePlay();
  };

  return {
    gestureId,
    total,
    hasPrev,
    hasNext,
    tab,
    setTab,
    steerText,
    setSteerText,
    confirm,
    closeConfirm,
    review_q,
    data,
    gesture,
    latest,
    saved,
    proposed,
    runActive,
    currentBg,
    proposalBg,
    glyphChanged,
    changedSinceRun,
    acceptPending,
    rejectPending,
    steerPending: steer_mut.isPending,
    busy,
    canAccept,
    canReject,
    canFix,
    playToken,
    playAll,
    activeChatId,
    hasPractice: view.hasPractice,
    reviewTabLabel: view.reviewTabLabel,
    goPrev,
    goNext,
    selectFont,
    handleAccept,
    requestAccept,
    requestReject,
    handleReject,
    handleSteer,
    handleSendEdit,
    handleSaveOrder: saveOrder.save,
    saveOrderPending: saveOrder.pending,
    hasChat: activeChatId !== null,
    handleKeyDown
  };
}

/**
 * Run-First Review Dialog: opens in place over the sidebar or batch board, puts the latest
 * generated proposal front and center, supports instant 1-click Accept & Next (A), Reject (R),
 * Fix (F), replay (P), stepping (J/K) over preloaded neighbours,
 * inline background steering (`/api/agents/steer`), Practice sandbox, Notes, and revision Undo.
 */
export function GestureReviewDialog({
  session,
  onSessionChange,
  onClose
}: {
  session: ReviewSession;
  onSessionChange: SetReviewSession;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const popupRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<DraftEditorControls>(null);
  const c = useReviewDialogController(session, onSessionChange, popupRef, editorRef);
  const replay = useReplayPrefs();

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        ref={popupRef}
        onKeyDown={c.handleKeyDown}
        className="flex max-h-[94dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl"
      >
        <ReviewHeader
          gestureId={c.gestureId}
          gesture={c.gesture}
          latest={c.latest}
          savedCount={c.saved.length}
          runActive={c.runActive}
          activeChatId={c.activeChatId}
          index={session.index}
          total={c.total}
          onOpenChat={(chatId) => {
            onClose();
            void navigate({ to: '/admin/agents/$chatId', params: { chatId } });
          }}
          onSelectFont={session.batchId === undefined ? c.selectFont : undefined}
        />

        <Tabs
          value={c.tab}
          onValueChange={(value) =>
            c.setTab(
              value === 'fix' || value === 'practice' || value === 'details' ? value : 'review'
            )
          }
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="border-b border-border/60 bg-muted/20 px-4 py-1.5">
            <TabsList>
              <TabsTrigger value="review">{c.reviewTabLabel}</TabsTrigger>
              <TabsTrigger value="fix" disabled={!c.canFix}>
                <PencilRulerIcon />
                Fix
                <KeyHint className="ml-0.5">F</KeyHint>
              </TabsTrigger>
              <TabsTrigger value="practice" disabled={!c.hasPractice}>
                Practice
              </TabsTrigger>
              <TabsTrigger value="details">
                Notes &amp; History
                {c.gesture?.variant_exists ? ` (v${c.gesture.revision})` : ''}
              </TabsTrigger>
            </TabsList>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
            <ReviewTabsBody
              // a failed background check keeps what is already shown
              isError={c.review_q.isError && !c.data}
              errorMessage={c.review_q.error?.message}
              data={c.data}
              tab={c.tab}
              saved={c.saved}
              proposed={c.proposed}
              currentBg={c.currentBg}
              proposalBg={c.proposalBg}
              glyphChanged={c.glyphChanged}
              changedSinceRun={c.changedSinceRun}
              runActive={c.runActive}
              steerText={c.steerText}
              onSteerTextChange={c.setSteerText}
              steerPending={c.steerPending}
              onSubmitSteer={c.handleSteer}
              onSendEdit={c.handleSendEdit}
              hasChat={c.hasChat}
              saveOrderPending={c.saveOrderPending}
              onSaveOrder={c.handleSaveOrder}
              replay={replay.prefs}
              onReplayChange={replay.update}
              playToken={c.playToken}
              onPlay={c.playAll}
              editorRef={editorRef}
              onClose={onClose}
              onSelectSibling={(id) => onSessionChange({ gestureIds: [id], index: 0 })}
            />
          </div>
        </Tabs>

        <ReviewFooter
          total={c.total}
          hasPrev={c.hasPrev}
          hasNext={c.hasNext}
          hasProposal={!!c.latest}
          canAccept={c.canAccept}
          canReject={c.canReject}
          acceptPending={c.acceptPending}
          rejectPending={c.rejectPending}
          busy={c.busy}
          isDraft={c.gesture?.is_draft ?? false}
          onPrev={c.goPrev}
          onNext={c.goNext}
          onAccept={c.requestAccept}
          onReject={c.requestReject}
          onClose={onClose}
        />

        <AlertDialog open={c.confirm.open} onOpenChange={(open) => !open && c.closeConfirm()}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {c.confirm.action === 'reject'
                  ? `Reject proposal for ${c.gesture?.text ?? 'this gesture'}?`
                  : 'Accept without your fixes?'}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {c.confirm.action === 'reject'
                  ? 'Your currently saved strokes stay untouched. The proposal stays in its chat if you want to apply it later.'
                  : 'The changes in the Fix tab are not saved. Accepting saves the proposal as it was before them.'}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() => {
                  c.closeConfirm();
                  if (c.confirm.action === 'accept') c.handleAccept();
                  else c.handleReject();
                }}
              >
                {c.confirm.action === 'reject' ? 'Reject' : 'Accept anyway'}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}
