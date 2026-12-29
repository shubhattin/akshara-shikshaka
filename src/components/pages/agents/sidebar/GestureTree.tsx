import { useEffect, useMemo, useRef, useState } from 'react';
import { PreviewCard } from '@base-ui/react/preview-card';
import { Link } from '@tanstack/react-router';
import { CheckIcon, ChevronRightIcon, ExternalLinkIcon } from 'lucide-react';
import { z } from 'zod';
import { GestureInspectByIdDialog, LazyGestureThumb } from '~/components/gesture/LazyGestureThumb';
import { Button } from '~/components/ui/button';
import { Spinner } from '~/components/ui/spinner';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '~/components/ui/collapsible';
import { Tabs, TabsList, TabsTrigger } from '~/components/ui/tabs';
import { useStoredValue } from '~/hooks/use_stored_value';
import { cn } from '~/lib/utils';
import type { FontFamily } from '~/state/font_families';
import { get_script_from_id } from '~/state/lang_list';
import { BatchStatusBadge } from '../batches/BatchStatusBadge';
import { FilterSelect, type FilterOption } from '../gesture_hub/FilterSelect';
import { DraftPill, FontPill } from '../gesture_hub/FontPill';
import { useReviewDialog } from '../review/ReviewDialogContext';
import {
  BATCH_ROW_STATES,
  buildSidebarTree,
  hasPendingProposal,
  reviewFont,
  SIDEBAR_GROUP_META,
  SIDEBAR_GROUP_MODES,
  SIDEBAR_STATUS_META,
  SIDEBAR_STATUSES,
  statusCounts,
  type BatchRowState,
  type SidebarCategory,
  type SidebarEntry,
  type SidebarFilters,
  type SidebarGesture,
  type SidebarGroup
} from './sidebar_tree';
import type { BatchItemStatus } from '~/agents/batch';

const FILTERS_KEY = 'agents_sidebar_gesture_filters';
const COLLAPSED_KEY = 'agents_sidebar_collapsed_groups';

const statusSet = new Set<string>(SIDEBAR_STATUSES);

const filters_schema = z.object({
  mode: z.enum(SIDEBAR_GROUP_MODES).catch('category'),
  script: z.union([z.literal('all'), z.int()]).catch('all'),
  statuses: z
    .array(z.string())
    .transform((items) =>
      items.filter((s): s is (typeof SIDEBAR_STATUSES)[number] => statusSet.has(s))
    )
    // focused on what waits for review until the admin picks otherwise
    .catch(['to_review'])
});
const DEFAULT_FILTERS: z.infer<typeof filters_schema> = {
  mode: 'category',
  script: 'all',
  statuses: ['to_review']
};

function parseStored<T>(stored: string | null, schema: z.ZodType<T>, fallback: T): T {
  if (!stored) return fallback;
  try {
    const parsed = schema.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

const scriptName = (id: number) => get_script_from_id(id) ?? `Script ${id}`;

/** A chat under a gesture row (its link and the rename / delete menu come from the sidebar). */
export type RenderChat = (chat: { id: string }) => React.ReactNode;

export type TreeChat = {
  id: string;
  focus_gesture_id: number | null;
  focus_font_family: FontFamily | null;
};

/** The gesture glyph: hover for its saved strokes (click them to inspect). */
function GlyphPreview({ gesture }: { gesture: SidebarGesture }) {
  const [inspecting, setInspecting] = useState(false);
  return (
    <>
      <PreviewCard.Root>
        <PreviewCard.Trigger
          render={<span />}
          delay={350}
          className="w-6 shrink-0 text-center text-base leading-none font-semibold"
        >
          {gesture.text}
        </PreviewCard.Trigger>
        <PreviewCard.Portal>
          <PreviewCard.Positioner side="right" sideOffset={10} className="isolate z-50">
            <PreviewCard.Popup className="flex w-56 flex-col gap-1.5 rounded-lg bg-popover p-2 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden">
              <LazyGestureThumb
                id={gesture.id}
                text={gesture.text}
                strokes={gesture.strokes}
                version={gesture.updated_at}
                size="full"
                onInspect={() => setInspecting(true)}
                className="w-full"
              />
              <p className="text-xs text-muted-foreground">
                {scriptName(gesture.script_id)} #{gesture.id} · v{gesture.revision} ·{' '}
                {gesture.strokes} strokes
              </p>
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                {gesture.current_font ? <FontPill font={gesture.current_font} short /> : null}
                {gesture.is_draft ? <DraftPill /> : null}
                {gesture.variant_count > 1 ? `${gesture.variant_count} fonts` : null}
              </p>
            </PreviewCard.Popup>
          </PreviewCard.Positioner>
        </PreviewCard.Portal>
      </PreviewCard.Root>
      {inspecting ? (
        <GestureInspectByIdDialog
          id={gesture.id}
          text={gesture.text}
          version={gesture.updated_at}
          onClose={() => setInspecting(false)}
        />
      ) : null}
    </>
  );
}

/** Batch items already settled: show the gesture's saved/empty state instead. */
const SETTLED_ITEM_STATUSES = new Set<BatchItemStatus>(['applied', 'rejected', 'superseded']);

/** Compact right-side state indicator for a sidebar gesture row. */
function GestureRowState({
  gesture,
  batchStatus
}: {
  gesture: SidebarGesture;
  batchStatus: BatchItemStatus | null;
}) {
  if (batchStatus && !SETTLED_ITEM_STATUSES.has(batchStatus)) {
    return <BatchStatusBadge status={batchStatus} stuck={false} />;
  }
  if (gesture.streaming) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-primary/40 bg-primary/10 px-1.5 py-px text-[11px] leading-4 font-medium text-primary">
        <Spinner className="size-2.5" />
        Working
      </span>
    );
  }
  if (hasPendingProposal(gesture)) {
    return (
      <span className="inline-flex items-center rounded-md border border-amber-500/40 bg-amber-500/10 px-1.5 py-px text-[11px] leading-4 font-medium text-amber-700 dark:text-amber-300">
        Proposal
      </span>
    );
  }
  if (gesture.strokes === 0) {
    return <span className="text-[11px] text-muted-foreground/70">Empty</span>;
  }
  return (
    <span
      title={gesture.is_draft ? 'Drawn, but no current font: learners don’t see it' : undefined}
      className="text-[11px] text-muted-foreground tabular-nums"
    >
      {gesture.is_draft ? 'Draft · ' : ''}
      {gesture.strokes} str
    </span>
  );
}

const BATCH_STATE_META = {
  to_review: {
    label: 'To review',
    hint: 'A proposal waits for your review',
    pill: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300',
    bar: 'bg-amber-500'
  },
  working: {
    label: 'Working',
    hint: 'An agent is working on it now',
    pill: 'border-primary/40 bg-primary/10 text-primary',
    bar: 'bg-primary'
  },
  failed: {
    label: 'Failed',
    hint: 'The run failed or ended without a proposal',
    pill: 'border-destructive/40 bg-destructive/10 text-destructive',
    bar: 'bg-destructive'
  },
  rejected: {
    label: 'Rejected',
    hint: 'Rejected, or replaced by a later save',
    pill: 'border-border bg-muted/60 text-muted-foreground',
    bar: 'bg-muted-foreground/40'
  },
  applied: {
    label: 'Applied',
    hint: 'Saved from this batch',
    pill: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
    bar: 'bg-emerald-500'
  }
} as const satisfies Record<
  BatchRowState,
  { label: string; hint: string; pill: string; bar: string }
>;

/** A row's state in its batch, as a pill. */
function BatchRowPill({ state }: { state: BatchRowState }) {
  const meta = BATCH_STATE_META[state];
  return (
    <span
      title={meta.hint}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-px text-[11px] leading-4 font-medium',
        meta.pill
      )}
    >
      {state === 'working' ? <Spinner className="size-2.5" /> : null}
      {meta.label}
    </span>
  );
}

const progressTotal = (progress: Record<BatchRowState, number>) =>
  BATCH_ROW_STATES.reduce((sum, state) => sum + progress[state], 0);

/** How far a batch is: a stacked bar of its items' states, and what still needs you. */
function BatchProgressBar({ progress }: { progress: Record<BatchRowState, number> }) {
  const total = progressTotal(progress);
  if (total === 0) return null;
  const open = BATCH_ROW_STATES.filter((state) => state !== 'applied' && progress[state] > 0);
  return (
    <div className="flex flex-col gap-0.5 px-1.5 pb-1">
      <div className="flex h-1 w-full overflow-hidden rounded-full bg-muted">
        {BATCH_ROW_STATES.map((state) =>
          progress[state] > 0 ? (
            <span
              key={state}
              title={`${progress[state]} ${BATCH_STATE_META[state].label.toLowerCase()}`}
              className={BATCH_STATE_META[state].bar}
              style={{ width: `${(progress[state] / total) * 100}%` }}
            />
          ) : null
        )}
      </div>
      <p className="truncate text-[10.5px] text-muted-foreground tabular-nums">
        {progress.applied}/{total} applied
        {open.map(
          (state) => ` · ${progress[state]} ${BATCH_STATE_META[state].label.toLowerCase()}`
        )}
      </p>
    </div>
  );
}

/** What a batch row says between the glyph and its pill: its script, saved → proposed strokes. */
function batchRowDetail(entry: SidebarEntry, showScript: boolean) {
  const parts: string[] = [];
  if (showScript) parts.push(scriptName(entry.gesture.script_id));
  const { savedStrokes, proposedStrokes } = entry;
  if (entry.state === 'to_review' && proposedStrokes != null) {
    parts.push(
      savedStrokes == null ? `${proposedStrokes} str` : `${savedStrokes}→${proposedStrokes} str`
    );
  } else if (entry.state === 'applied' && savedStrokes != null) {
    parts.push(`${savedStrokes} str`);
  }
  return parts.join(' · ');
}

/** One gesture: glyph (hover preview), state, chats folded under it; clicking opens the Review Dialog. */
function GestureRow({
  entry,
  chats,
  activeChatId,
  activeGestureId,
  showScript,
  renderChat,
  onOpenReview
}: {
  entry: SidebarEntry;
  chats: TreeChat[];
  activeChatId: string | undefined;
  activeGestureId: number | null;
  showScript: boolean;
  renderChat: RenderChat;
  onOpenReview: () => void;
}) {
  const { gesture, batchStatus } = entry;
  const containsActive = chats.some((chat) => chat.id === activeChatId);
  const [open, setOpen] = useState(containsActive);
  const [seenChat, setSeenChat] = useState(activeChatId);
  if (seenChat !== activeChatId) {
    setSeenChat(activeChatId);
    if (containsActive && !open) setOpen(true);
  }
  const active = activeGestureId === gesture.id;

  return (
    <li>
      <Collapsible open={open} onOpenChange={setOpen}>
        <div
          className={cn(
            'flex items-center gap-1 rounded-lg pr-1 transition-colors',
            active ? 'bg-muted ring-1 ring-primary/40' : 'hover:bg-muted/60'
          )}
        >
          <CollapsibleTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={open ? 'Hide chats' : 'Show chats'}
                className="text-muted-foreground"
              />
            }
          >
            <ChevronRightIcon className={cn('transition-transform', open && 'rotate-90')} />
          </CollapsibleTrigger>
          <GlyphPreview gesture={gesture} />
          <button
            type="button"
            onClick={onOpenReview}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 py-1.5 text-left text-sm text-foreground"
          >
            {entry.state ? (
              <>
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground tabular-nums">
                  {batchRowDetail(entry, showScript)}
                </span>
                {entry.state === 'applied' ? null : <BatchRowPill state={entry.state} />}
              </>
            ) : (
              <>
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                  {showScript ? `${scriptName(gesture.script_id)} · ` : ''}
                  {chats.length} {chats.length === 1 ? 'chat' : 'chats'}
                </span>
                <GestureRowState gesture={gesture} batchStatus={batchStatus} />
              </>
            )}
          </button>
        </div>
        <CollapsibleContent>
          <ul className="ml-3 flex flex-col gap-0.5 border-l border-border/70 py-0.5 pl-1.5">
            {chats.length === 0 ? (
              <li className="px-2 py-1 text-xs text-muted-foreground">No chats</li>
            ) : (
              chats.map((chat) => renderChat(chat))
            )}
          </ul>
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

function GroupSection({
  group,
  depth,
  collapsed,
  toggle,
  activeGestureId,
  activeChatId,
  activeBatchId,
  onNavigate,
  rowProps
}: {
  group: SidebarGroup;
  depth: number;
  /** The batch whose page is open: its group stays open */
  activeBatchId?: number;
  collapsed: ReadonlySet<string>;
  toggle: (key: string, open: boolean) => void;
  activeGestureId: number | null;
  activeChatId: string | undefined;
  onNavigate?: () => void;
  rowProps: {
    chatsOf: (gestureId: number) => TreeChat[];
    showScript: boolean;
    renderChat: RenderChat;
    openGroupReview: (entries: SidebarEntry[], index: number, batchId?: number) => void;
  };
}) {
  const settled = group.settled ?? [];
  const containsActive =
    (activeBatchId !== undefined && group.batchId === activeBatchId) ||
    [...group.entries, ...settled].some(
      (e) =>
        e.gesture.id === activeGestureId ||
        rowProps.chatsOf(e.gesture.id).some((chat) => chat.id === activeChatId)
    );
  const settledActive = settled.some((e) => e.gesture.id === activeGestureId);
  const [showSettled, setShowSettled] = useState(false);
  const settledOpen = showSettled || settledActive;
  const showScript = group.batchId !== undefined ? !!group.multiScript : rowProps.showScript;
  const activeKey = `${activeGestureId}|${activeChatId}|${activeBatchId}`;
  const [seenActive, setSeenActive] = useState(activeKey);
  const [forced, setForced] = useState(containsActive);
  if (seenActive !== activeKey) {
    setSeenActive(activeKey);
    setForced(containsActive);
  }
  const open = forced || !collapsed.has(group.key);
  const onOpenChange = (next: boolean) => {
    if (!next) setForced(false);
    toggle(group.key, next);
  };
  return (
    <section className={cn(depth === 0 ? 'mb-1.5' : 'mb-1 ml-2')}>
      <Collapsible open={open} onOpenChange={onOpenChange}>
        <div className="group/header flex items-center gap-1 pr-1">
          <CollapsibleTrigger
            className={cn(
              'flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs font-semibold transition-colors hover:bg-muted/60',
              depth === 0 ? 'text-foreground' : 'text-muted-foreground'
            )}
          >
            <ChevronRightIcon
              className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')}
            />
            <span className="min-w-0 flex-1 truncate">{group.label}</span>
            {group.toReview > 0 ? (
              <span
                title={`${group.toReview} with a proposal to review`}
                className="rounded-full bg-amber-500/15 px-1.5 text-[10px] text-amber-700 tabular-nums dark:text-amber-300"
              >
                {group.toReview}
              </span>
            ) : null}
            <span className="font-normal text-muted-foreground tabular-nums">
              {group.progress
                ? progressTotal(group.progress)
                : new Set(group.entries.map((e) => e.gesture.id)).size}
            </span>
          </CollapsibleTrigger>
          {group.batchId !== undefined ? (
            <Button
              variant="ghost"
              size="icon-xs"
              nativeButton={false}
              aria-label="Open batch"
              title="Open batch"
              className="text-muted-foreground"
              render={
                <Link
                  to="/admin/agents/batches/$batchId"
                  params={{ batchId: String(group.batchId) }}
                  onClick={onNavigate}
                />
              }
            >
              <ExternalLinkIcon />
            </Button>
          ) : null}
        </div>
        {group.progress ? <BatchProgressBar progress={group.progress} /> : null}
        <CollapsibleContent>
          {group.children ? (
            group.children.map((child) => (
              <GroupSection
                key={child.key}
                group={child}
                depth={depth + 1}
                collapsed={collapsed}
                toggle={toggle}
                activeGestureId={activeGestureId}
                activeChatId={activeChatId}
                activeBatchId={activeBatchId}
                onNavigate={onNavigate}
                rowProps={rowProps}
              />
            ))
          ) : (
            <ul className="flex max-h-72 flex-col gap-0.5 overflow-y-auto overscroll-contain">
              {group.entries.map((entry, index) => (
                <GestureRow
                  key={`${group.key}-${entry.gesture.id}`}
                  entry={entry}
                  chats={rowProps.chatsOf(entry.gesture.id)}
                  activeChatId={activeChatId}
                  activeGestureId={activeGestureId}
                  showScript={showScript}
                  renderChat={rowProps.renderChat}
                  onOpenReview={() => rowProps.openGroupReview(group.entries, index, group.batchId)}
                />
              ))}
              {settled.length > 0 ? (
                <li>
                  <button
                    type="button"
                    aria-expanded={settledOpen}
                    onClick={() => setShowSettled((open) => !open)}
                    className="flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-1.5 py-1 text-left text-xs text-muted-foreground hover:bg-muted/60"
                  >
                    <ChevronRightIcon
                      className={cn('size-3.5 transition-transform', settledOpen && 'rotate-90')}
                    />
                    <CheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                    {settled.length} applied
                  </button>
                </li>
              ) : null}
              {settledOpen
                ? settled.map((entry, index) => (
                    <GestureRow
                      key={`${group.key}-done-${entry.gesture.id}`}
                      entry={entry}
                      chats={rowProps.chatsOf(entry.gesture.id)}
                      activeChatId={activeChatId}
                      activeGestureId={activeGestureId}
                      showScript={showScript}
                      renderChat={rowProps.renderChat}
                      onOpenReview={() => rowProps.openGroupReview(settled, index, group.batchId)}
                    />
                  ))
                : null}
            </ul>
          )}
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}

/**
 * The sidebar's Gestures tab: gestures with focused chats or batch runs, grouped by script and
 * lesson category, by batch, or by recent activity. Clicking a gesture opens the Run-First
 * Review Dialog right over the current page.
 */
export function GestureTree({
  gestures,
  categories,
  chats,
  needle,
  activeChatId,
  activeGestureId,
  activeBatchId,
  renderChat,
  onNavigate
}: {
  gestures: SidebarGesture[];
  /** The batch whose page is open */
  activeBatchId?: number;
  categories: SidebarCategory[];
  chats: TreeChat[];
  needle: string;
  activeChatId: string | undefined;
  activeGestureId: number | null;
  renderChat: RenderChat;
  onNavigate?: () => void;
}) {
  const { openReview } = useReviewDialog();
  const [storedFilters, storeFilters] = useStoredValue(FILTERS_KEY);
  const filters = parseStored(storedFilters, filters_schema, DEFAULT_FILTERS);
  const setFilters = (next: Partial<SidebarFilters>) =>
    storeFilters(JSON.stringify({ ...filters, ...next }));
  const [storedCollapsed, storeCollapsed] = useStoredValue(COLLAPSED_KEY);
  const collapsed = new Set(parseStored(storedCollapsed, z.array(z.string()), []));
  const toggle = (key: string, open: boolean) => {
    const next = new Set(collapsed);
    if (open) next.delete(key);
    else next.add(key);
    storeCollapsed(JSON.stringify([...next]));
  };

  const chatsByGesture = useMemo(() => {
    const map = new Map<number, TreeChat[]>();
    for (const chat of chats) {
      if (chat.focus_gesture_id === null) continue;
      map.set(chat.focus_gesture_id, [...(map.get(chat.focus_gesture_id) ?? []), chat]);
    }
    return map;
  }, [chats]);

  const tree = buildSidebarTree(gestures, categories, { ...filters, needle }, scriptName);

  // Opening a batch's page folds the other batches away (its own stays open: see GroupSection).
  const latest = useRef({ collapsed, storeCollapsed, tree, mode: filters.mode });
  // effects run in order: this keeps the values fresh for the one below
  useEffect(() => {
    latest.current = { collapsed, storeCollapsed, tree, mode: filters.mode };
  });
  useEffect(() => {
    const { collapsed: now, storeCollapsed: store, tree: groups, mode } = latest.current;
    if (activeBatchId === undefined || mode !== 'batch') return;
    const next = new Set(now);
    for (const g of groups) {
      if (g.batchId === undefined) continue;
      if (g.batchId === activeBatchId) next.delete(g.key);
      else next.add(g.key);
    }
    store(JSON.stringify([...next]));
  }, [activeBatchId]);
  const counts = statusCounts(gestures, filters.script);
  const scriptOptions: FilterOption[] = [
    { value: 'all', label: 'All scripts', count: gestures.length },
    ...[...new Set(gestures.map((g) => g.script_id))]
      .sort((a, b) => a - b)
      .map((id) => ({
        value: String(id),
        label: scriptName(id),
        count: gestures.filter((g) => g.script_id === id).length
      }))
  ];
  const toggleStatus = (status: (typeof SIDEBAR_STATUSES)[number]) =>
    setFilters({
      statuses: filters.statuses.includes(status)
        ? filters.statuses.filter((s) => s !== status)
        : [...filters.statuses, status]
    });

  const openGroupReview = (entries: SidebarEntry[], index: number, batchId?: number) => {
    onNavigate?.();
    openReview({
      gestureIds: entries.map((e) => e.gesture.id),
      index,
      batchId,
      fonts: Object.fromEntries(
        entries.flatMap(({ gesture }) => {
          const font = reviewFont(gesture, chatsByGesture.get(gesture.id) ?? [], batchId);
          return font ? [[gesture.id, font]] : [];
        })
      )
    });
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-1.5 px-1">
        <div className="flex items-center gap-1.5">
          <FilterSelect
            label="Script"
            value={String(filters.script)}
            options={scriptOptions}
            onChange={(value) => setFilters({ script: value === 'all' ? 'all' : Number(value) })}
            className="min-w-0 flex-1"
          />
          <Tabs
            value={filters.mode}
            onValueChange={(value) =>
              setFilters({ mode: SIDEBAR_GROUP_MODES.find((m) => m === value) ?? 'category' })
            }
          >
            <TabsList className="h-8">
              {SIDEBAR_GROUP_MODES.map((mode) => (
                <TabsTrigger
                  key={mode}
                  value={mode}
                  title={SIDEBAR_GROUP_META[mode].hint}
                  className="px-1.5 text-xs"
                >
                  {SIDEBAR_GROUP_META[mode].label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Filter by state">
          {SIDEBAR_STATUSES.map((status) => {
            const on = filters.statuses.includes(status);
            return (
              <button
                key={status}
                type="button"
                aria-pressed={on}
                title={SIDEBAR_STATUS_META[status].hint}
                onClick={() => toggleStatus(status)}
                className={cn(
                  'rounded-full border px-2 py-0.5 text-[11px] transition-colors',
                  on
                    ? 'border-primary/60 bg-primary/10 text-foreground'
                    : 'border-border/70 text-muted-foreground hover:bg-muted/60'
                )}
              >
                {SIDEBAR_STATUS_META[status].label}
                <span className="ml-1 tabular-nums opacity-70">{counts[status]}</span>
              </button>
            );
          })}
        </div>
      </div>
      {tree.length === 0 ? (
        <p className="px-2 py-6 text-center text-xs text-muted-foreground">
          {gestures.length === 0
            ? 'No focused chats or batches yet. Click + Batch or start a focused chat.'
            : 'No gestures match.'}
        </p>
      ) : (
        <div>
          {tree.map((group) => (
            <GroupSection
              key={group.key}
              group={group}
              depth={0}
              collapsed={collapsed}
              toggle={toggle}
              activeGestureId={activeGestureId}
              activeChatId={activeChatId}
              activeBatchId={activeBatchId}
              onNavigate={onNavigate}
              rowProps={{
                chatsOf: (id) => chatsByGesture.get(id) ?? [],
                showScript: filters.script === 'all' && filters.mode !== 'category',
                renderChat,
                openGroupReview
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
