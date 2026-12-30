import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowLeftIcon, RefreshCwIcon, Trash2Icon } from 'lucide-react';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import { matchesCategory, type CategoryFilter } from '~/agents/gesture_review';
import { WORD_BATCH_ITEM_STATUS_META } from '~/agents/word_batch';
import { LipiSearchInput, useLipiTyping } from '~/components/LipiSearchInput';
import { Button } from '~/components/ui/button';
import { Skeleton } from '~/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '~/components/ui/tabs';
import { cn } from '~/lib/utils';
import { formatDuration, formatEta, formatUsd } from '../batches/batch_format';
import { BatchProgress } from '../batches/BatchProgress';
import { BatchStatePill } from '../batches/BatchStatePill';
import { BatchTitleEditor } from '../batches/BatchTitleEditor';
import { InfoPopover } from '../batches/InfoPopover';
import { modelLabel } from '../batches/model_label';
import { useSearchTokens } from '../batches/use_batch_search';
import { FilterSelect } from '../gesture_hub/FilterSelect';
import { timeAgo } from '../gesture_hub/time';
import { MobileHistoryButton } from '../sidebar/AgentsSidebar';
import { AutoAcceptPill } from './AutoAcceptPill';
import { ConfirmDialog } from './ConfirmDialog';
import { hasCoupledImages, imageModeLabel } from './coupled_image';
import { CoupledImagesBar } from './CoupledImagesBar';
import { useWordBatchActions } from './use_word_batch_actions';
import {
  autoTab,
  categoryChoices,
  lessonMatches,
  pollInterval,
  tabOfStatus,
  type BoardTab
} from './word_batch_filters';
import {
  batchInput,
  invalidateProposals,
  invalidateWordBatch,
  type WordBatchDetail
} from './word_batch_queries';
import {
  advanceAfterSettle,
  proposalsOutdated,
  waitingVersions,
  type WordReviewSession
} from './word_review';
import { WordBatchReviewDialog, type ReviewDrafts } from './WordBatchReviewDialog';
import { WordDoneList, WordRunList } from './WordItemLists';
import { WordReviewBoard } from './WordReviewBoard';

const TABS = [
  { value: 'review', label: 'Review Board' },
  { value: 'runs', label: 'Runs & Issues' },
  { value: 'done', label: 'Done' }
] as const satisfies { value: BoardTab; label: string }[];

/** The batch, polled while anything runs, and its proposals, downloaded only when they change. */
function useWordBatch(batchId: number) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const batch_q = useQuery(
    trpc.agents.get_word_batch.queryOptions(batchInput(batchId), {
      retry: false,
      staleTime: 5000,
      refetchInterval: (query) => {
        const data = query.state.data;
        return data ? pollInterval(data) : false;
      }
    })
  );
  const proposals_q = useQuery(
    trpc.agents.word_batch_proposals.queryOptions({ batch_id: batchId }, { retry: 1 })
  );

  const versions = batch_q.data ? waitingVersions(batch_q.data.items) : null;
  const loaded = proposals_q.data !== undefined;
  useEffect(() => {
    if (versions === null || !loaded) return;
    const batch = queryClient.getQueryData(
      trpc.agents.get_word_batch.queryKey(batchInput(batchId))
    );
    const proposals = queryClient.getQueryData(
      trpc.agents.word_batch_proposals.queryKey({ batch_id: batchId })
    );
    if (batch && proposalsOutdated(batch.items, proposals ?? [])) {
      void invalidateProposals(queryClient, trpc, batchId);
    }
  }, [batchId, versions, loaded, queryClient, trpc]);

  return { batch_q, proposals_q };
}

function BatchHeader({ batch, counts }: Pick<WordBatchDetail, 'batch' | 'counts'>) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState<'cancel' | 'delete' | null>(null);
  const active = counts.queued + counts.running > 0;
  const { word_config: config } = batch;
  const batchId = batch.id;
  const refresh = () => {
    void invalidateWordBatch(queryClient, trpc, batchId);
    void invalidateProposals(queryClient, trpc, batchId);
  };

  const rename_mut = useMutation(
    trpc.agents.rename_word_batch.mutationOptions({
      onSuccess: () => {
        refresh();
        toast.success('Batch renamed');
      },
      onError: (error) => toast.error(error.message)
    })
  );
  const cancel_mut = useMutation(
    trpc.agents.cancel_word_batch.mutationOptions({
      onSuccess: () => {
        refresh();
        setConfirm(null);
        toast.success('Batch cancelled');
      },
      onError: (error) => toast.error(error.message)
    })
  );
  const delete_mut = useMutation(
    trpc.agents.delete_word_batch.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: trpc.agents.list_word_batches.queryKey() });
        void queryClient.invalidateQueries({ queryKey: trpc.agents.list_chats.queryKey() });
        toast.success('Batch deleted');
        void navigate({ to: '/admin/agents/batches', search: { kind: 'words' } });
      },
      onError: (error) => toast.error(error.message)
    })
  );

  return (
    <header className="flex items-center gap-2 border-b border-border/70 px-3 py-2">
      <MobileHistoryButton />
      <Button
        render={<Link to="/admin/agents/batches" search={{ kind: 'words' }} />}
        nativeButton={false}
        size="icon-sm"
        variant="ghost"
        aria-label="Back to word batches"
        title="Back to word batches"
      >
        <ArrowLeftIcon />
      </Button>
      <BatchTitleEditor
        batchId={batchId}
        title={batch.title}
        pending={rename_mut.isPending}
        onRename={(title, done) =>
          rename_mut.mutate({ batch_id: batchId, title }, { onSuccess: done })
        }
      />
      {batch.auto_accept ? (
        <span className="max-sm:hidden">
          <AutoAcceptPill />
        </span>
      ) : null}
      <BatchStatePill batch={{ ...counts, cancelled_at: batch.cancelled_at }} />
      <InfoPopover
        label="Details of this batch"
        rows={[
          { label: 'Model', value: modelLabel(batch.model) },
          { label: 'Runs at once', value: batch.parallelism },
          {
            label: 'Accepted words',
            value: config.apply_mode === 'replace' ? 'Replace' : 'Append'
          },
          { label: 'Auto-accept', value: batch.auto_accept ? 'On' : 'Off' },
          { label: 'Letter plaques', value: config.create_plaque_if_empty ? 'On' : 'Off' },
          { label: 'Reuse image/audio', value: config.reuse_cross_lesson_media ? 'On' : 'Off' },
          { label: 'Images', value: imageModeLabel(config) },
          { label: 'Started by', value: batch.user_name ?? 'Admin' },
          { label: 'Created', value: new Date(batch.created_at).toLocaleString() },
          batch.cancelled_at && {
            label: 'Cancelled',
            value: new Date(batch.cancelled_at).toLocaleString()
          }
        ]}
        footer={<p className="text-xs whitespace-pre-wrap text-muted-foreground">{batch.prompt}</p>}
      />
      {active ? (
        <Button size="sm" variant="destructive" onClick={() => setConfirm('cancel')}>
          Cancel
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          className="text-destructive hover:text-destructive"
          onClick={() => setConfirm('delete')}
        >
          <Trash2Icon />
          Delete
        </Button>
      )}
      <ConfirmDialog
        open={confirm === 'cancel'}
        title="Cancel this batch?"
        description="Queued runs are dropped and running ones are stopped. Lessons already finished keep their state."
        cancelLabel="Keep running"
        actionLabel="Cancel batch"
        destructive
        pending={cancel_mut.isPending}
        onConfirm={() => cancel_mut.mutate({ batch_id: batchId })}
        onClose={() => setConfirm(null)}
      />
      <ConfirmDialog
        open={confirm === 'delete'}
        title="Delete this batch?"
        description="The batch, its proposals and its runs’ chats are deleted. Words already saved to lessons stay. This cannot be undone."
        cancelLabel="Keep batch"
        actionLabel="Delete batch"
        destructive
        pending={delete_mut.isPending}
        onConfirm={() => delete_mut.mutate({ batch_id: batchId })}
        onClose={() => setConfirm(null)}
      />
    </header>
  );
}

function BatchSummary({ batch, counts, eta_seconds }: Omit<WordBatchDetail, 'items'>) {
  const finished = counts.total - counts.queued - counts.running;
  const average = formatDuration(counts.avg_seconds);
  const eta = formatEta(eta_seconds);
  return (
    <section className="flex flex-col gap-2 rounded-xl border border-border/70 p-3">
      <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
        <span>
          <span className="font-medium text-foreground">{finished}</span>/{counts.total} runs
          finished
        </span>
        {eta ? <span className="text-blue-700 dark:text-blue-400">{eta} left</span> : null}
        <span>
          <span className="font-medium text-foreground">{formatUsd(counts.cost)}</span> spent
          {batch.budget_usd === null ? '' : ` of ${formatUsd(batch.budget_usd)}`}
        </span>
        {average ? <span>{average} per run</span> : null}
        <span className="ml-auto">{timeAgo(batch.created_at)}</span>
      </p>
      <BatchProgress counts={counts} meta={WORD_BATCH_ITEM_STATUS_META} />
      {hasCoupledImages(batch) ? <CoupledImagesBar batch={batch} /> : null}
    </section>
  );
}

/** Why nothing is on the board. */
function boardEmptyMessage(input: { waiting: number; active: boolean }) {
  if (input.waiting > 0) return 'No lesson to review matches these filters.';
  if (input.active) return 'Nothing to review yet. Words show up here as the runs finish.';
  return 'Nothing left to review.';
}

function WordBatchWorkspace({
  data,
  batch_q,
  proposals_q
}: { data: WordBatchDetail } & ReturnType<typeof useWordBatch>) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { batch, counts, items } = data;
  const batchId = batch.id;

  /** Null follows the batch: to the board as soon as there is something to review */
  const [pickedTab, setPickedTab] = useState<BoardTab | null>(null);
  const [sawProposals, setSawProposals] = useState(false);
  if (counts.proposed > 0 && !sawProposals) setSawProposals(true);
  const tab = pickedTab ?? autoTab(counts, sawProposals);

  const [category, setCategory] = useState<CategoryFilter>('all');
  const [query, setQuery] = useState('');
  const typing = useLipiTyping('agent_batch_search');
  const tokens = useSearchTokens(query, typing.enabled ? typing.script : null);

  const [session, setSession] = useState<WordReviewSession | null>(null);
  // kept here, so that closing the dialog does not lose edits
  const [drafts, setDrafts] = useState<ReviewDrafts>({});
  const actions = useWordBatchActions(batchId, (itemId, isWaiting) =>
    setSession((prev) => advanceAfterSettle(prev, itemId, isWaiting))
  );
  const rerun_mut = useMutation(
    trpc.agents.rerun_word_batch_items.mutationOptions({
      onSuccess: ({ requeued }) => {
        void invalidateWordBatch(queryClient, trpc, batchId);
        toast.success(`Requeued ${requeued} ${requeued === 1 ? 'run' : 'runs'}`);
      },
      onError: (error) => toast.error(error.message)
    })
  );

  const byId = new Map(items.map((item) => [item.id, item]));
  const isWaiting = (itemId: number) => byId.get(itemId)?.status === 'proposed';
  const shown = items.filter(
    (item) =>
      matchesCategory(item.category_id, category) &&
      lessonMatches({ id: item.text_lesson_id, text: item.text, text_key: item.text_key }, tokens)
  );
  const shownIds = new Set(shown.map((item) => item.id));
  const inTab = (value: BoardTab) => shown.filter((item) => tabOfStatus(item.status) === value);
  const proposals = proposals_q.data ?? [];
  const reviewRows = proposals.filter((row) => shownIds.has(row.id) && isWaiting(row.id));
  const categories = categoryChoices(
    items.map((item) => ({ category_id: item.category_id, category_name: item.category }))
  );
  const refreshing = batch_q.isFetching || proposals_q.isFetching;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <BatchHeader batch={batch} counts={counts} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-4">
          <BatchSummary batch={batch} counts={counts} eta_seconds={data.eta_seconds} />

          <div className="flex flex-wrap items-center gap-2">
            <Tabs
              value={tab}
              onValueChange={(value) =>
                setPickedTab(TABS.find((option) => option.value === value)?.value ?? null)
              }
            >
              <TabsList>
                {TABS.map(({ value, label }) => (
                  <TabsTrigger key={value} value={value}>
                    {label}
                    <span className="ml-1 text-xs text-muted-foreground tabular-nums">
                      {inTab(value).length}
                    </span>
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            <LipiSearchInput
              value={query}
              onChange={setQuery}
              typing={typing}
              placeholder="Find lessons (ka, गि …)"
              className="min-w-52 flex-1"
            />
            {categories.length > 2 ? (
              <FilterSelect
                label="Category"
                value={String(category)}
                options={categories.map(({ value, label, count }) => ({
                  value: String(value),
                  label: value === 'all' ? 'All categories' : label,
                  count
                }))}
                onChange={(value) =>
                  setCategory(value === 'all' || value === 'none' ? value : Number(value))
                }
                className="min-w-40"
              />
            ) : null}
            <Button
              size="icon-sm"
              variant="outline"
              aria-label="Refresh batch"
              title="Refresh the batch and its proposals"
              onClick={() => {
                void invalidateWordBatch(queryClient, trpc, batchId);
                void invalidateProposals(queryClient, trpc, batchId);
              }}
            >
              <RefreshCwIcon className={cn(refreshing && 'animate-spin')} />
            </Button>
          </div>

          {tab === 'review' && proposals_q.isError ? (
            <p role="alert" className="text-sm text-destructive">
              Couldn’t load the proposals: {proposals_q.error.message}
            </p>
          ) : null}
          {tab === 'review' ? (
            <WordReviewBoard
              config={batch.word_config}
              rows={reviewRows}
              itemOf={(itemId) => byId.get(itemId)}
              isWaiting={isWaiting}
              loading={proposals_q.isFetching && inTab('review').length > 0}
              emptyMessage={boardEmptyMessage({
                waiting: counts.proposed,
                active: counts.queued + counts.running > 0
              })}
              actions={actions}
              onOpen={(itemId) => setSession({ itemIds: reviewRows.map((row) => row.id), itemId })}
            />
          ) : tab === 'runs' ? (
            <WordRunList
              items={inTab('runs')}
              rerunPending={rerun_mut.isPending}
              onRerun={(itemIds) => rerun_mut.mutate({ batch_id: batchId, item_ids: itemIds })}
              onRerunAll={(itemIds) =>
                rerun_mut.mutate({
                  batch_id: batchId,
                  // unfiltered, the server also picks up queued runs whose message was lost
                  item_ids: shown.length === items.length ? undefined : itemIds
                })
              }
            />
          ) : (
            <WordDoneList items={inTab('done')} actions={actions} />
          )}
        </div>
      </div>

      {session ? (
        <WordBatchReviewDialog
          batch={batch}
          session={session}
          onStep={(itemId) => setSession({ ...session, itemId })}
          onClose={() => setSession(null)}
          itemOf={(itemId) => byId.get(itemId)}
          isWaiting={isWaiting}
          row={proposals.find((row) => row.id === session.itemId)}
          actions={actions}
          drafts={drafts}
          onDraftsChange={setDrafts}
        />
      ) : null}
    </div>
  );
}

/**
 * The workspace of a word batch: its Review Board (shown by itself once proposals arrive), the
 * runs with their problems, and what is done.
 */
export function WordBatchPage({ batchId }: { batchId: number }) {
  const { batch_q, proposals_q } = useWordBatch(batchId);
  // a failed poll keeps what is on show
  if (batch_q.data) {
    return <WordBatchWorkspace data={batch_q.data} batch_q={batch_q} proposals_q={proposals_q} />;
  }
  if (batch_q.isError) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-sm text-muted-foreground">
        {batch_q.error.message}
        <Button
          render={<Link to="/admin/agents/batches" search={{ kind: 'words' }} />}
          nativeButton={false}
          size="sm"
          variant="outline"
        >
          <ArrowLeftIcon />
          Word batches
        </Button>
      </div>
    );
  }
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-6">
      <Skeleton className="h-10 w-64" />
      <Skeleton className="h-20 w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}
