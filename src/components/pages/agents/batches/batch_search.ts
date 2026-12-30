import type { BatchItemStatus } from '~/agents/batch';
import type { FontFamily } from '~/state/font_families';
import { fontsForScript, parseFontFamily } from '~/state/font_scripts';

/**
 * Searching and grouping the batch list: a batch is "open" while it still asks for attention
 * (runs going, proposals to review, failures to re-run) and "completed" otherwise. A search
 * matches the title, or the akṣaras inside a batch: typed natively (any script) or in plain
 * Roman letters, which are read as Lipi Lekhika keys and compared by `text_key`.
 */

export type SearchableBatchItem = {
  text_gesture_id: number;
  status: BatchItemStatus;
  text: string;
  /** The akṣara in the Normal script (shared across scripts) */
  text_key: string;
  script_id: number;
  font_family?: FontFamily;
};

export type SearchableBatch = {
  title: string;
  font_family?: FontFamily | null;
  cancelled_at: Date | string | null;
  queued: number;
  running: number;
  proposed: number;
  failed: number;
  no_proposal: number;
  items: readonly SearchableBatchItem[];
};

export type BatchGroup = 'open' | 'completed';

export function batchGroup(
  batch: Pick<
    SearchableBatch,
    'cancelled_at' | 'queued' | 'running' | 'proposed' | 'failed' | 'no_proposal'
  >
): BatchGroup {
  if (batch.queued + batch.running + batch.proposed > 0) return 'open';
  // failures of a cancelled batch are not waiting on anyone
  if (!batch.cancelled_at && batch.failed + batch.no_proposal > 0) return 'open';
  return 'completed';
}

/** One word of the search, with the `text_key`s it stands for. */
export type SearchToken = {
  raw: string;
  /** Normal-script keys the word may mean (empty when it is not an akṣara) */
  keys: readonly string[];
};

const isAscii = (value: string) => /^[\u0020-\u007e]*$/.test(value);

/** The words of a search box: split on spaces and commas. */
export const searchWords = (query: string) =>
  query
    .split(/[\s,]+/)
    .map((word) => word.trim())
    .filter(Boolean);

/** The word stands for this akṣara (a gesture's or a lesson's). */
export function itemMatches(
  item: Pick<SearchableBatchItem, 'text' | 'text_key'>,
  token: SearchToken
) {
  if (token.keys.includes(item.text_key) || item.text_key === token.raw) return true;
  // a native word: the akṣara itself, or the akṣaras built on it (क → कू, कि …)
  return !isAscii(token.raw) && item.text.includes(token.raw);
}

export type BatchMatch = {
  matches: boolean;
  /** Gestures of the batch some word matched (highlighted on the card) */
  matchedGestureIds: ReadonlySet<number>;
};

const EVERYTHING: BatchMatch = { matches: true, matchedGestureIds: new Set() };

/** Every word must match the title or an akṣara of the batch. */
export function matchBatch(batch: SearchableBatch, tokens: readonly SearchToken[]): BatchMatch {
  if (tokens.length === 0) return EVERYTHING;
  const title = batch.title.toLowerCase();
  const matched = new Set<number>();
  let all = true;
  for (const token of tokens) {
    let hit = title.includes(token.raw.toLowerCase());
    for (const item of batch.items) {
      if (itemMatches(item, token)) {
        matched.add(item.text_gesture_id);
        hit = true;
      }
    }
    if (!hit) all = false;
  }
  return { matches: all, matchedGestureIds: matched };
}

/** The script filter of the batch list: every batch, or those with akṣaras of one script. */
export type ScriptFilter = number | 'all';

export const parseScriptFilter = (value: string | null): ScriptFilter => {
  const id = Number(value);
  return value !== null && value !== 'all' && Number.isInteger(id) && id > 0 ? id : 'all';
};

/** The batch has akṣaras of the script (a batch can mix scripts). */
export const batchHasScript = (batch: SearchableBatch, script: ScriptFilter) =>
  script === 'all' || batch.items.some((item) => item.script_id === script);

/** The scripts of the batches, by id, each with how many batches have akṣaras of it. */
export function batchScripts(batches: readonly SearchableBatch[]): { id: number; count: number }[] {
  const counts = new Map<number, number>();
  for (const batch of batches) {
    for (const id of new Set(batch.items.map((item) => item.script_id))) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return [...counts].sort((a, b) => a[0] - b[0]).map(([id, count]) => ({ id, count }));
}

/** The font filter of the batch list (only active when narrowed to one script). */
export type FontFilter = FontFamily | 'all';

export const parseFontFilter = (value: string | null): FontFilter => {
  if (!value || value === 'all') return 'all';
  return parseFontFamily(value) ?? 'all';
};

/**
 * Does this batch draw in `font` (for single-font batches, its `font_family`; for legacy
 * mixed-font batches, any item of `script` drawn in `font`)?
 */
export function batchHasFont(
  batch: SearchableBatch,
  font: FontFilter,
  script: ScriptFilter = 'all'
): boolean {
  if (font === 'all') return true;
  if (batch.font_family !== undefined && batch.font_family !== null) {
    return batch.font_family === font;
  }
  return batch.items.some(
    (item) => (script === 'all' || item.script_id === script) && item.font_family === font
  );
}

/**
 * Fonts available for `script` (in the script's configured order, plus any legacy font still
 * present on its batches), each with how many batches of that script draw in it.
 */
export function batchFontsForScript(
  batches: readonly SearchableBatch[],
  script: number
): { font: FontFamily; count: number }[] {
  const inScript = batches.filter((batch) => batchHasScript(batch, script));
  const scriptFonts = fontsForScript(script);
  const extras = new Set<FontFamily>();
  for (const batch of inScript) {
    if (batch.font_family && !scriptFonts.includes(batch.font_family)) {
      extras.add(batch.font_family);
    } else if (batch.font_family === null) {
      for (const item of batch.items) {
        if (
          item.script_id === script &&
          item.font_family &&
          !scriptFonts.includes(item.font_family)
        ) {
          extras.add(item.font_family);
        }
      }
    }
  }
  const ordered: FontFamily[] = [...scriptFonts, ...extras];
  return ordered.map((font) => ({
    font,
    count: inScript.filter((batch) => batchHasFont(batch, font, script)).length
  }));
}
