import { ACTIVE_ITEM_STATUSES, type BatchItemStatus } from '~/agents/batch';
import type { FontFamily } from '~/state/font_families';

/** A gesture of the sidebar's Gestures tab, as `agents.sidebar_gestures` returns it. */
export type SidebarGesture = {
  id: number;
  text: string;
  text_key: string;
  script_id: number;
  /** Of the font it is shown in, like `strokes` */
  revision: number;
  updated_at: Date | string;
  strokes: number;
  /** The font learners practice; null for a draft */
  current_font: FontFamily | null;
  is_draft: boolean;
  variant_count: number;
  category_id: number | null;
  lesson_order: number | null;
  chats: number;
  latest_activity: Date | string;
  streaming: boolean;
  has_pending_chat_proposal: boolean;
  /** Font of the newest focused chat holding an unapplied proposal (null if free chat or none) */
  pending_chat_proposal_font?: FontFamily | null;
  /** Batches it ran in, newest first */
  batches: {
    batch_id: number;
    font_family: FontFamily;
    status: BatchItemStatus;
    chat_id: string | null;
    /** Strokes of the item's proposal while it waits for review (null otherwise) */
    proposed_strokes?: number | null;
    batch_title: string;
    batch_created_at: Date | string;
  }[];
};

export type SidebarCategory = { id: number; name: string; order: number };

export const SIDEBAR_GROUP_MODES = ['category', 'batch', 'recent'] as const;
export type SidebarGroupMode = (typeof SIDEBAR_GROUP_MODES)[number];

export const SIDEBAR_GROUP_META = {
  category: { label: 'Category', hint: 'By script and lesson category, in lesson order' },
  batch: { label: 'Batch', hint: 'By the batch each gesture ran in, newest first' },
  recent: { label: 'Recent', hint: 'Most recently active first' }
} as const satisfies Record<SidebarGroupMode, { label: string; hint: string }>;

export const SIDEBAR_STATUSES = ['to_review', 'running', 'saved', 'empty'] as const;
export type SidebarStatus = (typeof SIDEBAR_STATUSES)[number];

export const SIDEBAR_STATUS_META = {
  to_review: { label: 'To review', hint: 'A batch or chat proposal waits for review' },
  running: {
    label: 'Running',
    hint: 'An agent is working on it now: a batch run queued or running, or a chat replying'
  },
  saved: { label: 'Saved', hint: 'Has saved strokes' },
  empty: { label: 'Empty', hint: 'No strokes saved yet' }
} as const satisfies Record<SidebarStatus, { label: string; hint: string }>;

/** A batch or chat proposal for this gesture waits for review. */
export const hasPendingProposal = (
  g: Pick<SidebarGesture, 'batches' | 'has_pending_chat_proposal'>
) => g.has_pending_chat_proposal || g.batches.some((batch) => batch.status === 'proposed');

/** A batch run for this gesture still waits or runs. */
const ACTIVE = new Set<BatchItemStatus>(ACTIVE_ITEM_STATUSES);
export const hasActiveBatchRun = (g: Pick<SidebarGesture, 'batches'>) =>
  g.batches.some((batch) => ACTIVE.has(batch.status));

/** An agent works on it right now: a batch run waits or runs, or one of its chats is replying. */
export const isAgentWorking = (g: Pick<SidebarGesture, 'batches' | 'streaming'>) =>
  g.streaming || hasActiveBatchRun(g);

/**
 * The font to open a gesture's review in: its run's in a batch, else the font a proposal waits in,
 * which may not be the current one (undefined opens that).
 */
export function reviewFont(
  gesture: Pick<
    SidebarGesture,
    'batches' | 'has_pending_chat_proposal' | 'pending_chat_proposal_font'
  >,
  /** Its focused chats, newest first */
  chats: readonly { focus_font_family: FontFamily | null }[],
  batchId?: number
): FontFamily | undefined {
  const { batches } = gesture;
  if (batchId !== undefined) return batches.find((b) => b.batch_id === batchId)?.font_family;
  const waiting = batches.find((b) => b.status === 'proposed');
  if (waiting) return waiting.font_family;
  return gesture.has_pending_chat_proposal
    ? (gesture.pending_chat_proposal_font ?? chats[0]?.focus_font_family ?? undefined)
    : undefined;
}

/** Does the gesture show under this status chip? */
export function matchesStatus(g: SidebarGesture, status: SidebarStatus): boolean {
  if (status === 'to_review') return hasPendingProposal(g);
  if (status === 'running') return isAgentWorking(g);
  if (status === 'empty') return g.strokes === 0;
  return g.strokes > 0;
}

/**
 * What a gesture's item in a batch needs from the admin, most urgent first: a proposal to
 * review, an agent at work, a run that failed, a proposal turned down; or nothing (applied).
 */
export const BATCH_ROW_STATES = ['to_review', 'working', 'failed', 'rejected', 'applied'] as const;
export type BatchRowState = (typeof BATCH_ROW_STATES)[number];

/** One row: a gesture, and (grouped by batch) its item's state in that batch. */
export type SidebarEntry = {
  gesture: SidebarGesture;
  batchStatus: BatchItemStatus | null;
  /** Grouped by batch: what the item needs (see `batchRowState`) */
  state?: BatchRowState;
  /** Grouped by batch, a proposal waiting: its stroke count (saved → proposed) */
  proposedStrokes?: number | null;
  /** Grouped by batch: strokes saved in the batch's font; null when only another font is counted */
  savedStrokes?: number | null;
};

/**
 * The state of a gesture's item in one batch. A chat proposal newer than the last save counts
 * for the gesture's newest batch only (it was steered from that run, or after it).
 */
export function batchRowState(
  gesture: Pick<SidebarGesture, 'streaming' | 'has_pending_chat_proposal'>,
  status: BatchItemStatus,
  newestBatch: boolean
): BatchRowState {
  if (status === 'queued' || status === 'running' || (newestBatch && gesture.streaming)) {
    return 'working';
  }
  if (status === 'proposed' || (newestBatch && gesture.has_pending_chat_proposal)) {
    return 'to_review';
  }
  if (status === 'failed' || status === 'no_proposal' || status === 'cancelled') return 'failed';
  if (status === 'rejected' || status === 'superseded') return 'rejected';
  return 'applied';
}

/** Is this row's proposal waiting? Under a batch, only that batch's own item counts. */
const entryToReview = (e: SidebarEntry) =>
  e.state !== undefined ? e.state === 'to_review' : hasPendingProposal(e.gesture);

/** Does the row show under any of these status chips (none selected: all)? */
function entryMatches(e: SidebarEntry, statuses: readonly SidebarStatus[]) {
  return (
    statuses.length === 0 ||
    statuses.some((s) => (s === 'to_review' ? entryToReview(e) : matchesStatus(e.gesture, s)))
  );
}

export type SidebarGroup = {
  key: string;
  label: string;
  /** A batch group links to its batch page */
  batchId?: number;
  entries: SidebarEntry[];
  /** Entries with a proposal waiting (counted once per gesture, nested groups included) */
  toReview: number;
  /** Nested groups (script → category when every script is shown) */
  children?: SidebarGroup[];
  /** A batch: how many of its items are in each state (all of them, whatever the filters) */
  progress?: Record<BatchRowState, number>;
  /** A batch: the applied rows, folded away under the ones that need attention (`entries`) */
  settled?: SidebarEntry[];
  /** A batch spanning several scripts (rows then name their script) */
  multiScript?: boolean;
};

export type SidebarFilters = {
  mode: SidebarGroupMode;
  /** Script id, or every script */
  script: number | 'all';
  /** Gestures matching any of these show; none selected shows all */
  statuses: readonly SidebarStatus[];
  /** Lower-cased search text; empty matches all */
  needle?: string;
};

const time = (value: Date | string) => new Date(value).getTime();

/** Lesson order within a category; gestures without a lesson after, by text. */
function byLessonOrder(a: SidebarGesture, b: SidebarGesture) {
  const ao = a.lesson_order ?? Number.POSITIVE_INFINITY;
  const bo = b.lesson_order ?? Number.POSITIVE_INFINITY;
  return ao - bo || a.text.localeCompare(b.text) || a.id - b.id;
}

const entry = (gesture: SidebarGesture, batchStatus: BatchItemStatus | null = null) => ({
  gesture,
  batchStatus
});

function group(
  key: string,
  label: string,
  entries: SidebarEntry[],
  extra: Partial<SidebarGroup> = {}
): SidebarGroup {
  const pending = new Set(entries.filter(entryToReview).map((e) => e.gesture.id));
  return { key, label, entries, toReview: pending.size, ...extra };
}

/** Category groups in category order (Uncategorized last), each in lesson order. */
function categoryGroups(
  gestures: SidebarGesture[],
  categories: readonly SidebarCategory[],
  keyPrefix: string
): SidebarGroup[] {
  const known = new Set(categories.map((c) => c.id));
  const groups = categories
    .map((category) =>
      group(
        `${keyPrefix}cat:${category.id}`,
        category.name,
        gestures
          .filter((g) => g.category_id === category.id)
          .sort(byLessonOrder)
          .map((g) => entry(g))
      )
    )
    .filter((g) => g.entries.length > 0);
  const rest = gestures
    .filter((g) => g.category_id === null || !known.has(g.category_id))
    .sort(byLessonOrder);
  if (rest.length > 0) {
    groups.push(
      group(
        `${keyPrefix}cat:none`,
        'Uncategorized',
        rest.map((g) => entry(g))
      )
    );
  }
  return groups;
}

/** Position of a gesture's category, for ordering gestures across categories. */
function categoryRank(categories: readonly SidebarCategory[]) {
  const rank = new Map(categories.map((c, index) => [c.id, index]));
  return (g: SidebarGesture) =>
    g.category_id === null ? categories.length : (rank.get(g.category_id) ?? categories.length);
}

const stateRank = (e: SidebarEntry) => BATCH_ROW_STATES.indexOf(e.state ?? 'applied');

/**
 * A batch inbox: one group per batch (newest first) with its progress; inside, the rows that
 * need attention (to review, working, failed, rejected — in that order), the applied ones folded
 * into `settled`. Status chips filter the rows; the progress always counts the whole batch.
 */
function batchGroups(
  gestures: SidebarGesture[],
  categories: readonly SidebarCategory[],
  statuses: readonly SidebarStatus[]
): SidebarGroup[] {
  const rank = categoryRank(categories);
  const order = (a: SidebarEntry, b: SidebarEntry) =>
    stateRank(a) - stateRank(b) ||
    a.gesture.script_id - b.gesture.script_id ||
    rank(a.gesture) - rank(b.gesture) ||
    byLessonOrder(a.gesture, b.gesture);
  type Batch = {
    title: string;
    entries: SidebarEntry[];
    progress: Record<BatchRowState, number>;
    scripts: Set<number>;
  };
  const batches = new Map<number, Batch>();
  const loose: SidebarEntry[] = [];
  for (const gesture of gestures) {
    if (gesture.batches.length === 0 && entryMatches(entry(gesture), statuses)) {
      loose.push(entry(gesture));
    }
    gesture.batches.forEach((item, index) => {
      let batch = batches.get(item.batch_id);
      if (!batch) {
        batch = {
          title: item.batch_title,
          entries: [],
          progress: { to_review: 0, working: 0, failed: 0, rejected: 0, applied: 0 },
          scripts: new Set()
        };
        batches.set(item.batch_id, batch);
      }
      // batches come newest first
      const state = batchRowState(gesture, item.status, index === 0);
      batch.progress[state] += 1;
      batch.scripts.add(gesture.script_id);
      const row: SidebarEntry = {
        gesture,
        batchStatus: item.status,
        state,
        proposedStrokes: state === 'to_review' ? (item.proposed_strokes ?? null) : null,
        // `strokes` are the current font's
        savedStrokes: item.font_family === gesture.current_font ? gesture.strokes : null
      };
      if (entryMatches(row, statuses)) batch.entries.push(row);
    });
  }
  const groups = [...batches]
    .sort(([a], [b]) => b - a)
    .map(([id, batch]) => {
      const rows = batch.entries.sort(order);
      return group(
        `batch:${id}`,
        batch.title ? `#${id} ${batch.title}` : `Batch #${id}`,
        rows.filter((row) => row.state !== 'applied'),
        {
          batchId: id,
          progress: batch.progress,
          settled: rows.filter((row) => row.state === 'applied'),
          multiScript: batch.scripts.size > 1
        }
      );
    })
    // a batch shows while any of its rows passes the filters
    .filter((g) => g.entries.length + (g.settled?.length ?? 0) > 0);
  if (loose.length > 0) groups.push(group('batch:none', 'Not in a batch', loose.sort(order)));
  return groups;
}

/**
 * The Gestures tab as groups: by script and category (lesson order, so rows stay put), by
 * batch, or one recency-ordered list. `scriptName` labels script groups.
 */
export function buildSidebarTree(
  all: readonly SidebarGesture[],
  categories: readonly SidebarCategory[],
  filters: SidebarFilters,
  scriptName: (id: number) => string
): SidebarGroup[] {
  const inView = all.filter(
    (g) =>
      (filters.script === 'all' || g.script_id === filters.script) &&
      matchesSidebarSearch(g, filters.needle ?? '', scriptName(g.script_id))
  );
  // by batch, the chips filter rows (a gesture's state differs per batch) and progress counts all
  if (filters.mode === 'batch') return batchGroups(inView, categories, filters.statuses);
  const gestures = inView.filter(
    (g) => filters.statuses.length === 0 || filters.statuses.some((s) => matchesStatus(g, s))
  );
  if (filters.mode === 'recent') {
    const entries = [...gestures]
      .sort((a, b) => time(b.latest_activity) - time(a.latest_activity) || b.id - a.id)
      .map((g) => entry(g));
    return entries.length > 0 ? [group('recent', 'Recent', entries)] : [];
  }
  if (filters.script !== 'all') return categoryGroups(gestures, categories, '');
  const scripts = [...new Set(gestures.map((g) => g.script_id))].sort((a, b) => a - b);
  return scripts.map((scriptId) => {
    const inScript = gestures.filter((g) => g.script_id === scriptId);
    const children = categoryGroups(inScript, categories, `script:${scriptId}:`);
    return group(
      `script:${scriptId}`,
      scriptName(scriptId),
      children.flatMap((c) => c.entries),
      { children }
    );
  });
}

/** Counts per status chip, among gestures of the chosen script. */
export function statusCounts(all: readonly SidebarGesture[], script: number | 'all') {
  const inScript = all.filter((g) => script === 'all' || g.script_id === script);
  const count = (status: SidebarStatus) => inScript.filter((g) => matchesStatus(g, status)).length;
  return {
    to_review: count('to_review'),
    running: count('running'),
    saved: count('saved'),
    empty: count('empty')
  } satisfies Record<SidebarStatus, number>;
}

/** Does a search match this gesture (its text, key, script or batch titles)? */
export function matchesSidebarSearch(g: SidebarGesture, needle: string, scriptName: string) {
  if (!needle) return true;
  return [g.text, g.text_key, scriptName, `#${g.id}`, ...g.batches.map((b) => b.batch_title)]
    .join(' ')
    .toLowerCase()
    .includes(needle);
}
