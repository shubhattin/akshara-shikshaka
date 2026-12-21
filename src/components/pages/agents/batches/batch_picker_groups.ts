import { splitAkshara } from '~/agents/gesture_creator/base_strokes';
import { compareSigns } from './review_groups';

/**
 * Curriculum-ordered layout for the New Batch gesture picker (`StartBatchDialog`).
 *
 * Preserves the `/learn` order (category order → lesson order → input order) and groups
 * Expansions by their base akṣara (e.g. का कि की … under क) so each base can carry a
 * select-all checkbox without making the base itself selectable.
 */

export type PickerGesture = {
  id: number;
  text: string;
  script_id: number;
  category_id: number | null;
  category_order: number | null;
  lesson_order: number | null;
};

export type PickerCategory = {
  id: number;
  name: string;
  order: number;
};

export type PickerSeriesGroup<T> = {
  key: string;
  base: string;
  script_id: number;
  items: T[];
};

export type PickerSection<T> =
  | {
      kind: 'grid';
      key: string;
      category_id: number | null;
      title: string;
      items: T[];
    }
  | {
      kind: 'series';
      key: string;
      category_id: number | null;
      title: string;
      groups: PickerSeriesGroup<T>[];
      standalone: T[];
    };

export type PickerLayout<T> = {
  sections: PickerSection<T>[];
  shownCount: number;
  totalCount: number;
  truncated: boolean;
};

type OrderKey = readonly [number, number, number, number];

const compareKeys = (a: OrderKey, b: OrderKey) =>
  a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3];

const minKey = (keys: OrderKey[]): OrderKey =>
  keys.reduce((best, key) => (compareKeys(key, best) < 0 ? key : best));

const normalizeCategoryName = (name: string) =>
  name
    .trim()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

const isExpansionCategory = (name: string) => {
  const normalized = normalizeCategoryName(name);
  return normalized === 'gunitaksara' || normalized === 'expansions';
};

function buildSeriesSection<T extends PickerGesture>(
  cat: { id: number | null; name: string },
  inCat: readonly T[],
  keys: ReadonlyMap<T, OrderKey>
): PickerSection<T> {
  const seriesMap = new Map<
    string,
    { script_id: number; base: string; members: { item: T; sign: string }[] }
  >();
  const standalone: T[] = [];
  for (const item of inCat) {
    const parts = splitAkshara(item.text);
    if (!parts) {
      standalone.push(item);
      continue;
    }
    const key = `series:${item.script_id}:${parts.base}`;
    let entry = seriesMap.get(key);
    if (!entry) {
      entry = { script_id: item.script_id, base: parts.base, members: [] };
      seriesMap.set(key, entry);
    }
    entry.members.push({ item, sign: parts.sign });
  }

  const groups = [...seriesMap.entries()]
    .map(([key, entry]) => {
      entry.members.sort(
        (a, b) => compareSigns(a.sign, b.sign) || compareKeys(keys.get(a.item)!, keys.get(b.item)!)
      );
      return {
        group: {
          key,
          base: entry.base,
          script_id: entry.script_id,
          items: entry.members.map((m) => m.item)
        },
        rank: minKey(entry.members.map((m) => keys.get(m.item)!))
      };
    })
    .sort((a, b) => compareKeys(a.rank, b.rank))
    .map((g) => g.group);

  return {
    kind: 'series',
    key: `cat:${cat.id ?? 'none'}`,
    category_id: cat.id,
    title: cat.name,
    groups,
    standalone
  };
}

/** Slice sections to at least `limit` items without cutting a base series group in half. */
function limitSections<T>(
  fullSections: readonly PickerSection<T>[],
  totalCount: number,
  limit: number
): PickerLayout<T> {
  const sections: PickerSection<T>[] = [];
  let shownCount = 0;
  for (const section of fullSections) {
    if (shownCount >= limit) break;
    if (section.kind === 'grid') {
      const items = section.items.slice(0, limit - shownCount);
      if (items.length > 0) {
        sections.push({ ...section, items });
        shownCount += items.length;
      }
      continue;
    }
    const groups: PickerSeriesGroup<T>[] = [];
    for (const group of section.groups) {
      if (shownCount >= limit) break;
      groups.push(group);
      shownCount += group.items.length;
    }
    const standalone = shownCount < limit ? section.standalone.slice(0, limit - shownCount) : [];
    shownCount += standalone.length;
    if (groups.length > 0 || standalone.length > 0) {
      sections.push({ ...section, groups, standalone });
    }
  }
  return {
    sections,
    shownCount,
    totalCount,
    truncated: shownCount < totalCount
  };
}

/**
 * Organize visible picker gestures into curriculum-ordered sections.
 *
 * Non-expansion categories (Svara, Vyañjana, Saṅkhyā, Uncategorized) stay as ordered grids;
 * Guṇitākṣara (expansions) is grouped by `(script_id, base)` in series order so each base can render a
 * select-all checkbox. When `limit` is set, whole base groups are kept together so a visible
 * base checkbox always controls every visible expansion of that base.
 */
export function buildPickerLayout<T extends PickerGesture>(
  gestures: readonly T[],
  categories: readonly PickerCategory[],
  limit?: number
): PickerLayout<T> {
  if (gestures.length === 0) {
    return { sections: [], shownCount: 0, totalCount: 0, truncated: false };
  }

  const categoryById = new Map(categories.map((c) => [c.id, c]));
  const keys = new Map<T, OrderKey>(
    gestures.map((g, index) => [
      g,
      [
        g.script_id,
        g.category_order ??
          categoryById.get(g.category_id ?? -1)?.order ??
          Number.POSITIVE_INFINITY,
        g.lesson_order ?? Number.POSITIVE_INFINITY,
        index
      ] as const
    ])
  );

  // Buckets in category order, followed by Uncategorized.
  const orderedCategories: { id: number | null; name: string }[] = [
    ...[...categories].sort((a, b) => a.order - b.order || a.id - b.id),
    { id: null, name: 'Uncategorized' }
  ];
  const knownIds = new Set(categories.map((c) => c.id));

  const fullSections: PickerSection<T>[] = [];
  for (const cat of orderedCategories) {
    const inCat = gestures
      .filter((g) =>
        cat.id === null
          ? g.category_id === null || !knownIds.has(g.category_id)
          : g.category_id === cat.id
      )
      .sort((a, b) => compareKeys(keys.get(a)!, keys.get(b)!));
    if (inCat.length === 0) continue;

    fullSections.push(
      isExpansionCategory(cat.name)
        ? buildSeriesSection(cat, inCat, keys)
        : {
            kind: 'grid',
            key: `cat:${cat.id ?? 'none'}`,
            category_id: cat.id,
            title: cat.name,
            items: inCat
          }
    );
  }

  const totalCount = gestures.length;
  if (limit === undefined || totalCount <= limit) {
    return { sections: fullSections, shownCount: totalCount, totalCount, truncated: false };
  }
  return limitSections(fullSections, totalCount, limit);
}
