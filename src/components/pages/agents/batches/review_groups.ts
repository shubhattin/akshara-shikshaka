import { splitAkshara, type AksharaSplit } from '~/agents/gesture_creator/base_strokes';

/**
 * Grouping of a batch's proposals for review: by series (a consonant with its vowel signs, का कि
 * की … under क) or by sign (every ◌ा side by side), each per script. Pure, so it is tested on its
 * own; `BatchReviewGrid` only renders what this returns.
 *
 * Uses `splitAkshara` to strip trailing combining marks while keeping nukta with its consonant
 * (क़ा is क़ + ा) and preserving conjunct bases (क्षा is क्ष + ा).
 */

export type ReviewView = 'flat' | 'base' | 'sign';

export const REVIEW_VIEWS: readonly { value: ReviewView; label: string }[] = [
  { value: 'flat', label: 'Flat' },
  { value: 'base', label: 'By base' },
  { value: 'sign', label: 'By sign' }
];

/** What grouping needs of a proposal. */
export type GroupableItem = {
  id: number;
  text: string;
  script_id: number;
  /** Order of the key's chapter (null: uncategorized) */
  category_order?: number | null;
  /** Order of the key's lesson in its chapter (null: unordered) */
  lesson_order?: number | null;
};

export type AksharaParts = AksharaSplit;

export { splitAkshara };

export type ReviewGroup<T> = {
  /** Stable across renders, unique in a list of groups */
  key: string;
  /** `standalone`: akṣaras without a sign, or (by sign) bare bases */
  kind: 'base' | 'sign' | 'standalone';
  script_id: number;
  /** The base (क), the sign on a dotted circle (◌ि), or '' for standalone */
  label: string;
  items: T[];
};

/** Dotted circle, the base a sign is shown on when it stands alone. */
export const DOTTED_CIRCLE = '\u25CC';

/** A sign shown on its own, on a dotted circle: ◌ि. */
export function signLabel(sign: string): string {
  return `${DOTTED_CIRCLE}${sign}`;
}

/**
 * Offsets within an Indic Unicode block (Devanagari … Malayalam share the ISCII layout, so ा is
 * +0x3E in each), in the order a series is taught: ā i ī u ū ṛ ṝ ḷ ḹ, then the e/o signs, the
 * length marks, candrabindu, anusvāra, visarga, virama.
 */
const SIGN_OFFSET_ORDER = [
  0x3e, 0x3f, 0x40, 0x41, 0x42, 0x43, 0x44, 0x62, 0x63, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x4b,
  0x4c, 0x4e, 0x4f, 0x55, 0x56, 0x57, 0x01, 0x02, 0x03, 0x4d
];
const INDIC_FIRST = 0x0900;
/** End of the Malayalam block; Sinhala and later do not follow the ISCII layout */
const INDIC_LAST = 0x0d7f;

/** Rank of one mark in series order: Indic signs by their place in a series, others after. */
function markRank(mark: string): number {
  const cp = mark.codePointAt(0)!;
  if (cp >= INDIC_FIRST && cp <= INDIC_LAST) {
    const offset = cp & 0x7f;
    const at = SIGN_OFFSET_ORDER.indexOf(offset);
    return at >= 0 ? at : 100 + offset;
  }
  return 1000;
}

/**
 * Compare two signs in series order (ा before ि … before ः), mark by mark; '' (the bare base)
 * first. Signs of different scripts compare by their place in a series too.
 */
export function compareSigns(a: string, b: string): number {
  const ma = Array.from(a);
  const mb = Array.from(b);
  for (let i = 0; i < Math.min(ma.length, mb.length); i++) {
    const d = markRank(ma[i]!) - markRank(mb[i]!);
    if (d !== 0) return d;
  }
  if (ma.length !== mb.length) return ma.length - mb.length;
  return a < b ? -1 : a > b ? 1 : 0;
}

type OrderKey = readonly [number, number, number];

const compareKeys = (a: OrderKey, b: OrderKey) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** Lesson order where known (chapter, then lesson), then the order the items came in. */
function orderKeys<T extends GroupableItem>(items: readonly T[]): Map<T, OrderKey> {
  return new Map(
    items.map((item, index) => [
      item,
      [
        item.category_order ?? Number.POSITIVE_INFINITY,
        item.lesson_order ?? Number.POSITIVE_INFINITY,
        index
      ] as const
    ])
  );
}

/** Scripts in the order their first item comes. */
function scriptsInOrder<T extends GroupableItem>(items: readonly T[]): number[] {
  return [...new Set(items.map((item) => item.script_id))];
}

const minKey = (keys: OrderKey[]): OrderKey =>
  keys.reduce((best, key) => (compareKeys(key, best) < 0 ? key : best));

/**
 * Series: per script, each base with its signed akṣaras in series order (the bare base first
 * when it is in the batch too), the series in lesson order; then the script's standalone
 * akṣaras (no sign, and no series of theirs here).
 */
export function groupByBase<T extends GroupableItem>(items: readonly T[]): ReviewGroup<T>[] {
  const keys = orderKeys(items);
  const out: ReviewGroup<T>[] = [];
  for (const script_id of scriptsInOrder(items)) {
    const inScript = items.filter((item) => item.script_id === script_id);
    const series = new Map<string, { item: T; sign: string }[]>();
    for (const item of inScript) {
      const parts = splitAkshara(item.text);
      if (!parts) continue;
      const list = series.get(parts.base) ?? [];
      list.push({ item, sign: parts.sign });
      series.set(parts.base, list);
    }
    const standalone: T[] = [];
    for (const item of inScript) {
      if (splitAkshara(item.text)) continue;
      const own = series.get(item.text.normalize('NFC'));
      if (own) own.push({ item, sign: '' });
      else standalone.push(item);
    }
    const groups = [...series.entries()].map(([base, members]) => {
      members.sort(
        (a, b) => compareSigns(a.sign, b.sign) || compareKeys(keys.get(a.item)!, keys.get(b.item)!)
      );
      const signed = members.filter((m) => m.sign !== '');
      const rankPool = signed.length > 0 ? signed : members;
      return {
        group: {
          key: `base:${script_id}:${base}`,
          kind: 'base' as const,
          script_id,
          label: base,
          items: members.map((m) => m.item)
        },
        rank: minKey(rankPool.map((m) => keys.get(m.item)!))
      };
    });
    groups.sort((a, b) => compareKeys(a.rank, b.rank));
    out.push(...groups.map((g) => g.group));
    if (standalone.length > 0) {
      standalone.sort((a, b) => compareKeys(keys.get(a)!, keys.get(b)!));
      out.push({
        key: `standalone:${script_id}`,
        kind: 'standalone',
        script_id,
        label: '',
        items: standalone
      });
    }
  }
  return out;
}

/**
 * Signs: per script, each sign with every akṣara that carries it, in series order (as their
 * base's series comes); then the script's akṣaras without a sign.
 */
export function groupBySign<T extends GroupableItem>(items: readonly T[]): ReviewGroup<T>[] {
  const keys = orderKeys(items);
  // where a base's series comes, so ◌ा lists का खा … in the order the series view shows them
  const seriesRank = new Map<string, OrderKey>();
  for (const group of groupByBase(items)) {
    if (group.kind !== 'base') continue;
    seriesRank.set(group.key, minKey(group.items.map((item) => keys.get(item)!)));
  }
  const out: ReviewGroup<T>[] = [];
  for (const script_id of scriptsInOrder(items)) {
    const inScript = items.filter((item) => item.script_id === script_id);
    const signs = new Map<string, { item: T; rank: OrderKey }[]>();
    const standalone: T[] = [];
    for (const item of inScript) {
      const parts = splitAkshara(item.text);
      if (!parts) {
        standalone.push(item);
        continue;
      }
      const list = signs.get(parts.sign) ?? [];
      list.push({ item, rank: seriesRank.get(`base:${script_id}:${parts.base}`)! });
      signs.set(parts.sign, list);
    }
    const groups = [...signs.entries()]
      .sort(([a], [b]) => compareSigns(a, b))
      .map(([sign, members]): ReviewGroup<T> => {
        members.sort(
          (a, b) => compareKeys(a.rank, b.rank) || compareKeys(keys.get(a.item)!, keys.get(b.item)!)
        );
        return {
          key: `sign:${script_id}:${sign}`,
          kind: 'sign',
          script_id,
          label: signLabel(sign),
          items: members.map((m) => m.item)
        };
      });
    out.push(...groups);
    if (standalone.length > 0) {
      standalone.sort((a, b) => compareKeys(keys.get(a)!, keys.get(b)!));
      out.push({
        key: `standalone:${script_id}`,
        kind: 'standalone',
        script_id,
        label: '',
        items: standalone
      });
    }
  }
  return out;
}

/**
 * The groups of a view; `flat` is one group of everything, in curriculum / lesson order per script
 * (preserving input order when no lesson order is present).
 */
export function groupProposals<T extends GroupableItem>(
  items: readonly T[],
  view: ReviewView
): ReviewGroup<T>[] {
  if (view === 'base') return groupByBase(items);
  if (view === 'sign') return groupBySign(items);
  if (items.length === 0) return [];
  const keys = orderKeys(items);
  const ordered = scriptsInOrder(items).flatMap((script_id) =>
    items
      .filter((item) => item.script_id === script_id)
      .sort((a, b) => compareKeys(keys.get(a)!, keys.get(b)!))
  );
  return [
    {
      key: 'flat',
      kind: 'standalone',
      script_id: ordered[0]!.script_id,
      label: '',
      items: ordered
    }
  ];
}

/**
 * The view to open with: by base when some series has at least two signed akṣaras to compare
 * (a batch of expansions), flat otherwise.
 */
export function defaultReviewView(items: readonly GroupableItem[]): ReviewView {
  const seen = new Set<string>();
  for (const item of items) {
    const parts = splitAkshara(item.text);
    if (!parts) continue;
    const key = `${item.script_id}:${parts.base}`;
    if (seen.has(key)) return 'base';
    seen.add(key);
  }
  return 'flat';
}
