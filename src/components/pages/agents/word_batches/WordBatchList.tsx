import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { SparklesIcon } from 'lucide-react';
import { useTRPC } from '~/api/client';
import type { BatchItemStatus } from '~/agents/batch';
import { WORD_BATCH_ITEM_STATUS_META } from '~/agents/word_batch';
import { LipiSearchInput, useLipiTyping } from '~/components/LipiSearchInput';
import { Button } from '~/components/ui/button';
import { Skeleton } from '~/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '~/components/ui/tabs';
import { useStoredValue } from '~/hooks/use_stored_value';
import { cn } from '~/lib/utils';
import { formatUsd } from '../batches/batch_format';
import { batchGroup, type BatchGroup } from '../batches/batch_search';
import { BatchProgress } from '../batches/BatchProgress';
import { BatchStatePill } from '../batches/BatchStatePill';
import { InfoPopover } from '../batches/InfoPopover';
import { modelLabel } from '../batches/model_label';
import { useSearchTokens } from '../batches/use_batch_search';
import { timeAgo } from '../gesture_hub/time';
import { useReviewDialog } from '../review/ReviewDialogContext';
import { MobileHistoryButton } from '../sidebar/AgentsSidebar';
import { AutoAcceptPill } from './AutoAcceptPill';
import { hasCoupledImages, imageModeLabel } from './coupled_image';
import { matchWordBatch } from './word_batch_filters';
import type { WordBatchRow } from './word_batch_queries';
import { WordImageStatusPill } from './WordImageStatusPill';

type ListFilter = BatchGroup | 'all';

const FILTERS = [
  { value: 'open', label: 'Open' },
  { value: 'completed', label: 'Completed' },
  { value: 'all', label: 'All' }
] as const satisfies { value: ListFilter; label: string }[];

const FILTER_KEY = 'agent_word_batch_list_filter';
/** Lessons shown on a card before "+N" */
const PREVIEW_ITEMS = 18;

const isFilter = (value: string | null): value is ListFilter =>
  FILTERS.some((filter) => filter.value === value);

function stripTone(status: BatchItemStatus) {
  switch (status) {
    case 'proposed':
      return 'border-amber-500/50 bg-amber-500/10 text-foreground';
    case 'failed':
    case 'no_proposal':
      return 'border-destructive/40 text-foreground/80';
    case 'applied':
      return 'border-emerald-500/30 bg-emerald-500/5 text-foreground/80';
    default:
      return 'border-border/60 text-foreground/80';
  }
}

/** The batch's lessons, coloured by where each stands; search hits come first, ringed. */
function LessonStrip({
  items,
  matched
}: {
  items: WordBatchRow['items'];
  matched: ReadonlySet<number>;
}) {
  const ordered = [
    ...items.filter((item) => matched.has(item.id)),
    ...items.filter((item) => !matched.has(item.id))
  ];
  const rest = ordered.length - PREVIEW_ITEMS;
  return (
    <ul className="flex flex-wrap gap-1" aria-label="Lessons in this batch">
      {ordered.slice(0, PREVIEW_ITEMS).map((item) => (
        <li
          key={item.id}
          title={`${item.text} · ${WORD_BATCH_ITEM_STATUS_META[item.status].label}`}
          className={cn(
            'grid h-7 min-w-7 place-items-center rounded-md border px-1 text-base leading-none',
            stripTone(item.status),
            matched.has(item.id) && 'ring-2 ring-primary/70'
          )}
        >
          {item.text}
        </li>
      ))}
      {rest > 0 ? (
        <li className="grid h-7 place-items-center px-1 text-xs text-muted-foreground tabular-nums">
          +{rest}
        </li>
      ) : null}
    </ul>
  );
}

function WordBatchCard({ batch, matched }: { batch: WordBatchRow; matched: ReadonlySet<number> }) {
  const done = batch.applied + batch.rejected + batch.superseded;
  const active = batch.queued + batch.running;
  const issues = batch.failed + batch.no_proposal;
  const title = batch.title || `Batch #${batch.id}`;
  return (
    <li className="group relative flex flex-col gap-2.5 rounded-xl border border-border/60 bg-card/40 p-3 transition-colors focus-within:border-primary/60 hover:border-border hover:bg-card">
      <div className="flex items-start gap-2">
        <Link
          to="/admin/agents/batches/words/$batchId"
          params={{ batchId: String(batch.id) }}
          className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground no-underline after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none"
        >
          {title}
        </Link>
        {batch.auto_accept ? <AutoAcceptPill /> : null}
        <BatchStatePill batch={batch} />
        <InfoPopover
          label={`Details of ${title}`}
          rows={[
            { label: 'Model', value: modelLabel(batch.model) },
            { label: 'Spent', value: formatUsd(batch.cost) },
            batch.budget_usd !== null && { label: 'Budget', value: formatUsd(batch.budget_usd) },
            { label: 'Runs at once', value: batch.parallelism },
            {
              label: 'Accepted words',
              value: batch.word_config.apply_mode === 'replace' ? 'Replace' : 'Append'
            },
            {
              label: 'Letter plaques',
              value: batch.word_config.create_plaque_if_empty ? 'On' : 'Off'
            },
            { label: 'Images', value: imageModeLabel(batch.word_config) },
            { label: 'Started by', value: batch.user_name ?? 'Admin' },
            { label: 'Created', value: new Date(batch.created_at).toLocaleString() },
            { label: 'Done', value: `${done} / ${batch.total}` },
            issues > 0 && { label: 'Failed / no words', value: issues },
            batch.cancelled_at && {
              label: 'Cancelled',
              value: new Date(batch.cancelled_at).toLocaleString()
            }
          ]}
        />
      </div>
      <LessonStrip items={batch.items} matched={matched} />
      <BatchProgress counts={batch} compact meta={WORD_BATCH_ITEM_STATUS_META} />
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
        {batch.proposed > 0 ? (
          <span className="rounded-md bg-amber-500/15 px-1.5 py-px font-medium text-amber-800 dark:text-amber-300">
            {batch.proposed} to review
          </span>
        ) : null}
        {active > 0 ? (
          <span className="text-blue-700 dark:text-blue-400">{active} running</span>
        ) : null}
        {issues > 0 && !batch.cancelled_at ? (
          <span className="text-destructive">{issues} need a re-run</span>
        ) : null}
        <span>
          {done}/{batch.total} done
        </span>
        {hasCoupledImages(batch) ? (
          <WordImageStatusPill
            summary={batch.image_summary}
            transport={batch.word_config.image_transport}
          />
        ) : null}
        <span className="ml-auto">{timeAgo(batch.created_at)}</span>
      </p>
    </li>
  );
}

function emptyMessage(query: string, filter: ListFilter) {
  if (query) return `No ${filter === 'all' ? '' : `${filter} `}word batch matches “${query}”.`;
  return filter === 'open'
    ? 'Nothing open: every word batch is reviewed.'
    : 'No completed word batches yet.';
}

/**
 * Every word batch as a card, open ones first by default, searchable by title or by the lessons
 * inside. Polls while any batch still runs, or has images on their way.
 */
export function WordBatchList({ kindTabs }: { kindTabs?: ReactNode }) {
  const trpc = useTRPC();
  const { openNewWordBatch } = useReviewDialog();
  const batches_q = useQuery(
    trpc.agents.list_word_batches.queryOptions(undefined, {
      staleTime: 5000,
      refetchInterval: (query) => {
        const rows = query.state.data ?? [];
        if (rows.some((batch) => batch.queued + batch.running > 0)) return 5000;
        // images may take hours
        return rows.some((batch) => batch.image_summary.active > 0) ? 15_000 : false;
      }
    })
  );
  const batches = batches_q.data ?? [];

  const [query, setQuery] = useState('');
  const typing = useLipiTyping('agent_batch_search');
  const tokens = useSearchTokens(query, typing.enabled ? typing.script : null);
  const [storedFilter, storeFilter] = useStoredValue(FILTER_KEY);
  const filter: ListFilter = isFilter(storedFilter) ? storedFilter : 'open';

  const searched = batches
    .map((batch) => ({ batch, match: matchWordBatch(batch, tokens), group: batchGroup(batch) }))
    .filter((row) => row.match.matches);
  const inFilter = (value: ListFilter) =>
    searched.filter((row) => value === 'all' || row.group === value);
  const shown = inFilter(filter);
  const otherFilter: BatchGroup = filter === 'completed' ? 'open' : 'completed';
  const otherCount = inFilter(otherFilter).length;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-2 border-b border-border/70 px-3 py-2">
        <MobileHistoryButton />
        <h1 className="text-sm font-semibold max-sm:sr-only">Batches</h1>
        {kindTabs}
        <span className="flex-1" />
        <Button size="sm" onClick={openNewWordBatch}>
          <SparklesIcon />
          New word batch
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 px-4 py-4">
          <div className="flex flex-wrap items-center gap-2">
            <LipiSearchInput
              value={query}
              onChange={setQuery}
              typing={typing}
              placeholder="Search batches or lessons (gha, कू …)"
              className="min-w-64 flex-1"
            />
            <Tabs value={filter} onValueChange={(value) => storeFilter(String(value))}>
              <TabsList aria-label="Filter batches">
                {FILTERS.map(({ value, label }) => (
                  <TabsTrigger key={value} value={value}>
                    {label}
                    <span className="ml-1 text-xs text-muted-foreground tabular-nums">
                      {inFilter(value).length}
                    </span>
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          </div>

          {batches_q.isPending ? (
            <div className="grid gap-2 md:grid-cols-2">
              {Array.from({ length: 4 }, (_, i) => (
                <Skeleton key={i} className="h-36 w-full rounded-xl" />
              ))}
            </div>
          ) : batches_q.isError ? (
            <div className="flex flex-col items-center gap-2 py-12 text-center text-sm">
              <p className="text-destructive">
                Couldn’t load the batches: {batches_q.error.message}
              </p>
              <Button size="sm" variant="outline" onClick={() => void batches_q.refetch()}>
                Try again
              </Button>
            </div>
          ) : batches.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-12 text-center">
              <p className="text-sm text-muted-foreground">
                No word batches yet. Pick lessons and review the words proposed for each.
              </p>
              <Button size="sm" onClick={openNewWordBatch}>
                <SparklesIcon />
                Start a word batch
              </Button>
            </div>
          ) : shown.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-12 text-center text-sm text-muted-foreground">
              <p>{emptyMessage(query.trim(), filter)}</p>
              {filter !== 'all' && otherCount > 0 ? (
                <Button size="sm" variant="outline" onClick={() => storeFilter(otherFilter)}>
                  Show {otherCount} {otherFilter}
                </Button>
              ) : null}
            </div>
          ) : (
            <ul className="grid gap-2 md:grid-cols-2">
              {shown.map(({ batch, match }) => (
                <WordBatchCard key={batch.id} batch={batch} matched={match.matchedIds} />
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
