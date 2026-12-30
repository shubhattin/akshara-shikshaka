import {
  defaultReviewView,
  groupProposals,
  splitAkshara,
  type ReviewGroup,
  type ReviewView
} from '~/components/pages/agents/batches/review_groups';
import type { FontItem, StagedFonts } from './font_staging';

/** How `Manage fonts` lays a category out: sections, series or signs, and the quick filters. */

export type FontFilter = 'all' | 'multi' | 'staged';

export type FontGroup = ReviewGroup<FontItem>;

export type FontSection = {
  key: 'all' | 'ordered' | 'unordered';
  /** Null when the category has a single section, which needs no heading */
  title: string | null;
  groups: FontGroup[];
};

/** Are there enough signed akṣaras to make series/sign grouping useful (skipping Svara’s अं/अः)? */
export function canGroup(items: readonly FontItem[]): boolean {
  const bases = new Set<string>();
  let signed = 0;
  for (const item of items) {
    const parts = splitAkshara(item.text);
    if (!parts) continue;
    signed += 1;
    bases.add(parts.base);
    if (signed >= 3 || bases.size >= 2) return true;
  }
  return false;
}

/**
 * By base for a category of expansions (Guṇitākṣara: most gestures carry a sign, in series of
 * two or more), flat for the others. Svara has अं and अः too, but they are no series of अ.
 */
export function defaultGrouping(items: readonly FontItem[]): ReviewView {
  const signed = items.filter((item) => splitAkshara(item.text) !== null).length;
  return signed * 2 > items.length ? defaultReviewView(items) : 'flat';
}

export const isMultiFont = (item: FontItem) => item.variants.length > 1;

export function filterFontItems(
  items: readonly FontItem[],
  { filter, search, staged }: { filter: FontFilter; search: string; staged: StagedFonts }
): FontItem[] {
  const text = search.trim().normalize('NFC');
  const key = text.toLowerCase();
  return items.filter(
    (item) =>
      (filter === 'all' || (filter === 'multi' ? isMultiFont(item) : staged.has(item.id))) &&
      (!text ||
        item.text.normalize('NFC').includes(text) ||
        item.text_key.toLowerCase().includes(key))
  );
}

/** Ordered gestures first, then the ones without a lesson order, each grouped by `view`. */
export function fontSections(items: readonly FontItem[], view: ReviewView): FontSection[] {
  const ordered = items.filter((item) => item.lesson_order !== null);
  const unordered = items.filter((item) => item.lesson_order === null);
  if (ordered.length === 0 || unordered.length === 0) {
    return [{ key: 'all', title: null, groups: groupProposals(items, view) }];
  }
  const section = (key: 'ordered' | 'unordered', title: string, own: FontItem[]): FontSection => ({
    key,
    title,
    // a series can be in both sections
    groups: groupProposals(own, view).map((group) => ({ ...group, key: `${key}:${group.key}` }))
  });
  return [section('ordered', 'Ordered', ordered), section('unordered', 'Unordered', unordered)];
}
