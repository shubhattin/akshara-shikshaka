import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  CheckIcon,
  ChevronRightIcon,
  ExpandIcon,
  MessagesSquareIcon,
  SparklesIcon,
  TriangleAlertIcon,
  XIcon,
  ZapIcon
} from 'lucide-react';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import type { AppRouter } from '~/api/trpc_router';
import { isSignTransferToolCallId } from '~/agents/batch';
import { GesturePreview } from '~/components/gesture/GesturePreview';
import { ReplayControls, useReplayPrefs } from '~/components/gesture/ReplayControls';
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
import { Button, buttonVariants } from '~/components/ui/button';
import { Checkbox } from '~/components/ui/checkbox';
import { Skeleton } from '~/components/ui/skeleton';
import { Spinner } from '~/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '~/components/ui/tabs';
import { cn } from '~/lib/utils';
import { get_script_from_id } from '~/state/lang_list';
import type { inferRouterOutputs } from '@trpc/server';
import { useGlyphBackground } from '../gesture/use_glyph_background';
import { useReviewDialog } from '../review/ReviewDialogContext';
import { invalidateBatch } from './batch_invalidate';
import {
  REVIEW_VIEWS,
  defaultReviewView,
  groupProposals,
  type ReviewGroup,
  type ReviewView
} from './review_groups';

type RouterOutputs = inferRouterOutputs<AppRouter>;
type ProposalRow = RouterOutputs['agents']['batch_proposals'][number];

/** A proposal as grouping sees it: its akṣara, script and lesson order next to the row. */
type GroupedRow = {
  id: number;
  text: string;
  script_id: number;
  category_order: number | null;
  lesson_order: number | null;
  row: ProposalRow;
};

const scriptName = (scriptId: number) => get_script_from_id(scriptId) ?? String(scriptId);

const isConflictedProposal = (row: ProposalRow) =>
  row.based_on_revision !== null && row.current.revision !== row.based_on_revision;

const replacesSavedStrokes = (row: ProposalRow) =>
  row.current.gestures.some((g) => g.points.length > 0);

/** Bulk accepts skip proposals that conflict or that an agent is replacing right now. */
const isAcceptable = (row: ProposalRow) => !isConflictedProposal(row) && !row.replying;

const isCleanProposal = (row: ProposalRow) => !replacesSavedStrokes(row) && isAcceptable(row);

/**
 * Shared state and instant 1-click Accept / Reject actions for a batch proposal card or tile.
 */
function useProposalReview(row: ProposalRow, batchId: number) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const savedNow = [...row.current.gestures]
    .sort((a, b) => a.index - b.index)
    .filter((gesture) => gesture.points.length > 0);
  const proposed = [...row.proposal.gestures]
    .sort((a, b) => a.index - b.index)
    .filter((gesture) => gesture.points.length > 0);
  const proposalBackground = useGlyphBackground(row.proposal);
  const currentBackground = useGlyphBackground(
    savedNow.length > 0
      ? {
          text: row.current.text,
          font_family: row.current.font_family,
          font_size: row.current.font_size,
          text_center_offset: row.current.text_center_offset
        }
      : null
  );
  const changedSinceRun =
    row.based_on_revision !== null && row.current.revision !== row.based_on_revision;
  const isTransfer = isSignTransferToolCallId(row.tool_call_id);
  /** The run's chat is replying (steered): its newer proposal replaces this one when it lands */
  const working = row.replying;

  const accept_mut = useMutation(
    trpc.agents.accept_batch_item.mutationOptions({
      onSuccess: () => {
        invalidateBatch(queryClient, trpc, batchId);
        toast.success(`Saved ${row.current.text}`);
      },
      onError: (error) => toast.error(error.message)
    })
  );
  const reject_mut = useMutation(
    trpc.agents.reject_batch_item.mutationOptions({
      onSuccess: () => {
        invalidateBatch(queryClient, trpc, batchId);
        toast.success(`Rejected ${row.current.text}`);
      },
      onError: (error) => toast.error(error.message)
    })
  );

  return {
    savedNow,
    proposed,
    proposalBackground,
    currentBackground,
    changedSinceRun,
    isTransfer,
    accept: () => accept_mut.mutate({ item_id: row.id }),
    reject: () => reject_mut.mutate({ item_id: row.id }),
    working,
    acceptPending: accept_mut.isPending,
    rejectPending: reject_mut.isPending,
    busy: accept_mut.isPending || reject_mut.isPending || working
  };
}

function WorkingBadge() {
  return (
    <span
      role="status"
      title="An agent is working on a new version; it replaces this proposal when it lands"
      className="inline-flex items-center gap-1 rounded-md border border-primary/40 bg-background/90 px-1.5 py-px text-[10.5px] leading-4 font-medium text-primary"
    >
      <Spinner className="size-2.5" />
      Agent working…
    </span>
  );
}

function changedSinceRunText(row: ProposalRow) {
  return `Saved again since the run (now v${row.current.revision}, run saw v${row.based_on_revision}): compare before applying.`;
}

/**
 * Full side-by-side proposal card for the Flat view. Clicking Review opens the Run-First Dialog.
 */
function ReviewCard({
  row,
  batchId,
  selected,
  onToggle,
  onOpenDialog,
  onRequestAccept,
  onRequestReject
}: {
  row: ProposalRow;
  batchId: number;
  selected: boolean;
  onToggle: () => void;
  onOpenDialog: () => void;
  onRequestAccept: (row: ProposalRow, accept: () => void) => void;
  onRequestReject: (row: ProposalRow, reject: () => void) => void;
}) {
  const review = useProposalReview(row, batchId);
  const { savedNow, proposed } = review;
  const { prefs } = useReplayPrefs();

  return (
    <li className="flex flex-col gap-2 rounded-xl border border-border/70 p-3">
      <div className="flex items-center gap-2">
        <Checkbox
          checked={selected}
          onCheckedChange={(next) => next !== selected && onToggle()}
          aria-label={`Select ${row.current.text}`}
        />
        <span className="w-6 text-center text-lg leading-none">{row.current.text}</span>
        <button
          type="button"
          onClick={onOpenDialog}
          className="min-w-0 flex-1 cursor-pointer truncate text-left text-sm font-medium text-foreground hover:text-primary"
        >
          {scriptName(row.current.script_id)} #{row.text_gesture_id} · v{row.current.revision}
        </button>
        {review.isTransfer ? (
          <span
            title="Zero-LLM deterministic sign transfer"
            className="inline-flex items-center gap-0.5 rounded-full border border-emerald-500/40 px-1.5 py-px text-[10px] font-medium text-emerald-700 dark:text-emerald-400"
          >
            <ZapIcon className="size-2.5" />
            Transfer
          </span>
        ) : null}
        {review.working ? <WorkingBadge /> : null}
        {row.chat_id ? (
          <Link
            to="/admin/agents/$chatId"
            params={{ chatId: row.chat_id }}
            className="text-xs text-muted-foreground underline decoration-dotted underline-offset-2 hover:text-primary"
          >
            chat
          </Link>
        ) : null}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <figure className="flex min-w-0 flex-col gap-1">
          <figcaption className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
            Saved now · {savedNow.length} strokes
          </figcaption>
          {savedNow.length > 0 ? (
            <GesturePreview
              gestures={savedNow}
              backgroundSrc={review.currentBackground}
              onInspect={onOpenDialog}
              speed={prefs.speed}
              showStrokeOrder={prefs.numbers}
            />
          ) : (
            <p className="flex aspect-square items-center justify-center rounded-lg border border-dashed text-xs text-muted-foreground">
              No strokes yet
            </p>
          )}
        </figure>
        <figure className="flex min-w-0 flex-col gap-1">
          <figcaption className="text-[11px] font-semibold tracking-wide text-primary uppercase">
            Proposal · {proposed.length} strokes
          </figcaption>
          <div className={cn('transition-opacity', review.working && 'opacity-50')}>
            <GesturePreview
              gestures={proposed}
              backgroundSrc={review.proposalBackground}
              onInspect={onOpenDialog}
              speed={prefs.speed}
              showStrokeOrder={prefs.numbers}
            />
          </div>
        </figure>
      </div>
      <p className="text-sm text-foreground/90">{row.proposal.summary}</p>
      {review.changedSinceRun ? (
        <p className="flex items-start gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/5 px-2 py-1.5 text-xs text-amber-700 dark:text-amber-300">
          <TriangleAlertIcon className="size-3.5 shrink-0 translate-y-px" />
          {changedSinceRunText(row)}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={review.busy || review.changedSinceRun}
          onClick={() => onRequestAccept(row, review.accept)}
        >
          {review.acceptPending ? <Spinner /> : <CheckIcon />}
          Accept
        </Button>
        <Button size="sm" variant="outline" onClick={onOpenDialog}>
          <ExpandIcon />
          Review
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={review.busy}
          onClick={() => onRequestReject(row, review.reject)}
        >
          {review.rejectPending ? <Spinner /> : null}
          Reject
        </Button>
      </div>
    </li>
  );
}

const iconLink = cn(
  buttonVariants({ variant: 'ghost', size: 'icon-xs' }),
  'text-muted-foreground no-underline'
);

/**
 * Compact proposal tile for the By-base / By-sign Series Board. Clicking the preview or Review
 * opens the Run-First Review Dialog preloaded with the whole group starting at this tile.
 */
function ReviewTile({
  row,
  batchId,
  selected,
  onToggle,
  onOpenDialog,
  onRequestAccept,
  onRequestReject
}: {
  row: ProposalRow;
  batchId: number;
  selected: boolean;
  onToggle: () => void;
  onOpenDialog: () => void;
  onRequestAccept: (row: ProposalRow, accept: () => void) => void;
  onRequestReject: (row: ProposalRow, reject: () => void) => void;
}) {
  const review = useProposalReview(row, batchId);
  const replacing = review.savedNow.length > 0;
  const text = row.current.text;
  const { prefs } = useReplayPrefs();

  return (
    <li
      className={cn(
        'flex min-w-0 flex-col gap-1.5 rounded-lg border p-2 transition-colors',
        selected ? 'border-primary/50 bg-primary/5' : 'border-border/70',
        (review.changedSinceRun || replacing) && 'border-amber-500/50'
      )}
    >
      <div className="flex items-center gap-1.5">
        <Checkbox
          checked={selected}
          onCheckedChange={(next) => next !== selected && onToggle()}
          aria-label={`Select ${text}`}
        />
        <button
          type="button"
          onClick={onOpenDialog}
          className="min-w-0 cursor-pointer truncate text-base leading-none font-medium hover:text-primary"
        >
          {text}
        </button>
        <span
          className="ml-auto inline-flex shrink-0 items-center gap-0.5 text-[10.5px] text-muted-foreground tabular-nums"
          title={
            review.isTransfer
              ? `Zero-LLM sign transfer · ${review.proposed.length} strokes`
              : `LLM trace · ${review.proposed.length} strokes`
          }
        >
          {review.isTransfer ? (
            <ZapIcon className="size-3 text-emerald-600 dark:text-emerald-400" />
          ) : (
            <SparklesIcon className="size-3 text-primary/70" />
          )}
          {review.proposed.length}s
        </span>
      </div>
      <div className="relative">
        <GesturePreview
          size="thumb"
          gestures={review.proposed}
          backgroundSrc={review.proposalBackground}
          onInspect={onOpenDialog}
          showStrokeOrder={prefs.numbers}
          className={cn('transition-opacity', review.working && 'opacity-50')}
        />
        {replacing || review.changedSinceRun || review.working ? (
          <div className="pointer-events-none absolute top-1 left-1 flex flex-col items-start gap-1">
            {review.working ? <WorkingBadge /> : null}
            {review.changedSinceRun ? (
              <span
                title={changedSinceRunText(row)}
                className="pointer-events-auto inline-flex items-center gap-1 rounded-md border border-amber-500/50 bg-background/90 px-1 py-px text-[10px] leading-4 font-medium text-amber-700 dark:text-amber-300"
              >
                <TriangleAlertIcon className="size-3" />v{row.based_on_revision}→v
                {row.current.revision}
              </span>
            ) : null}
            {replacing ? (
              <span
                title={`Replaces ${review.savedNow.length} saved strokes — click to compare in dialog`}
                className="pointer-events-auto rounded-md border border-amber-500/40 bg-background/90 px-1 py-px text-[10px] leading-4 font-medium text-amber-700 dark:text-amber-300"
              >
                Replaces {review.savedNow.length}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="mt-auto flex items-center gap-1">
        <Button
          size="xs"
          disabled={review.busy || review.changedSinceRun}
          onClick={() => onRequestAccept(row, review.accept)}
          title="Accept & save"
        >
          {review.acceptPending ? <Spinner /> : <CheckIcon />}
          Accept
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          disabled={review.busy}
          onClick={() => onRequestReject(row, review.reject)}
          aria-label={`Reject ${text}`}
          title="Reject"
        >
          {review.rejectPending ? <Spinner /> : <XIcon />}
        </Button>
        <span className="flex-1" />
        <Button
          size="icon-xs"
          variant="ghost"
          onClick={onOpenDialog}
          aria-label={`Review ${text}`}
          title="Open in review dialog"
          className="text-muted-foreground"
        >
          <ExpandIcon />
        </Button>
        {row.chat_id ? (
          <Link
            to="/admin/agents/$chatId"
            params={{ chatId: row.chat_id }}
            className={iconLink}
            aria-label={`Chat of ${text}`}
            title="Open chat"
          >
            <MessagesSquareIcon />
          </Link>
        ) : null}
      </div>
    </li>
  );
}

function groupTitle(group: ReviewGroup<GroupedRow>) {
  return group.kind === 'standalone' ? 'Standalone' : group.label;
}

/**
 * One series or sign group: heading with checkbox, transfer/replace summary, `Step through`
 * (opens the Run-First Review Dialog on this group), and 1-click `Accept group`.
 */
function ReviewGroupSection({
  group,
  batchId,
  selected,
  setSelected,
  onAccept,
  onOpenGroupDialog,
  onRequestAccept,
  onRequestReject,
  pending,
  disabled
}: {
  group: ReviewGroup<GroupedRow>;
  batchId: number;
  selected: ReadonlySet<number>;
  setSelected: (ids: number[], on: boolean) => void;
  onAccept: (ids: number[]) => void;
  onOpenGroupDialog: (startIndex: number) => void;
  onRequestAccept: (row: ProposalRow, accept: () => void) => void;
  onRequestReject: (row: ProposalRow, reject: () => void) => void;
  pending: boolean;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(true);
  const ids = group.items.map((item) => item.id);
  const acceptableIds = group.items.filter((item) => isAcceptable(item.row)).map((item) => item.id);
  const picked = ids.filter((id) => selected.has(id));
  const pickedAcceptable = acceptableIds.filter((id) => selected.has(id));
  const all = picked.length === ids.length;
  const replacing = group.items.filter((item) => replacesSavedStrokes(item.row)).length;
  const transferred = group.items.filter((item) =>
    isSignTransferToolCallId(item.row.tool_call_id)
  ).length;
  const title = groupTitle(group);
  const acceptIds = picked.length > 0 ? pickedAcceptable : acceptableIds;

  return (
    <section className="flex flex-col gap-2">
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-muted/50 px-2.5 py-1.5">
        <Checkbox
          checked={all}
          indeterminate={picked.length > 0 && !all}
          onCheckedChange={(next) => setSelected(ids, next === true)}
          aria-label={`Select ${title} · ${scriptName(group.script_id)}`}
        />
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="flex min-w-0 cursor-pointer items-center gap-1.5 text-left"
        >
          <ChevronRightIcon
            className={cn(
              'size-4 shrink-0 text-muted-foreground transition-transform',
              open && 'rotate-90'
            )}
          />
          <span
            className={cn(
              'leading-none font-medium',
              group.kind === 'standalone' ? 'text-sm' : 'text-lg'
            )}
          >
            {title}
          </span>
          <span className="truncate text-xs text-muted-foreground">
            · {scriptName(group.script_id)}
          </span>
        </button>
        <span className="text-xs text-muted-foreground tabular-nums">
          {picked.length > 0 ? `${picked.length} of ${ids.length}` : ids.length}
        </span>
        {transferred > 0 ? (
          <span className="inline-flex items-center gap-0.5 rounded-md border border-emerald-500/40 px-1.5 py-px text-[10px] leading-4 font-medium text-emerald-700 dark:text-emerald-400">
            <ZapIcon className="size-2.5" />
            {transferred} transferred
          </span>
        ) : null}
        {replacing > 0 ? (
          <span
            title="Proposals that replace strokes saved now"
            className="rounded-md border border-amber-500/40 px-1.5 py-px text-[10px] leading-4 font-medium text-amber-700 dark:text-amber-300"
          >
            {replacing} replace saved
          </span>
        ) : null}
        <div className="ml-auto flex items-center gap-1.5">
          <Button size="xs" variant="ghost" onClick={() => onOpenGroupDialog(0)}>
            <ExpandIcon />
            Step through
          </Button>
          <Button
            size="xs"
            variant={picked.length > 0 ? 'default' : 'outline'}
            disabled={disabled || acceptIds.length === 0}
            onClick={() => onAccept(acceptIds)}
            title={
              picked.length > 0 && !all
                ? 'Accept the selected non-conflicting proposals in this group'
                : 'Accept every non-conflicting proposal in this group'
            }
          >
            {pending ? <Spinner /> : <CheckIcon />}
            {picked.length > 0 && !all
              ? `Accept selected (${acceptIds.length})`
              : `Accept group (${acceptIds.length})`}
          </Button>
        </div>
      </header>
      {open ? (
        <ul className="grid list-none grid-cols-2 gap-2 p-0 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
          {group.items.map((item, idx) => (
            <ReviewTile
              key={item.id}
              row={item.row}
              batchId={batchId}
              selected={selected.has(item.id)}
              onToggle={() => setSelected([item.id], !selected.has(item.id))}
              onOpenDialog={() => onOpenGroupDialog(idx)}
              onRequestAccept={onRequestAccept}
              onRequestReject={onRequestReject}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

type PendingConfirm =
  | {
      kind: 'bulk_accept';
      ids: number[];
      key: string;
      replacingCount: number;
    }
  | {
      kind: 'single_accept';
      text: string;
      proposedCount: number;
      savedCount: number;
      run: () => void;
    }
  | {
      kind: 'single_reject';
      text: string;
      run: () => void;
    };

/**
 * The Series Review Board of a batch: grouped by base, by sign, or flat. Supports confirmed
 * Accept / Reject, Accept group, Accept all clean, and opening any tile or group inside the
 * Run-First Review Dialog with J/K keyboard stepping.
 */
export function BatchReviewGrid({
  batchId,
  visibleIds,
  active = false
}: {
  batchId: number;
  visibleIds: ReadonlySet<number>;
  active?: boolean;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { openReview } = useReviewDialog();
  const proposals_q = useQuery(
    trpc.agents.batch_proposals.queryOptions(
      { batch_id: batchId },
      {
        // poll while runs go on, and while a steered chat replies (its tile updates in place)
        refetchInterval: (query) =>
          active || query.state.data?.some((row) => row.replying) ? 4000 : false
      }
    )
  );
  const replay = useReplayPrefs();
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [pickedView, setPickedView] = useState<ReviewView | null>(null);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);

  const bulk_mut = useMutation(trpc.agents.accept_batch_item.mutationOptions());

  const rows = useMemo(
    () =>
      (proposals_q.data ?? []).flatMap((row): GroupedRow[] =>
        row.status === 'proposed' && visibleIds.has(row.id)
          ? [
              {
                id: row.id,
                text: row.current.text,
                script_id: row.current.script_id,
                category_order: row.category_order,
                lesson_order: row.lesson_order,
                row
              }
            ]
          : []
      ),
    [proposals_q.data, visibleIds]
  );

  const defaultView = useMemo(
    () =>
      defaultReviewView(
        (proposals_q.data ?? []).flatMap((row) =>
          visibleIds.has(row.id)
            ? [{ id: row.id, text: row.current.text, script_id: row.current.script_id }]
            : []
        )
      ),
    [proposals_q.data, visibleIds]
  );
  const view = pickedView ?? defaultView;
  const groups = useMemo(() => groupProposals(rows, view), [rows, view]);
  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedRows = rows.filter((row) => selected.has(row.id));
  const cleanRows = useMemo(() => rows.filter((entry) => isCleanProposal(entry.row)), [rows]);

  const setSelected = (ids: number[], on: boolean) =>
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return [...next];
    });

  const acceptIds = async (ids: number[], key: string) => {
    if (ids.length === 0) return;
    setPendingKey(key);
    let ok = 0;
    const accepted: number[] = [];
    const failed: number[] = [];
    let firstError = '';
    for (const itemId of ids) {
      try {
        await bulk_mut.mutateAsync({ item_id: itemId });
        ok += 1;
        accepted.push(itemId);
      } catch (error) {
        failed.push(itemId);
        if (!firstError && error instanceof Error) firstError = error.message;
      }
    }
    setSelectedIds((current) => [
      ...new Set([...current.filter((id) => !accepted.includes(id)), ...failed])
    ]);
    setPendingKey(null);
    invalidateBatch(queryClient, trpc, batchId);
    if (failed.length === 0) toast.success(`Accepted ${ok} proposals`);
    else
      toast.error(`Accepted ${ok}; ${failed.length} failed (still selected)`, {
        description: firstError || undefined
      });
  };

  const rowById = useMemo(() => new Map(rows.map((entry) => [entry.id, entry.row])), [rows]);

  const requestBulkAccept = (ids: number[], key: string) => {
    const valid = ids.filter((id) => {
      const row = rowById.get(id);
      return row !== undefined && isAcceptable(row);
    });
    if (valid.length === 0) return;
    const replacingCount = valid.filter((id) => {
      const row = rowById.get(id);
      return row !== undefined && replacesSavedStrokes(row);
    }).length;
    setPendingConfirm({ kind: 'bulk_accept', ids: valid, key, replacingCount });
  };

  const requestSingleAccept = (row: ProposalRow, run: () => void) => {
    const savedCount = row.current.gestures.filter((g) => g.points.length > 0).length;
    const proposedCount = row.proposal.gestures.filter((g) => g.points.length > 0).length;
    setPendingConfirm({
      kind: 'single_accept',
      text: row.current.text,
      proposedCount,
      savedCount,
      run
    });
  };

  const requestSingleReject = (row: ProposalRow, run: () => void) => {
    setPendingConfirm({ kind: 'single_reject', text: row.current.text, run });
  };

  if (proposals_q.isPending) {
    return (
      <div className="grid gap-3 sm:grid-cols-2">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-64 w-full" />
        ))}
      </div>
    );
  }
  if (rows.length === 0) {
    return (
      <p className="py-10 text-center text-sm text-muted-foreground">
        No proposals waiting for review.
      </p>
    );
  }
  const allSelected = selectedRows.length === rows.length;
  const bulkPending = pendingKey !== null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Checkbox
          checked={allSelected}
          indeterminate={selectedRows.length > 0 && !allSelected}
          onCheckedChange={(next) => setSelectedIds(next === true ? rows.map((row) => row.id) : [])}
          aria-label="Select all proposals"
        />
        <span className="flex-1 text-xs text-muted-foreground">
          {selectedRows.length > 0
            ? `${selectedRows.length} of ${rows.length} selected`
            : `${rows.length} proposals`}
        </span>
        <ReplayControls prefs={replay.prefs} onChange={replay.update} />
        <Tabs
          value={view}
          onValueChange={(value) =>
            setPickedView(REVIEW_VIEWS.find((v) => v.value === value)?.value ?? 'flat')
          }
        >
          <TabsList aria-label="Group proposals">
            {REVIEW_VIEWS.map((option) => (
              <TabsTrigger key={option.value} value={option.value} className="px-2 text-xs">
                {option.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {selectedRows.length > 0 ? (
          <Button
            size="sm"
            disabled={bulkPending}
            onClick={() =>
              requestBulkAccept(
                selectedRows.map((row) => row.id),
                'selected'
              )
            }
          >
            {pendingKey === 'selected' ? <Spinner /> : <CheckIcon />}
            Accept selected ({selectedRows.length})
          </Button>
        ) : cleanRows.length > 0 ? (
          <Button
            size="sm"
            disabled={bulkPending}
            onClick={() =>
              requestBulkAccept(
                cleanRows.map((row) => row.id),
                'clean'
              )
            }
            title="Accept all proposals for empty gestures that haven't conflicted"
          >
            {pendingKey === 'clean' ? <Spinner /> : <CheckIcon />}
            Accept all clean ({cleanRows.length})
          </Button>
        ) : null}
      </div>

      {view === 'flat' ? (
        <ul className="grid list-none gap-3 p-0 sm:grid-cols-2">
          {(groups[0]?.items ?? rows).map(({ id, row }, idx, list) => (
            <ReviewCard
              key={id}
              row={row}
              batchId={batchId}
              selected={selected.has(id)}
              onToggle={() => setSelected([id], !selected.has(id))}
              onOpenDialog={() =>
                openReview({
                  gestureIds: list.map((r) => r.row.text_gesture_id),
                  index: idx,
                  batchId
                })
              }
              onRequestAccept={requestSingleAccept}
              onRequestReject={requestSingleReject}
            />
          ))}
        </ul>
      ) : (
        groups.map((group) => (
          <ReviewGroupSection
            key={group.key}
            group={group}
            batchId={batchId}
            selected={selected}
            setSelected={setSelected}
            onAccept={(ids) => requestBulkAccept(ids, group.key)}
            onOpenGroupDialog={(startIndex) =>
              openReview({
                gestureIds: group.items.map((item) => item.row.text_gesture_id),
                index: startIndex,
                batchId
              })
            }
            onRequestAccept={requestSingleAccept}
            onRequestReject={requestSingleReject}
            pending={pendingKey === group.key}
            disabled={bulkPending}
          />
        ))
      )}

      <AlertDialog
        open={pendingConfirm !== null}
        onOpenChange={(open) => !open && setPendingConfirm(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingConfirm?.kind === 'single_reject'
                ? `Reject proposal for ${pendingConfirm.text}?`
                : pendingConfirm?.kind === 'single_accept'
                  ? pendingConfirm.savedCount > 0
                    ? `Replace saved strokes of ${pendingConfirm.text}?`
                    : `Accept proposal for ${pendingConfirm.text}?`
                  : pendingConfirm && pendingConfirm.replacingCount > 0
                    ? `Replace saved strokes on ${pendingConfirm.replacingCount} ${pendingConfirm.replacingCount === 1 ? 'gesture' : 'gestures'}?`
                    : `Accept ${pendingConfirm?.ids.length ?? 0} proposals?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingConfirm?.kind === 'single_reject'
                ? 'Your currently saved strokes stay untouched. The proposal stays in its chat if you want to apply it later.'
                : pendingConfirm?.kind === 'single_accept'
                  ? pendingConfirm.savedCount > 0
                    ? `The ${pendingConfirm.savedCount} saved strokes are replaced by the ${pendingConfirm.proposedCount} proposed ones and go live immediately. The previous version stays in history.`
                    : `Saves the ${pendingConfirm.proposedCount} proposed strokes and makes them live immediately.`
                  : pendingConfirm
                    ? pendingConfirm.replacingCount > 0
                      ? `${pendingConfirm.ids.length} proposals will be saved immediately; ${pendingConfirm.replacingCount} overwrite existing saved strokes (previous versions stay in history).`
                      : `${pendingConfirm.ids.length} proposals will be saved and go live immediately.`
                    : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant={
                pendingConfirm?.kind === 'single_reject' ||
                (pendingConfirm?.kind === 'single_accept' && pendingConfirm.savedCount > 0) ||
                (pendingConfirm?.kind === 'bulk_accept' && pendingConfirm.replacingCount > 0)
                  ? 'destructive'
                  : 'default'
              }
              onClick={() => {
                if (!pendingConfirm) return;
                const action = pendingConfirm;
                setPendingConfirm(null);
                if (action.kind === 'bulk_accept') void acceptIds(action.ids, action.key);
                else action.run();
              }}
            >
              {pendingConfirm?.kind === 'single_reject'
                ? 'Reject'
                : pendingConfirm?.kind === 'single_accept'
                  ? pendingConfirm.savedCount > 0
                    ? 'Replace & save'
                    : 'Accept & save'
                  : `Accept (${pendingConfirm?.ids.length ?? 0})`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
