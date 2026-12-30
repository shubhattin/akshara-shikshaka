import { shortFontLabel } from '~/components/gesture/short_font_label';
import type { FontFamily } from '~/state/font_families';
import { fontLabel, fontsForScript } from '~/state/font_scripts';

/**
 * Font changes chosen on the gestures list but not saved yet, and everything computed from them.
 * Pure, so it is tested on its own; the components of `Manage fonts` only render it.
 */

/** The font learners practice a gesture in; null for none, which makes the gesture a draft. */
export type FontChoice = FontFamily | null;

export type FontVariant = {
  id: number;
  font_family: FontFamily;
  /** Strokes with points; 0 is an empty variant */
  stroke_count: number;
  is_current: boolean;
  /** Its strokes were copied from another font and never adjusted */
  is_copied: boolean;
};

/** A gesture of the list with all its fonts; `lesson_order` is null for an unordered one. */
export type FontItem = {
  id: number;
  uuid: string;
  text: string;
  text_key: string;
  script_id: number;
  lesson_order: number | null;
  /** In the order of the script's fonts */
  variants: readonly FontVariant[];
};

export type FontCategory = { id: number; name: string };

/** One gesture's new font, with what the overview shows of it while its category is not loaded. */
export type StagedChange = {
  gestureId: number;
  uuid: string;
  text: string;
  order: number | null;
  categoryId: number;
  categoryName: string;
  fromFont: FontChoice;
  fromVariantId: number | null;
  fromStrokes: number;
  toFont: FontChoice;
  toVariantId: number | null;
  toStrokes: number;
  toIsCopied: boolean;
};

/** Staged changes by gesture id. Only real changes: choosing the saved font again removes one. */
export type StagedFonts = ReadonlyMap<number, StagedChange>;

export const NO_STAGED_FONTS: StagedFonts = new Map();

/** `Noto Sans`, `Adobe`, … or `Draft`. */
export const fontChoiceLabel = (font: FontChoice) => (font ? shortFontLabel(font) : 'Draft');

// ---------------------------------------------------------------- one gesture

export const currentVariant = (item: FontItem) =>
  item.variants.find((variant) => variant.is_current) ?? null;

const variantInFont = (item: FontItem, font: FontFamily) =>
  item.variants.find((variant) => variant.font_family === font);

/** The variant the gesture has once the staged change is saved; null for a draft. */
export const effectiveVariant = (item: FontItem, change: StagedChange | undefined) =>
  change
    ? (item.variants.find((variant) => variant.id === change.toVariantId) ?? null)
    : currentVariant(item);

/** The change that gives `item` this variant, or null when it has it already. */
function changeTo(
  item: FontItem,
  target: FontVariant | null,
  category: FontCategory
): StagedChange | null {
  const current = currentVariant(item);
  if ((current?.id ?? null) === (target?.id ?? null)) return null;
  return {
    gestureId: item.id,
    uuid: item.uuid,
    text: item.text,
    order: item.lesson_order,
    categoryId: category.id,
    categoryName: category.name,
    fromFont: current?.font_family ?? null,
    fromVariantId: current?.id ?? null,
    fromStrokes: current?.stroke_count ?? 0,
    toFont: target?.font_family ?? null,
    toVariantId: target?.id ?? null,
    toStrokes: target?.stroke_count ?? 0,
    toIsCopied: target !== null && target.is_copied && target.stroke_count > 0
  };
}

/** Learners would get this gesture without strokes. */
export const isEmptyTarget = (change: StagedChange) =>
  change.toVariantId !== null && change.toStrokes === 0;

/** How one font (or Draft) of a gesture stands: what a pill or a table cell shows. */
export type ChoiceState = {
  /** Undefined when the gesture does not have the font; null for Draft */
  variant: FontVariant | null | undefined;
  /**
   * `current`: saved and staying. `staged`: replaces the saved one. `was`: saved, being replaced.
   * `missing`: the gesture has no such variant, so it can't be chosen.
   */
  status: 'current' | 'staged' | 'was' | 'available' | 'missing';
  /** The variant has no strokes */
  empty: boolean;
  /** Its strokes are an unverified copy */
  copied: boolean;
};

export function choiceState(
  item: FontItem,
  change: StagedChange | undefined,
  font: FontChoice
): ChoiceState {
  const variant = font === null ? null : variantInFont(item, font);
  if (variant === undefined) return { variant, status: 'missing', empty: false, copied: false };
  const id = variant?.id ?? null;
  const isSaved = (currentVariant(item)?.id ?? null) === id;
  const isStaged = change !== undefined && change.toVariantId === id;
  return {
    variant,
    status: isStaged ? 'staged' : !isSaved ? 'available' : change ? 'was' : 'current',
    empty: variant !== null && variant.stroke_count === 0,
    copied: variant !== null && variant.is_copied && variant.stroke_count > 0
  };
}

/** The explanation shown on hover: the full font name, its strokes and what choosing it does. */
export function choiceTitle(font: FontChoice, { variant, status, empty, copied }: ChoiceState) {
  if (variant === undefined) return `No ${fontLabel(font ?? '')} variant. Add it in the editor.`;
  const count = variant?.stroke_count ?? 0;
  const parts = [
    font ? fontLabel(font) : 'Draft: hidden from learners',
    font && (empty ? '0 strokes (empty)' : `${count} stroke${count === 1 ? '' : 's'}`),
    copied && 'copied from another font, not verified for this glyph',
    status === 'current' && 'current',
    status === 'staged' && 'staged',
    status === 'was' && 'current until saved'
  ];
  return parts.filter(Boolean).join(' · ');
}

// ---------------------------------------------------------------- staging

/** Stage one gesture's font. A font it does not have changes nothing. */
export function stageFont(
  staged: StagedFonts,
  item: FontItem,
  font: FontChoice,
  category: FontCategory
): StagedFonts {
  return stageFonts(staged, [item], font, category);
}

/** `stageFont` for many gestures at once. */
function stageFonts(
  staged: StagedFonts,
  items: readonly FontItem[],
  font: FontChoice,
  category: FontCategory
): StagedFonts {
  const next = new Map(staged);
  for (const item of items) {
    const target = font === null ? null : variantInFont(item, font);
    if (target === undefined) continue;
    const change = changeTo(item, target, category);
    if (change) next.set(item.id, change);
    else next.delete(item.id);
  }
  return next;
}

/** Take the staged changes of these gestures back. */
export function unstage(staged: StagedFonts, gestureIds: Iterable<number>): StagedFonts {
  const next = new Map(staged);
  for (const id of gestureIds) next.delete(id);
  return next.size === staged.size ? staged : next;
}

export const dropEmptyTargets = (staged: StagedFonts): StagedFonts =>
  unstage(
    staged,
    [...staged.values()].filter(isEmptyTarget).map((change) => change.gestureId)
  );

export const dropDraftTargets = (staged: StagedFonts): StagedFonts =>
  unstage(
    staged,
    [...staged.values()]
      .filter((change) => change.toFont === null)
      .map((change) => change.gestureId)
  );

/** What setting many gestures to one font does: which change, and why the others don't. */
export type BulkPlan = {
  font: FontChoice;
  items: FontItem[];
  /** Without a variant in this font */
  missing: number;
  /** Left out by "Drawn only": the variant has no strokes */
  empty: number;
};

export function planBulk(
  items: readonly FontItem[],
  font: FontChoice,
  staged: StagedFonts,
  drawnOnly: boolean
): BulkPlan {
  const plan: BulkPlan = { font, items: [], missing: 0, empty: 0 };
  for (const item of items) {
    const effective = effectiveVariant(item, staged.get(item.id));
    const target = font === null ? null : variantInFont(item, font);
    if (target === undefined) plan.missing += 1;
    else if ((effective?.id ?? null) === (target?.id ?? null)) continue;
    else if (drawnOnly && target?.stroke_count === 0) plan.empty += 1;
    else plan.items.push(item);
  }
  return plan;
}

export const applyBulk = (
  staged: StagedFonts,
  { items, font }: BulkPlan,
  category: FontCategory
): StagedFonts => stageFonts(staged, items, font, category);

/** `Staged 10 → Adobe · skipped 2 without Adobe, 1 empty` */
export function bulkMessage({ font, items, missing, empty }: BulkPlan): string {
  const name = fontChoiceLabel(font);
  const skipped = [missing > 0 && `${missing} without ${name}`, empty > 0 && `${empty} empty`]
    .filter(Boolean)
    .join(', ');
  const done = items.length > 0 ? `Staged ${items.length} → ${name}` : `Nothing to set to ${name}`;
  return skipped ? `${done} · skipped ${skipped}` : done;
}

/**
 * Staged changes dropped by a category refresh because the gesture left the category or its
 * target variant was deleted (not ones that simply became the current font already).
 */
export function droppedBySync(
  staged: StagedFonts,
  items: readonly FontItem[],
  category: FontCategory
): StagedChange[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const dropped: StagedChange[] = [];
  for (const [id, change] of staged) {
    const item = byId.get(id);
    if (!item) {
      if (change.categoryId === category.id) dropped.push(change);
      continue;
    }
    if (
      change.toVariantId !== null &&
      !item.variants.some((variant) => variant.id === change.toVariantId)
    ) {
      dropped.push(change);
    }
  }
  return dropped;
}

/**
 * Bring staged changes up to date with a category just loaded: their old and new variants as they
 * are now, without the ones that are saved already or whose gesture or font is gone.
 */
export function syncStaged(
  staged: StagedFonts,
  items: readonly FontItem[],
  category: FontCategory
): StagedFonts {
  const byId = new Map(items.map((item) => [item.id, item]));
  const next = new Map<number, StagedChange>();
  let changed = false;
  for (const [id, change] of staged) {
    const item = byId.get(id);
    if (!item) {
      if (change.categoryId === category.id) changed = true;
      else next.set(id, change);
      continue;
    }
    const target =
      change.toVariantId === null ? null : item.variants.find((v) => v.id === change.toVariantId);
    const fresh = target === undefined ? null : changeTo(item, target, category);
    if (!fresh) changed = true;
    else if (isSameChange(fresh, change)) next.set(id, change);
    else {
      next.set(id, fresh);
      changed = true;
    }
  }
  return changed ? next : staged;
}

const isSameChange = (a: StagedChange, b: StagedChange) =>
  a.uuid === b.uuid &&
  a.text === b.text &&
  a.order === b.order &&
  a.categoryId === b.categoryId &&
  a.categoryName === b.categoryName &&
  a.fromVariantId === b.fromVariantId &&
  a.fromStrokes === b.fromStrokes &&
  a.toVariantId === b.toVariantId &&
  a.toStrokes === b.toStrokes &&
  a.toIsCopied === b.toIsCopied;

// ---------------------------------------------------------------- undo and redo

export type StagingHistory = {
  /** Oldest first */
  past: readonly StagedFonts[];
  present: StagedFonts;
  /** The next redo first */
  future: readonly StagedFonts[];
};

export const EMPTY_HISTORY: StagingHistory = { past: [], present: NO_STAGED_FONTS, future: [] };

const MAX_UNDO_STEPS = 100;

export type StagingAction =
  | { type: 'edit'; edit: (staged: StagedFonts) => StagedFonts }
  | { type: 'undo' }
  | { type: 'redo' }
  /** Forget everything, undo steps too: after a save or a switch to another script */
  | { type: 'reset' }
  | { type: 'sync'; items: readonly FontItem[]; category: FontCategory };

/** Do both lead to the same saved fonts? */
const sameTargets = (a: StagedFonts, b: StagedFonts) =>
  a === b ||
  (a.size === b.size &&
    [...a].every(([id, change]) => {
      const other = b.get(id);
      return other !== undefined && other.toVariantId === change.toVariantId;
    }));

function syncHistory(
  history: StagingHistory,
  items: readonly FontItem[],
  category: FontCategory
): StagingHistory {
  const before = [...history.past, history.present, ...history.future];
  const steps = before.map((staged) => syncStaged(staged, items, category));
  if (steps.every((staged, i) => staged === before[i])) return history;
  const at = history.past.length;
  const present = steps[at] ?? NO_STAGED_FONTS;
  // steps that no longer differ from the one next to them would undo or redo nothing
  return {
    past: steps.slice(0, at).filter((staged, i) => !sameTargets(staged, steps[i + 1] ?? present)),
    present,
    future: steps
      .slice(at + 1)
      .filter((staged, i) => !sameTargets(staged, steps[at + i] ?? present))
  };
}

export function stagingReducer(history: StagingHistory, action: StagingAction): StagingHistory {
  const { past, present, future } = history;
  switch (action.type) {
    case 'edit': {
      const next = action.edit(present);
      if (sameTargets(next, present)) return history;
      return { past: [...past, present].slice(-MAX_UNDO_STEPS), present: next, future: [] };
    }
    case 'undo': {
      const previous = past.at(-1);
      if (!previous) return history;
      return { past: past.slice(0, -1), present: previous, future: [present, ...future] };
    }
    case 'redo': {
      const [next, ...rest] = future;
      if (!next) return history;
      return { past: [...past, present], present: next, future: rest };
    }
    case 'reset':
      return EMPTY_HISTORY;
    case 'sync':
      return syncHistory(history, action.items, action.category);
  }
}

// ---------------------------------------------------------------- overview

export type StagedSummary = {
  total: number;
  /** One font to another */
  swaps: number;
  /** Drafts learners get to see */
  published: number;
  /** Gestures hidden from learners */
  drafted: number;
  /** New fonts without strokes */
  empty: number;
  /** New fonts whose strokes are an unverified copy */
  copied: number;
};

export function summarizeStaged(changes: Iterable<StagedChange>): StagedSummary {
  const summary = { total: 0, swaps: 0, published: 0, drafted: 0, empty: 0, copied: 0 };
  for (const change of changes) {
    summary.total += 1;
    if (change.toFont === null) summary.drafted += 1;
    else if (change.fromFont === null) summary.published += 1;
    else summary.swaps += 1;
    if (isEmptyTarget(change)) summary.empty += 1;
    if (change.toIsCopied) summary.copied += 1;
  }
  return summary;
}

export type FontTransition = { from: FontChoice; to: FontChoice; count: number };

/** How many gestures go from which font to which, the most common first. */
export function fontTransitions(changes: Iterable<StagedChange>): FontTransition[] {
  const transitions = new Map<string, FontTransition>();
  for (const { fromFont, toFont } of changes) {
    const key = `${fromFont}>${toFont}`;
    const known = transitions.get(key);
    if (known) known.count += 1;
    else transitions.set(key, { from: fromFont, to: toFont, count: 1 });
  }
  return [...transitions.values()].sort((a, b) => b.count - a.count);
}

export type StagedCategory = FontCategory & { changes: StagedChange[] };

/** The staged changes by category, in the order the categories were first staged in. */
export function stagedByCategory(changes: Iterable<StagedChange>): StagedCategory[] {
  const categories = new Map<number, StagedCategory>();
  for (const change of changes) {
    const known = categories.get(change.categoryId);
    if (known) known.changes.push(change);
    else {
      categories.set(change.categoryId, {
        id: change.categoryId,
        name: change.categoryName,
        changes: [change]
      });
    }
  }
  const position = ({ order }: StagedChange) => order ?? Number.MAX_SAFE_INTEGER;
  for (const category of categories.values()) {
    category.changes.sort((a, b) => position(a) - position(b) || a.gestureId - b.gestureId);
  }
  return [...categories.values()];
}

/** The input of `batch_set_current_variants`. */
export const stagedUpdates = (changes: Iterable<StagedChange>) =>
  [...changes].map(({ gestureId, uuid, fromVariantId, toVariantId }) => ({
    gestureId,
    uuid,
    variantId: toVariantId,
    expectedCurrentVariantId: fromVariantId
  }));

// ---------------------------------------------------------------- many gestures

/** The script's fonts, then any other font these gestures still have. */
export function fontColumns(scriptId: number, items: readonly FontItem[]): FontFamily[] {
  const used = items.flatMap((item) => item.variants.map((variant) => variant.font_family));
  return [...new Set([...fontsForScript(scriptId), ...used])];
}

export type FontCount = { font: FontChoice; count: number };

/** How many gestures have each font once the staged changes are saved, drafts last. */
export function fontMix(
  items: readonly FontItem[],
  staged: StagedFonts,
  fonts: readonly FontFamily[]
): FontCount[] {
  const counts = new Map<FontChoice, number>();
  for (const item of items) {
    const font = effectiveVariant(item, staged.get(item.id))?.font_family ?? null;
    counts.set(font, (counts.get(font) ?? 0) + 1);
  }
  return [...fonts, null].flatMap((font) => {
    const count = counts.get(font);
    return count ? [{ font, count }] : [];
  });
}

/** Of these gestures, how many have strokes in the font. */
export const drawnInFont = (items: readonly FontItem[], font: FontFamily) =>
  items.filter((item) => (variantInFont(item, font)?.stroke_count ?? 0) > 0).length;

export const hasFont = (items: readonly FontItem[], font: FontFamily) =>
  items.some((item) => variantInFont(item, font) !== undefined);

/** Ids of the gestures here with a staged change. */
export const stagedIds = (items: readonly FontItem[], staged: StagedFonts) =>
  items.filter((item) => staged.has(item.id)).map((item) => item.id);
