import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  CheckIcon,
  CopyIcon,
  PencilIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  Trash2Icon,
  Undo2Icon,
  XIcon
} from 'lucide-react';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import type { AppRouter } from '~/api/trpc_router';
import { isSignTransferToolCallId, type BatchItemStatus } from '~/agents/batch';
import { matchesCategory, type CategoryFilter } from '~/agents/gesture_review';
import { agent_model_id_schema, AGENT_MODELS } from '~/agents/models';
import { useReplayPrefs } from '~/components/gesture/ReplayControls';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '~/components/ui/alert-dialog';
import { LazyGestureThumb } from '~/components/gesture/LazyGestureThumb';
import { Button } from '~/components/ui/button';
import { Input } from '~/components/ui/input';
import { Skeleton } from '~/components/ui/skeleton';
import { Spinner } from '~/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '~/components/ui/tabs';
import { cn } from '~/lib/utils';
import { fontLabel } from '~/state/font_scripts';
import { get_script_from_id } from '~/state/lang_list';
import type { inferRouterOutputs } from '@trpc/server';
import { MobileHistoryButton } from '../sidebar/AgentsSidebar';
import { timeAgo } from '../gesture_hub/time';
import { useReviewDialog } from '../review/ReviewDialogContext';
import { BatchProgress } from './BatchProgress';
import { formatBatchReuseSummary } from './BatchReusePanel';
import { BatchReviewGrid } from './BatchReviewGrid';
import { FilterSelect, type FilterOption } from '../gesture_hub/FilterSelect';
import { FontPill } from '../gesture_hub/FontPill';
import { BatchStatusBadge } from './BatchStatusBadge';
import { formatDuration, formatEta, formatUsd, runSeconds } from './batch_format';
import { invalidateBatch } from './batch_invalidate';
import { InfoPopover } from './InfoPopover';
import { useRestoreItem } from './use_restore_item';

type RouterOutputs = inferRouterOutputs<AppRouter>;
type BatchDetail = RouterOutputs['agents']['get_batch'];
type BatchItem = BatchDetail['items'][number];

type BoardTab = 'review' | 'runs' | 'done';

const RUN_STATUSES = new Set<BatchItemStatus>([
  'queued',
  'running',
  'failed',
  'no_proposal',
  'cancelled'
]);
const DONE_STATUSES = new Set<BatchItemStatus>(['applied', 'rejected', 'superseded']);

/** Label of a stored model, or the raw id when it no longer exists. */
function modelLabel(model: string): string {
  const parsed = agent_model_id_schema.safeParse(model);
  return parsed.success ? AGENT_MODELS[parsed.data].label : model;
}

/** Where an item's chat is, as a link or a short reason there is none. */
function ItemChatLink({ item }: { item: BatchItem }) {
  if (item.chat_id) {
    return (
      <Link
        to="/admin/agents/$chatId"
        params={{ chatId: item.chat_id }}
        className="underline decoration-dotted underline-offset-2 hover:text-primary"
      >
        Open chat{item.chat_streaming ? ' (replying)' : ''}
      </Link>
    );
  }
  if (isSignTransferToolCallId(item.tool_call_id)) return <span>Transferred · no chat</span>;
  const settled =
    item.status === 'proposed' ||
    item.status === 'applied' ||
    item.status === 'rejected' ||
    item.status === 'superseded';
  return <span>{settled ? 'Chat deleted' : 'No chat yet'}</span>;
}

/** An item's run stats and ids, behind the ⓘ button. */
function ItemInfo({ item }: { item: BatchItem }) {
  const duration = formatDuration(runSeconds(item.started_at, item.finished_at));
  return (
    <InfoPopover
      label={`Details of ${item.text}`}
      rows={[
        { label: 'Gesture', value: `#${item.text_gesture_id}` },
        { label: 'Font', value: fontLabel(item.font_family) },
        {
          label: 'Saved now',
          value: item.variant_exists ? `v${item.current_revision}` : 'New font variant'
        },
        { label: 'Attempts', value: item.attempts },
        duration && { label: 'Run time', value: duration },
        { label: 'Cost', value: formatUsd(item.cost) },
        isSignTransferToolCallId(item.tool_call_id) && {
          label: 'Source',
          value: 'Transferred (no LLM)'
        },
        item.applied_revision !== null && { label: 'Saved as', value: `v${item.applied_revision}` },
        item.reviewed_at && {
          label: 'Reviewed',
          value: new Date(item.reviewed_at).toLocaleString()
        },
        item.qstash_message_id && {
          label: 'QStash',
          value: (
            <button
              type="button"
              title={`Copy QStash message id ${item.qstash_message_id}`}
              aria-label={`Copy QStash message id for ${item.text}`}
              className="inline-flex max-w-full cursor-pointer items-center gap-1 truncate rounded px-0.5 font-mono text-[11px] hover:bg-muted"
              onClick={() => {
                void navigator.clipboard
                  .writeText(item.qstash_message_id ?? '')
                  .then(() => toast.success('Message id copied'))
                  .catch(() => toast.error('Copy failed'));
              }}
            >
              <CopyIcon className="size-3 shrink-0" />
              <span className="truncate">{item.qstash_message_id}</span>
            </button>
          )
        }
      ]}
      footer={
        <span className="flex gap-3 text-xs text-muted-foreground">
          <ItemChatLink item={item} />
          <Link
            to="/gestures/edit/$id"
            params={{ id: String(item.text_gesture_id) }}
            search={{ font: item.font_family }}
            target="_blank"
            className="underline decoration-dotted underline-offset-2 hover:text-primary"
          >
            Open in editor
          </Link>
        </span>
      }
    />
  );
}

/** A run that is going, or ended without a proposal: its state, error and Re-run. */
function BatchItemRow({
  item,
  showFont,
  rerunPending,
  onRerun,
  onOpenReview
}: {
  item: BatchItem;
  /** The batch mixes fonts, so each row names its own */
  showFont: boolean;
  rerunPending: boolean;
  onRerun: () => void;
  onOpenReview: () => void;
}) {
  const rerunnable =
    item.status === 'failed' ||
    item.status === 'no_proposal' ||
    item.status === 'cancelled' ||
    item.stuck;
  return (
    <li className="flex items-center gap-3 rounded-lg border border-border/60 px-3 py-2">
      <button
        type="button"
        onClick={onOpenReview}
        className="w-8 cursor-pointer text-center text-xl leading-none hover:text-primary"
        title="Open in review dialog"
      >
        {item.text}
      </button>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="flex flex-wrap items-center gap-x-2 text-sm">
          <button
            type="button"
            onClick={onOpenReview}
            className="cursor-pointer font-medium text-foreground hover:text-primary"
          >
            {get_script_from_id(item.script_id) ?? item.script_id}
          </button>
          <span
            title={
              item.variant_exists
                ? 'Saved version of this font'
                : 'Accepting a proposal adds this font to the gesture'
            }
            className="text-xs text-muted-foreground tabular-nums"
          >
            {item.variant_exists ? `v${item.current_revision}` : 'new'}
          </span>
          {showFont ? <FontPill font={item.font_family} short /> : null}
          <BatchStatusBadge status={item.status} stuck={item.stuck} />
          {item.category ? (
            <span className="text-xs text-muted-foreground">{item.category}</span>
          ) : null}
        </p>
        {item.error ? (
          <p className="truncate text-xs text-destructive" title={item.error}>
            {item.error}
          </p>
        ) : null}
      </div>
      <ItemInfo item={item} />
      {rerunnable ? (
        <Button size="sm" variant="outline" disabled={rerunPending} onClick={onRerun}>
          {rerunPending ? <Spinner className="size-3.5" /> : <RotateCcwIcon />}
          Re-run
        </Button>
      ) : null}
    </li>
  );
}

/** A settled item (applied, rejected, superseded) as a card with its saved strokes. */
function DoneItemCard({
  item,
  showFont,
  onOpenReview,
  restoring,
  onRestore
}: {
  item: BatchItem;
  showFont: boolean;
  onOpenReview: () => void;
  restoring: boolean;
  onRestore: () => void;
}) {
  const restorable = item.status === 'rejected' || item.status === 'superseded';
  const { prefs } = useReplayPrefs();
  return (
    <li className="group relative flex flex-col gap-2 rounded-xl border border-border/60 bg-card/40 p-2 transition-colors focus-within:border-primary/60 hover:border-border hover:bg-card">
      <LazyGestureThumb
        id={item.text_gesture_id}
        text={item.text}
        strokes={item.strokes}
        version={item.gesture_updated_at}
        fontFamily={item.font_family}
        onInspect={onOpenReview}
        playable
        speed={prefs.speed}
        className="w-full"
      />
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onOpenReview}
          title="Open in review dialog"
          className="min-w-0 flex-1 cursor-pointer truncate text-left text-sm font-medium text-foreground after:absolute after:inset-0 after:rounded-xl hover:text-primary focus-visible:outline-none"
        >
          <span className="mr-1.5 text-base">{item.text}</span>
          <span className="text-xs text-muted-foreground">
            {get_script_from_id(item.script_id) ?? item.script_id}
          </span>
        </button>
        <ItemInfo item={item} />
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <BatchStatusBadge status={item.status} stuck={item.stuck} />
        {showFont ? <FontPill font={item.font_family} short /> : null}
        {item.current_revision !== item.applied_revision && item.applied_revision !== null ? (
          <span
            className="text-[11px] text-muted-foreground"
            title={
              item.variant_exists
                ? `Saved again since: now v${item.current_revision}`
                : 'This font was deleted from the gesture since'
            }
          >
            {item.variant_exists ? 'edited since' : 'deleted since'}
          </span>
        ) : null}
        {restorable ? (
          <Button
            size="xs"
            variant="outline"
            className="relative z-10 ml-auto"
            disabled={restoring}
            title="Put this proposal back on the Review Board to review it again"
            onClick={onRestore}
          >
            {restoring ? <Spinner className="size-3" /> : <Undo2Icon />}
            Back to review
          </Button>
        ) : null}
      </div>
    </li>
  );
}

/** The Runs & Issues rows, or the Done tab's cards. */
function ItemList({
  tab,
  rows,
  showFont,
  rerunPending,
  onRerun,
  onOpenReview
}: {
  tab: 'runs' | 'done';
  rows: BatchItem[];
  showFont: boolean;
  rerunPending: boolean;
  onRerun: (item: BatchItem) => void;
  onOpenReview: (index: number) => void;
}) {
  const restore = useRestoreItem();
  if (rows.length === 0) {
    return <p className="py-10 text-center text-sm text-muted-foreground">Nothing here.</p>;
  }
  if (tab === 'done') {
    return (
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
        {rows.map((item, index) => (
          <DoneItemCard
            key={item.id}
            item={item}
            showFont={showFont}
            onOpenReview={() => onOpenReview(index)}
            restoring={restore.pending && restore.pendingId === item.id}
            onRestore={() => restore.restore(item.id, item.text)}
          />
        ))}
      </ul>
    );
  }
  return (
    <ul className="flex flex-col gap-1">
      {rows.map((item, index) => (
        <BatchItemRow
          key={item.id}
          item={item}
          showFont={showFont}
          rerunPending={rerunPending}
          onRerun={() => onRerun(item)}
          onOpenReview={() => onOpenReview(index)}
        />
      ))}
    </ul>
  );
}

/** Inline title editor for a batch header. */
function BatchTitleEditor({ batchId, title }: { batchId: number; title: string }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');

  const rename_mut = useMutation(
    trpc.agents.rename_batch.mutationOptions({
      onSuccess: () => {
        invalidateBatch(queryClient, trpc, batchId);
        setEditing(false);
        toast.success('Batch renamed');
      },
      onError: (error) => toast.error(error.message)
    })
  );

  if (!editing) {
    return (
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <h1 className="truncate text-sm font-semibold">{title || `Batch #${batchId}`}</h1>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Edit batch title"
          title="Edit batch title"
          onClick={() => {
            setDraft(title);
            setEditing(true);
          }}
        >
          <PencilIcon className="size-3.5 text-muted-foreground" />
        </Button>
      </div>
    );
  }

  return (
    <form
      className="flex min-w-0 flex-1 items-center gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        const next = draft.trim();
        if (!next) {
          toast.error('Title cannot be empty.');
          return;
        }
        if (next === title) {
          setEditing(false);
          return;
        }
        rename_mut.mutate({ batch_id: batchId, title: next });
      }}
    >
      <Input
        value={draft}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setEditing(false);
        }}
        maxLength={120}
        placeholder={`Batch #${batchId}`}
        aria-label="Batch title"
        autoFocus
        disabled={rename_mut.isPending}
        className="h-7 max-w-sm text-sm"
      />
      <Button
        type="submit"
        size="icon-xs"
        disabled={rename_mut.isPending || draft.trim() === ''}
        aria-label="Save batch title"
        title="Save"
      >
        {rename_mut.isPending ? <Spinner className="size-3" /> : <CheckIcon className="size-3.5" />}
      </Button>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        disabled={rename_mut.isPending}
        onClick={() => setEditing(false)}
        aria-label="Cancel editing title"
        title="Cancel"
      >
        <XIcon className="size-3.5" />
      </Button>
    </form>
  );
}

function autoTabOf(counts: BatchDetail['counts'], sawProposals: boolean): BoardTab {
  if (counts.proposed > 0 || sawProposals) return 'review';
  return counts.queued + counts.running + counts.failed > 0 ? 'runs' : 'done';
}

/** Script and category choices, each with how many batch items it covers. */
function filterOptions(items: BatchDetail['items'], script: number | 'all') {
  const scriptOptions: FilterOption[] = [
    { value: 'all', label: 'All scripts', count: items.length },
    ...[...new Set(items.map((item) => item.script_id))]
      .sort((a, b) => a - b)
      .map((id) => ({
        value: String(id),
        label: get_script_from_id(id) ?? String(id),
        count: items.filter((item) => item.script_id === id).length
      }))
  ];
  const inScript = items.filter((item) => script === 'all' || item.script_id === script);
  const categories = [
    ...new Map(
      items.flatMap((item) =>
        item.category_id === null ? [] : ([[item.category_id, item.category ?? '']] as const)
      )
    )
  ];
  const categoryOptions: FilterOption[] = [
    { value: 'all', label: 'All categories', count: inScript.length },
    ...categories.map(([id, name]) => ({
      value: String(id),
      label: name,
      count: inScript.filter((item) => item.category_id === id).length
    })),
    {
      value: 'none',
      label: 'Uncategorized',
      count: inScript.filter((item) => item.category_id === null).length
    }
  ];
  return { scriptOptions, categoryOptions };
}

function BatchSummary({
  batch,
  counts,
  etaSeconds
}: {
  batch: BatchDetail['batch'];
  counts: BatchDetail['counts'];
  etaSeconds: BatchDetail['eta_seconds'];
}) {
  const doneCount = counts.total - counts.queued - counts.running;
  const avg = formatDuration(counts.avg_seconds);
  const eta = formatEta(etaSeconds);
  const reuseSummary = formatBatchReuseSummary(batch.reuse_config);
  return (
    <section className="flex flex-col gap-2 rounded-xl border border-border/70 p-3">
      <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
        <span>
          {modelLabel(batch.model)} · {batch.parallelism} at once
        </span>
        {batch.font_family ? (
          <span className="sm:hidden">{fontLabel(batch.font_family)}</span>
        ) : null}
        <span>
          {formatUsd(counts.cost)} spent
          {batch.budget_usd === null ? '' : ` of ${formatUsd(batch.budget_usd)} budget`}
        </span>
        <span>
          {batch.user_name ?? 'Admin'} · {timeAgo(batch.created_at)}
        </span>
        {reuseSummary ? <span>{reuseSummary}</span> : null}
      </p>
      <BatchProgress counts={counts} />
      <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
        <span>
          <span className="font-medium text-foreground">{doneCount}</span>/{counts.total} done
        </span>
        {avg ? <span>avg run {avg}</span> : null}
        {eta ? <span>ETA {eta}</span> : null}
        {counts.last_finished_at ? (
          <span>last finished {timeAgo(counts.last_finished_at)}</span>
        ) : null}
      </p>
    </section>
  );
}

/**
 * The batch workspace: opens directly on the visual Series Review Board whenever proposals exist
 * (and automatically switches there as soon as proposals arrive unless the user picked another
 * tab), with Runs & Issues and Done tabs alongside it.
 */
export function BatchPage({ batchId }: { batchId: number }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { openReview } = useReviewDialog();
  /** Tab explicitly chosen by the user (null = follow batch lifecycle automatically). */
  const [userPickedTab, setUserPickedTab] = useState<BoardTab | null>(null);
  /** Once proposals appear, stay on Review Board even after the last one is accepted. */
  const [sawProposals, setSawProposals] = useState(false);
  const [script, setScript] = useState<number | 'all'>('all');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const batch_q = useQuery(
    trpc.agents.get_batch.queryOptions(
      { batch_id: batchId },
      {
        retry: false,
        refetchInterval: (query) => {
          const data = query.state.data;
          if (!data) return false;
          // runs going on, or a steered chat replying (its item comes back to the board)
          const working =
            data.counts.queued + data.counts.running > 0 ||
            data.items.some((item) => item.chat_streaming);
          return working ? 4000 : false;
        }
      }
    )
  );

  // Keep the Review Board proposals in sync whenever new items finish or settle.
  const proposedCount = batch_q.data?.counts.proposed;
  useEffect(() => {
    if (proposedCount === undefined) return;
    void queryClient.invalidateQueries({
      queryKey: trpc.agents.batch_proposals.queryKey({ batch_id: batchId })
    });
  }, [batchId, proposedCount, queryClient, trpc]);

  const refreshBatch = () => {
    void queryClient.invalidateQueries({
      queryKey: trpc.agents.get_batch.queryKey({ batch_id: batchId })
    });
    void queryClient.invalidateQueries({
      queryKey: trpc.agents.batch_proposals.queryKey({ batch_id: batchId })
    });
    void queryClient.invalidateQueries({ queryKey: trpc.agents.list_batches.queryKey() });
  };

  const cancel_mut = useMutation(
    trpc.agents.cancel_batch.mutationOptions({
      onSuccess: () => {
        invalidateBatch(queryClient, trpc, batchId);
        setConfirmCancel(false);
        toast.success('Batch cancelled');
      },
      onError: (error) => toast.error(error.message)
    })
  );
  const rerun_mut = useMutation(
    trpc.agents.rerun_batch_items.mutationOptions({
      onSuccess: (result) => {
        invalidateBatch(queryClient, trpc, batchId);
        toast.success(`Requeued ${result.requeued} runs`);
      },
      onError: (error) => toast.error(error.message)
    })
  );
  const delete_mut = useMutation(
    trpc.agents.delete_batch.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: trpc.agents.list_batches.queryKey() });
        void queryClient.invalidateQueries({ queryKey: trpc.agents.list_chats.queryKey() });
        void queryClient.invalidateQueries({ queryKey: trpc.agents.sidebar_gestures.queryKey() });
        setConfirmDelete(false);
        toast.success('Batch deleted');
        void navigate({ to: '/admin/agents/batches' });
      },
      onError: (error) => toast.error(error.message)
    })
  );

  if (batch_q.isError) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
        {batch_q.error.message}
      </div>
    );
  }
  if (!batch_q.data) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 py-6">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const { batch, counts, eta_seconds, items } = batch_q.data;
  const active = counts.queued + counts.running > 0;
  const stuckCount = items.filter((item) => item.stuck).length;
  const rerunnable = counts.failed + counts.no_proposal + counts.cancelled + stuckCount;

  const scoped = items.filter(
    (item) =>
      (script === 'all' || item.script_id === script) && matchesCategory(item.category_id, category)
  );
  const scopedIds = new Set(scoped.map((item) => item.id));
  const reviewItems = scoped.filter((item) => item.status === 'proposed');
  const runItems = scoped.filter((item) => RUN_STATUSES.has(item.status));
  const doneItems = scoped.filter((item) => DONE_STATUSES.has(item.status));

  if (counts.proposed > 0 && !sawProposals) {
    setSawProposals(true);
  }
  const tab = userPickedTab ?? autoTabOf(counts, sawProposals);

  const listRows = tab === 'runs' ? runItems : doneItems;

  const { scriptOptions, categoryOptions } = filterOptions(items, script);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-2 border-b border-border/70 px-3 py-2">
        <MobileHistoryButton />
        <BatchTitleEditor batchId={batch.id} title={batch.title} />
        {batch.font_family ? <FontPill font={batch.font_family} className="max-sm:hidden" /> : null}
        <Button
          size="icon-sm"
          variant="outline"
          aria-label="Refresh batch"
          title="Refresh batch status and proposals"
          onClick={refreshBatch}
        >
          <RefreshCwIcon className={cn(batch_q.isFetching && 'animate-spin')} />
        </Button>
        {rerunnable > 0 ? (
          <Button
            size="sm"
            variant="outline"
            disabled={rerun_mut.isPending}
            onClick={() => rerun_mut.mutate({ batch_id: batchId })}
          >
            {rerun_mut.isPending ? <Spinner className="size-3.5" /> : <RotateCcwIcon />}
            Re-run failed ({rerunnable})
          </Button>
        ) : null}
        {active ? (
          <Button size="sm" variant="destructive" onClick={() => setConfirmCancel(true)}>
            Cancel
          </Button>
        ) : (
          <Button
            size="sm"
            variant="outline"
            className="text-destructive hover:text-destructive"
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2Icon />
            Delete
          </Button>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 py-4">
          <BatchSummary batch={batch} counts={counts} etaSeconds={eta_seconds} />

          <div className="flex flex-wrap items-center gap-2">
            <Tabs
              value={tab}
              onValueChange={(value) =>
                setUserPickedTab(value === 'runs' || value === 'done' ? value : 'review')
              }
            >
              <TabsList>
                <TabsTrigger value="review">
                  Review Board
                  <span className="ml-1 text-xs text-muted-foreground tabular-nums">
                    {reviewItems.length}
                  </span>
                </TabsTrigger>
                <TabsTrigger value="runs">
                  Runs &amp; Issues
                  <span className="ml-1 text-xs text-muted-foreground tabular-nums">
                    {runItems.length}
                  </span>
                </TabsTrigger>
                <TabsTrigger value="done">
                  Done
                  <span className="ml-1 text-xs text-muted-foreground tabular-nums">
                    {doneItems.length}
                  </span>
                </TabsTrigger>
              </TabsList>
            </Tabs>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <FilterSelect
                label="Script"
                value={String(script)}
                options={scriptOptions}
                onChange={(value) => setScript(value === 'all' ? 'all' : Number(value))}
              />
              <FilterSelect
                label="Category"
                value={String(category)}
                options={categoryOptions}
                onChange={(value) =>
                  setCategory(value === 'all' || value === 'none' ? value : Number(value))
                }
                className="min-w-40"
              />
            </div>
          </div>

          {tab === 'review' ? (
            <BatchReviewGrid batchId={batchId} visibleIds={scopedIds} active={active} />
          ) : (
            <ItemList
              tab={tab}
              rows={listRows}
              showFont={batch.font_family === null}
              rerunPending={rerun_mut.isPending}
              onRerun={(item) => rerun_mut.mutate({ batch_id: batchId, item_ids: [item.id] })}
              onOpenReview={(index) =>
                openReview({
                  gestureIds: listRows.map((row) => row.text_gesture_id),
                  index,
                  batchId,
                  fonts: Object.fromEntries(
                    listRows.map((row) => [row.text_gesture_id, row.font_family])
                  )
                })
              }
            />
          )}
        </div>
      </div>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this batch?</AlertDialogTitle>
            <AlertDialogDescription>
              The batch and its runs&apos; chats are deleted. Gestures already saved or applied stay
              as they are. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={delete_mut.isPending}>Keep batch</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={delete_mut.isPending}
              onClick={() => delete_mut.mutate({ batch_id: batchId })}
            >
              {delete_mut.isPending ? <Spinner className="size-4" /> : null}
              Delete batch
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmCancel} onOpenChange={setConfirmCancel}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel this batch?</AlertDialogTitle>
            <AlertDialogDescription>
              Queued runs are dropped and running ones are stopped. Items already finished keep
              their state.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={cancel_mut.isPending}>Keep running</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={cancel_mut.isPending}
              onClick={() => cancel_mut.mutate({ batch_id: batchId })}
            >
              {cancel_mut.isPending ? <Spinner className="size-4" /> : null}
              Cancel batch
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
