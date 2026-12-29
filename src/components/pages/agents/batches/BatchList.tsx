import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { SparklesIcon } from 'lucide-react';
import { useTRPC } from '~/api/client';
import type { AppRouter } from '~/api/trpc_router';
import { agent_model_id_schema, AGENT_MODELS } from '~/agents/models';
import { LipiSearchInput, useLipiTyping } from '~/components/LipiSearchInput';
import { Button } from '~/components/ui/button';
import { Skeleton } from '~/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '~/components/ui/tabs';
import { useStoredValue } from '~/hooks/use_stored_value';
import { cn } from '~/lib/utils';
import { fontLabel } from '~/state/font_scripts';
import { get_script_from_id } from '~/state/lang_list';
import type { inferRouterOutputs } from '@trpc/server';
import { FilterSelect, type FilterOption } from '../gesture_hub/FilterSelect';
import { FontPill } from '../gesture_hub/FontPill';
import { MobileHistoryButton } from '../sidebar/AgentsSidebar';
import { timeAgo } from '../gesture_hub/time';
import { useReviewDialog } from '../review/ReviewDialogContext';
import { BatchProgress } from './BatchProgress';
import { formatUsd } from './batch_format';
import {
  batchFontsForScript,
  batchGroup,
  batchHasFont,
  batchHasScript,
  batchScripts,
  matchBatch,
  parseFontFilter,
  parseScriptFilter,
  type BatchGroup
} from './batch_search';
import { InfoPopover } from './InfoPopover';
import { useSearchTokens } from './use_batch_search';

type RouterOutputs = inferRouterOutputs<AppRouter>;
type BatchRow = RouterOutputs['agents']['list_batches'][number];
type ListFilter = BatchGroup | 'all';

const FILTER_KEY = 'agent_batch_list_filter';
const SCRIPT_KEY = 'agent_batch_list_script';
const FONT_KEY = 'agent_batch_list_font';
/** Akṣaras shown on a card before "+N" */
const PREVIEW_ITEMS = 18;

const scriptName = (id: number) => get_script_from_id(id) ?? `Script ${id}`;

const isFilter = (value: string | null): value is ListFilter =>
  value === 'open' || value === 'completed' || value === 'all';

/** Label of a stored model, or the raw id when it no longer exists. */
function modelLabel(model: string): string {
  const parsed = agent_model_id_schema.safeParse(model);
  return parsed.success ? AGENT_MODELS[parsed.data].label : model;
}

function BatchStatePill({ batch }: { batch: BatchRow }) {
  const active = batch.queued + batch.running > 0;
  const [label, style] = batch.cancelled_at
    ? ['Cancelled', 'border-border text-muted-foreground']
    : active
      ? ['Running', 'border-blue-500/40 text-blue-700 dark:text-blue-400']
      : batch.proposed > 0
        ? ['Needs review', 'border-amber-500/40 text-amber-700 dark:text-amber-300']
        : ['Done', 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400'];
  return (
    <span
      className={cn(
        'shrink-0 rounded-md border px-1.5 py-px text-[11px] leading-4 font-medium',
        style
      )}
    >
      {label}
    </span>
  );
}

/** The batch's akṣaras; those waiting for review stand out, search hits are ringed. */
function AksharaStrip({
  items,
  matched
}: {
  items: BatchRow['items'];
  matched: ReadonlySet<number>;
}) {
  // search hits first, so a match is never hidden behind "+N"
  const ordered =
    matched.size > 0
      ? [
          ...items.filter((item) => matched.has(item.text_gesture_id)),
          ...items.filter((item) => !matched.has(item.text_gesture_id))
        ]
      : items;
  const shown = ordered.slice(0, PREVIEW_ITEMS);
  const rest = ordered.length - shown.length;
  return (
    <ul className="flex flex-wrap gap-1" aria-label="Akṣaras in this batch">
      {shown.map((item) => (
        <li
          key={`${item.text_gesture_id}`}
          title={item.status === 'proposed' ? `${item.text} · to review` : item.text}
          className={cn(
            'grid h-7 min-w-7 place-items-center rounded-md border px-1 text-base leading-none',
            item.status === 'proposed'
              ? 'border-amber-500/50 bg-amber-500/10 text-foreground'
              : item.status === 'failed' || item.status === 'no_proposal'
                ? 'border-destructive/40 text-foreground/80'
                : 'border-border/60 text-foreground/80',
            matched.has(item.text_gesture_id) && 'ring-2 ring-primary/70'
          )}
        >
          {item.text}
        </li>
      ))}
      {rest > 0 ? (
        <li className="grid h-7 place-items-center px-1 text-xs text-muted-foreground">+{rest}</li>
      ) : null}
    </ul>
  );
}

function BatchCard({ batch, matched }: { batch: BatchRow; matched: ReadonlySet<number> }) {
  const done = batch.applied + batch.rejected + batch.superseded;
  const issues = batch.failed + batch.no_proposal;
  const scripts = [...new Set(batch.items.map((item) => item.script_id))]
    .map((id) => get_script_from_id(id) ?? String(id))
    .join(', ');
  const title = batch.title || `Batch #${batch.id}`;
  return (
    <li className="group relative flex flex-col gap-2.5 rounded-xl border border-border/60 bg-card/40 p-3 transition-colors focus-within:border-primary/60 hover:border-border hover:bg-card">
      <div className="flex items-start gap-2">
        <Link
          to="/admin/agents/batches/$batchId"
          params={{ batchId: String(batch.id) }}
          className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground no-underline after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none"
        >
          {title}
        </Link>
        <BatchStatePill batch={batch} />
        <InfoPopover
          label={`Details of ${title}`}
          rows={[
            { label: 'Model', value: modelLabel(batch.model) },
            { label: 'Spent', value: formatUsd(batch.cost) },
            batch.budget_usd !== null && { label: 'Budget', value: formatUsd(batch.budget_usd) },
            { label: 'Runs at once', value: batch.parallelism },
            scripts && { label: 'Scripts', value: scripts },
            { label: 'Started by', value: batch.user_name ?? 'Admin' },
            { label: 'Created', value: new Date(batch.created_at).toLocaleString() },
            { label: 'Done', value: `${done} / ${batch.total}` },
            issues > 0 && { label: 'Failed / no proposal', value: issues },
            batch.cancelled_at && {
              label: 'Cancelled',
              value: new Date(batch.cancelled_at).toLocaleString()
            }
          ]}
        />
      </div>
      <AksharaStrip items={batch.items} matched={matched} />
      <BatchProgress counts={batch} compact />
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {batch.proposed > 0 ? (
          <span className="rounded-md bg-amber-500/15 px-1.5 py-px font-medium text-amber-800 dark:text-amber-300">
            {batch.proposed} to review
          </span>
        ) : null}
        {batch.queued + batch.running > 0 ? (
          <span className="text-blue-700 dark:text-blue-400">
            {batch.queued + batch.running} running
          </span>
        ) : null}
        {issues > 0 && !batch.cancelled_at ? (
          <span className="text-destructive">{issues} need a re-run</span>
        ) : null}
        <span className="tabular-nums">
          {done}/{batch.total} done
        </span>
        <span className="ml-auto flex items-center gap-2">
          {batch.font_family ? <FontPill font={batch.font_family} /> : null}
          {timeAgo(batch.created_at)}
        </span>
      </p>
    </li>
  );
}

/** Why the list is empty, naming the script filter when one is on. */
function emptyMessage({
  query,
  filter,
  script
}: {
  query: string;
  filter: ListFilter;
  /** " in <script>", or empty for every script */
  script: string;
}) {
  if (query) return `No ${filter === 'all' ? '' : `${filter} `}batch matches “${query}”${script}.`;
  if (filter === 'open') {
    return script
      ? `Nothing open${script}: every batch is reviewed.`
      : 'Nothing open: every batch is reviewed.';
  }
  if (filter === 'all') return `No batches${script} yet.`;
  return `No completed batches${script} yet.`;
}

/**
 * Every batch as a card, open ones first by default (completed ones a tab away), searchable by
 * title or by the akṣaras inside (natively, with Lipi Lekhika, or in plain Roman letters), and
 * narrowed to the batches with akṣaras of one script.
 * Polls while any batch still runs.
 */
export function BatchList() {
  const trpc = useTRPC();
  const { openNewBatch } = useReviewDialog();
  const batches_q = useQuery(
    trpc.agents.list_batches.queryOptions(undefined, {
      refetchInterval: (query) =>
        query.state.data?.some((batch) => batch.queued + batch.running > 0) ? 5000 : false
    })
  );
  const batches = batches_q.data ?? [];

  const [query, setQuery] = useState('');
  const typing = useLipiTyping('agent_batch_search');
  const tokens = useSearchTokens(query, typing.enabled ? typing.script : null);
  const [storedFilter, storeFilter] = useStoredValue(FILTER_KEY);
  const filter: ListFilter = isFilter(storedFilter) ? storedFilter : 'open';
  const [storedScript, storeScript] = useStoredValue(SCRIPT_KEY);
  const [storedFont, storeFont] = useStoredValue(FONT_KEY);
  const scripts = batchScripts(batches);
  const chosen = parseScriptFilter(storedScript);
  // a script no batch has any more: every batch
  const script = scripts.some((s) => s.id === chosen) ? chosen : 'all';
  const scriptOptions: FilterOption[] = [
    { value: 'all', label: 'All scripts', count: batches.length },
    ...scripts.map((s) => ({ value: String(s.id), label: scriptName(s.id), count: s.count }))
  ];

  const scriptBatches = batches.filter((batch) => batchHasScript(batch, script));
  const scriptFonts = script === 'all' ? [] : batchFontsForScript(scriptBatches, script);
  const chosenFont = parseFontFilter(storedFont);
  const font =
    script !== 'all' && scriptFonts.some((entry) => entry.font === chosenFont) ? chosenFont : 'all';
  const fontOptions: FilterOption[] =
    script === 'all'
      ? []
      : [
          { value: 'all', label: 'All fonts', count: scriptBatches.length },
          ...scriptFonts.map((entry) => ({
            value: entry.font,
            label: fontLabel(entry.font),
            count: entry.count
          }))
        ];

  const handleScriptChange = (next: string) => {
    storeScript(next);
    storeFont('all');
  };

  const searched = scriptBatches
    .filter((batch) => batchHasFont(batch, font, script))
    .map((batch) => ({ batch, match: matchBatch(batch, tokens), group: batchGroup(batch) }))
    .filter((row) => row.match.matches);
  const counts = {
    open: searched.filter((row) => row.group === 'open').length,
    completed: searched.filter((row) => row.group === 'completed').length,
    all: searched.length
  };
  const shown = searched.filter((row) => filter === 'all' || row.group === filter);
  const otherFilter: BatchGroup = filter === 'completed' ? 'open' : 'completed';
  const inScope =
    script === 'all'
      ? ''
      : font === 'all'
        ? ` in ${scriptName(script)}`
        : ` in ${scriptName(script)} (${fontLabel(font)})`;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-2 border-b border-border/70 px-3 py-2">
        <MobileHistoryButton />
        <h1 className="flex-1 text-sm font-semibold">Batches</h1>
        <Button size="sm" onClick={() => openNewBatch()}>
          <SparklesIcon />
          New batch
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 px-4 py-4">
          <div className="flex flex-wrap items-center gap-2">
            <LipiSearchInput
              value={query}
              onChange={setQuery}
              typing={typing}
              placeholder="Search batches or akṣaras (gha, कू …)"
              className="min-w-64 flex-1"
            />
            <FilterSelect
              label="Script"
              value={String(script)}
              options={scriptOptions}
              onChange={handleScriptChange}
            />
            {script !== 'all' ? (
              <FilterSelect label="Font" value={font} options={fontOptions} onChange={storeFont} />
            ) : null}
            <Tabs value={filter} onValueChange={(value) => storeFilter(String(value))}>
              <TabsList>
                <TabsTrigger value="open">
                  Open
                  <span className="ml-1 text-xs text-muted-foreground tabular-nums">
                    {counts.open}
                  </span>
                </TabsTrigger>
                <TabsTrigger value="completed">
                  Completed
                  <span className="ml-1 text-xs text-muted-foreground tabular-nums">
                    {counts.completed}
                  </span>
                </TabsTrigger>
                <TabsTrigger value="all">
                  All
                  <span className="ml-1 text-xs text-muted-foreground tabular-nums">
                    {counts.all}
                  </span>
                </TabsTrigger>
              </TabsList>
            </Tabs>
          </div>

          {batches_q.isPending ? (
            <div className="grid gap-2 md:grid-cols-2">
              {Array.from({ length: 4 }, (_, i) => (
                <Skeleton key={i} className="h-36 w-full rounded-xl" />
              ))}
            </div>
          ) : batches.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-12 text-center">
              <p className="text-sm text-muted-foreground">
                No batches yet. Start a batch to generate and review gestures in series.
              </p>
              <Button size="sm" onClick={() => openNewBatch()}>
                <SparklesIcon />
                Start a batch
              </Button>
            </div>
          ) : shown.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-12 text-center text-sm text-muted-foreground">
              <p>{emptyMessage({ query: query.trim(), filter, script: inScope })}</p>
              {filter !== 'all' && counts[otherFilter] > 0 ? (
                <Button size="sm" variant="outline" onClick={() => storeFilter(otherFilter)}>
                  Show {counts[otherFilter]} {otherFilter}
                </Button>
              ) : null}
            </div>
          ) : (
            <ul className="grid gap-2 md:grid-cols-2">
              {shown.map(({ batch, match }) => (
                <BatchCard key={batch.id} batch={batch} matched={match.matchedGestureIds} />
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
