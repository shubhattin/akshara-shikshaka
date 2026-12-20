import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  CheckIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  MessagesSquareIcon,
  TriangleAlertIcon,
  XIcon
} from 'lucide-react';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import type { AppRouter } from '~/api/trpc_router';
import { GesturePreview, type InspectOptions } from '~/components/gesture/GesturePreview';
import { Button, buttonVariants } from '~/components/ui/button';
import { Checkbox } from '~/components/ui/checkbox';
import { Skeleton } from '~/components/ui/skeleton';
import { Spinner } from '~/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '~/components/ui/tabs';
import { cn } from '~/lib/utils';
import { get_script_from_id } from '~/state/lang_list';
import type { inferRouterOutputs } from '@trpc/server';
import { useGlyphBackground } from '../gesture/use_glyph_background';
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

/**
 * What a proposal shows and does, shared by the full card and the compact tile: the strokes
 * saved now and the proposed ones (each on its glyph), the compare panes, whether the gesture
 * was saved again since the run, and its Accept / Reject.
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
  // nothing saved yet: no "saved now" pane, so its glyph is not rendered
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
  const proposalPane = {
    label: 'Proposal',
    gestures: proposed,
    backgroundSrc: proposalBackground,
    accent: true
  };
  const compare: InspectOptions =
    savedNow.length > 0
      ? {
          title: `${row.current.text} — saved now vs proposal`,
          panes: [
            { label: 'Saved now', gestures: savedNow, backgroundSrc: currentBackground },
            proposalPane
          ]
        }
      : { title: `${row.current.text} — proposal`, panes: [proposalPane] };
  const changedSinceRun =
    row.based_on_revision !== null && row.current.revision !== row.based_on_revision;

  const accept_mut = useMutation(
    trpc.agents.accept_batch_item.mutationOptions({
      onSuccess: (_data, input) => {
        invalidateBatch(queryClient, trpc, batchId);
        toast.success(input.approve ? 'Accepted and approved' : 'Applied as unreviewed');
      },
      onError: (error) => toast.error(error.message)
    })
  );
  const reject_mut = useMutation(
    trpc.agents.reject_batch_item.mutationOptions({
      onSuccess: () => {
        invalidateBatch(queryClient, trpc, batchId);
        toast.success('Rejected');
      },
      onError: (error) => toast.error(error.message)
    })
  );

  return {
    savedNow,
    proposed,
    proposalBackground,
    currentBackground,
    compare,
    changedSinceRun,
    accept: (approve: boolean) => accept_mut.mutate({ item_id: row.id, approve }),
    reject: () => reject_mut.mutate({ item_id: row.id }),
    acceptPending: accept_mut.isPending,
    rejectPending: reject_mut.isPending,
    busy: accept_mut.isPending || reject_mut.isPending
  };
}

/** The "saved again since the run" warning, in full. */
function changedSinceRunText(row: ProposalRow) {
  return `Saved again since the run (now v${row.current.revision}, run saw v${row.based_on_revision}): accepting replaces it — compare first.`;
}

/**
 * One proposal waiting for review: the strokes saved now beside the proposed ones (both on
 * the glyph), the agent's summary, and Accept / Apply-as-unreviewed / Reject.
 */
function ReviewCard({
  row,
  batchId,
  selected,
  onToggle
}: {
  row: ProposalRow;
  batchId: number;
  selected: boolean;
  onToggle: () => void;
}) {
  const review = useProposalReview(row, batchId);
  const { savedNow, proposed } = review;

  return (
    <li className="flex flex-col gap-2 rounded-xl border border-border/70 p-3">
      <div className="flex items-center gap-2">
        <Checkbox
          checked={selected}
          onCheckedChange={(next) => next !== selected && onToggle()}
          aria-label={`Select ${row.current.text}`}
        />
        <span className="w-6 text-center text-lg leading-none">{row.current.text}</span>
        <Link
          to="/admin/agents/gestures/$gestureId"
          params={{ gestureId: String(row.text_gesture_id) }}
          className="min-w-0 flex-1 truncate text-sm font-medium text-foreground no-underline hover:text-primary"
        >
          {scriptName(row.current.script_id)} #{row.text_gesture_id} · v{row.current.revision}
        </Link>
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
              inspect={review.compare}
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
          <GesturePreview
            gestures={proposed}
            backgroundSrc={review.proposalBackground}
            inspect={review.compare}
          />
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
        <Button size="sm" disabled={review.busy} onClick={() => review.accept(true)}>
          {review.acceptPending ? <Spinner /> : null}
          Accept & approve
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={review.busy}
          onClick={() => review.accept(false)}
        >
          Apply as unreviewed
        </Button>
        <Button size="sm" variant="ghost" disabled={review.busy} onClick={review.reject}>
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
 * A proposal as a small tile for the series and sign views: the proposed strokes (a click
 * inspects them, beside what is saved now when it replaces strokes), the summary clamped to
 * two lines, Accept / Reject, and links to its chat and gesture.
 */
function ReviewTile({
  row,
  batchId,
  selected,
  onToggle
}: {
  row: ProposalRow;
  batchId: number;
  selected: boolean;
  onToggle: () => void;
}) {
  const review = useProposalReview(row, batchId);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const replacing = review.savedNow.length > 0;
  const text = row.current.text;

  return (
    <li
      className={cn(
        'flex min-w-0 flex-col gap-1.5 rounded-lg border p-2 transition-colors',
        selected ? 'border-primary/50 bg-primary/5' : 'border-border/70',
        review.changedSinceRun && 'ring-1 ring-amber-500/60'
      )}
    >
      <div className="flex items-center gap-1.5">
        <Checkbox
          checked={selected}
          onCheckedChange={(next) => next !== selected && onToggle()}
          aria-label={`Select ${text}`}
        />
        <span className="min-w-0 truncate text-base leading-none font-medium">{text}</span>
        <span
          className="ml-auto shrink-0 text-[11px] text-muted-foreground tabular-nums"
          title={`${review.proposed.length} strokes proposed`}
        >
          {review.proposed.length} str
        </span>
      </div>
      <div className="relative">
        <GesturePreview
          size="thumb"
          gestures={review.proposed}
          backgroundSrc={review.proposalBackground}
          inspect={review.compare}
        />
        {replacing || review.changedSinceRun ? (
          <div className="pointer-events-none absolute top-1 left-1 flex flex-col items-start gap-1">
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
                title={`Replaces ${review.savedNow.length} saved strokes — click the preview to compare`}
                className="pointer-events-auto rounded-md border border-amber-500/40 bg-background/90 px-1 py-px text-[10px] leading-4 font-medium text-amber-700 dark:text-amber-300"
              >
                Replaces {review.savedNow.length}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
      <button
        type="button"
        title={row.proposal.summary}
        aria-expanded={summaryOpen}
        onClick={() => setSummaryOpen((open) => !open)}
        className={cn(
          'min-h-8 cursor-pointer text-left text-[11px] leading-4 text-muted-foreground hover:text-foreground',
          !summaryOpen && 'line-clamp-2'
        )}
      >
        {row.proposal.summary}
      </button>
      <div className="mt-auto flex items-center gap-0.5">
        <Button
          size="xs"
          disabled={review.busy}
          onClick={() => review.accept(true)}
          title="Accept & approve"
        >
          {review.acceptPending ? <Spinner /> : <CheckIcon />}
          Accept
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          disabled={review.busy}
          onClick={review.reject}
          aria-label={`Reject ${text}`}
          title="Reject"
        >
          {review.rejectPending ? <Spinner /> : <XIcon />}
        </Button>
        <span className="flex-1" />
        {row.chat_id ? (
          <Link
            to="/admin/agents/$chatId"
            params={{ chatId: row.chat_id }}
            className={iconLink}
            aria-label={`Chat of ${text}`}
            title="Open its chat"
          >
            <MessagesSquareIcon />
          </Link>
        ) : null}
        <Link
          to="/admin/agents/gestures/$gestureId"
          params={{ gestureId: String(row.text_gesture_id) }}
          className={iconLink}
          aria-label={`Gesture ${text}`}
          title={`${scriptName(row.current.script_id)} #${row.text_gesture_id} · v${row.current.revision}`}
        >
          <ExternalLinkIcon />
        </Link>
      </div>
    </li>
  );
}

/** A group's heading: the series' base or the sign on ◌, and its script. */
function groupTitle(group: ReviewGroup<GroupedRow>) {
  return group.kind === 'standalone' ? 'Standalone' : group.label;
}

/**
 * One series or sign: a heading with its checkbox, count and "Accept group", then its tiles.
 * "Accept" takes the group's selected proposals when some are, else the whole group.
 */
function ReviewGroupSection({
  group,
  batchId,
  selected,
  setSelected,
  onAccept,
  pending,
  disabled
}: {
  group: ReviewGroup<GroupedRow>;
  batchId: number;
  selected: ReadonlySet<number>;
  setSelected: (ids: number[], on: boolean) => void;
  onAccept: (ids: number[]) => void;
  pending: boolean;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(true);
  const ids = group.items.map((item) => item.id);
  const picked = ids.filter((id) => selected.has(id));
  const all = picked.length === ids.length;
  const replacing = group.items.filter((item) =>
    item.row.current.gestures.some((gesture) => gesture.points.length > 0)
  ).length;
  const title = groupTitle(group);
  const acceptIds = picked.length > 0 ? picked : ids;

  return (
    <section className="flex flex-col gap-2">
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-muted/50 px-2 py-1.5">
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
        {replacing > 0 ? (
          <span
            title="Proposals that replace strokes saved now"
            className="rounded-md border border-amber-500/40 px-1 py-px text-[10px] leading-4 font-medium text-amber-700 dark:text-amber-300"
          >
            {replacing} replace saved
          </span>
        ) : null}
        <Button
          size="xs"
          variant={picked.length > 0 ? 'default' : 'outline'}
          className="ml-auto"
          disabled={disabled}
          onClick={() => onAccept(acceptIds)}
          title={
            picked.length > 0 && !all
              ? 'Accept & approve the ones selected in this group'
              : 'Accept & approve every proposal in this group'
          }
        >
          {pending ? <Spinner /> : null}
          {picked.length > 0 && !all
            ? `Accept selected (${picked.length})`
            : `Accept group (${ids.length})`}
        </Button>
      </header>
      {open ? (
        <ul className="grid list-none grid-cols-2 gap-2 p-0 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
          {group.items.map((item) => (
            <ReviewTile
              key={item.id}
              row={item.row}
              batchId={batchId}
              selected={selected.has(item.id)}
              onToggle={() => setSelected([item.id], !selected.has(item.id))}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/**
 * The review grid of a batch: every proposal with what is saved now, a checkbox per proposal,
 * and "Accept selected" for the bulk. Expansions (का कि … under क) can be reviewed by series
 * or by sign in compact tiles, each group with its own "Accept group". Only mounted on the
 * To-review tab, so the proposals query runs only there.
 */
export function BatchReviewGrid({
  batchId,
  visibleIds
}: {
  batchId: number;
  /** Items the page's script and category filters keep */
  visibleIds: ReadonlySet<number>;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const proposals_q = useQuery(trpc.agents.batch_proposals.queryOptions({ batch_id: batchId }));
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  /** null: the default for what is listed (by base for expansions) */
  const [pickedView, setPickedView] = useState<ReviewView | null>(null);
  /** What a bulk accept runs on: 'all' (the page's button) or a group's key */
  const [pendingKey, setPendingKey] = useState<string | null>(null);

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
  // from every listed proposal, reviewed ones too, so accepting a series does not flip the view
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
  // a proposal reviewed or filtered away no longer counts as selected
  const selectedRows = rows.filter((row) => selected.has(row.id));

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
    // the ones that failed stay selected, with the first reason shown
    const accepted: number[] = [];
    const failed: number[] = [];
    let firstError = '';
    for (const itemId of ids) {
      try {
        await bulk_mut.mutateAsync({ item_id: itemId, approve: true });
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
    return <p className="py-6 text-center text-sm text-muted-foreground">Nothing to review.</p>;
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
          {selectedRows.length} of {rows.length} selected
        </span>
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
        <Button
          size="sm"
          disabled={selectedRows.length === 0 || bulkPending}
          onClick={() =>
            void acceptIds(
              selectedRows.map((row) => row.id),
              'all'
            )
          }
        >
          {pendingKey === 'all' ? <Spinner /> : null}
          Accept selected ({selectedRows.length})
        </Button>
      </div>
      {view === 'flat' ? (
        <ul className="grid list-none gap-3 p-0 sm:grid-cols-2">
          {rows.map(({ id, row }) => (
            <ReviewCard
              key={id}
              row={row}
              batchId={batchId}
              selected={selected.has(id)}
              onToggle={() => setSelected([id], !selected.has(id))}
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
            onAccept={(ids) => void acceptIds(ids, group.key)}
            pending={pendingKey === group.key}
            disabled={bulkPending}
          />
        ))
      )}
    </div>
  );
}
