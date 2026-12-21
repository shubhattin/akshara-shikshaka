import type { BatchItemStatus } from '~/agents/batch';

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
};

export type SearchableBatch = {
  title: string;
  cancelled_at: Date | string | null;
  queued: number;
  running: number;
  proposed: number;
  failed: number;
  no_proposal: number;
  items: readonly SearchableBatchItem[];
};

export type BatchGroup = 'open' | 'completed';

export function batchGroup(batch: SearchableBatch): BatchGroup {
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

function itemMatches(item: SearchableBatchItem, token: SearchToken) {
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
