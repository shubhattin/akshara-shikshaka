import { describe, expect, it } from 'vitest';
import {
  batchGroup,
  batchHasScript,
  batchScripts,
  matchBatch,
  parseScriptFilter,
  searchWords,
  type SearchableBatch,
  type SearchableBatchItem
} from './batch_search';

const item = (
  id: number,
  text: string,
  text_key: string,
  status: SearchableBatchItem['status'] = 'applied'
): SearchableBatchItem => ({ text_gesture_id: id, text, text_key, status, script_id: 1 });

const batch = (over: Partial<SearchableBatch> = {}): SearchableBatch => ({
  title: 'Devanagari क वर्ग',
  cancelled_at: null,
  queued: 0,
  running: 0,
  proposed: 0,
  failed: 0,
  no_proposal: 0,
  items: [item(1, 'क', 'ka'), item(2, 'कू', 'kU'), item(3, 'घ', 'gha'), item(4, 'घा', 'ghA')],
  ...over
});

describe('batchGroup', () => {
  it('keeps batches with runs, reviews or failures open', () => {
    expect(batchGroup(batch({ running: 1 }))).toBe('open');
    expect(batchGroup(batch({ proposed: 2 }))).toBe('open');
    expect(batchGroup(batch({ failed: 1 }))).toBe('open');
    expect(batchGroup(batch())).toBe('completed');
  });

  it('treats failures of a cancelled batch as completed, but not its proposals', () => {
    expect(batchGroup(batch({ failed: 3, cancelled_at: new Date() }))).toBe('completed');
    expect(batchGroup(batch({ proposed: 1, cancelled_at: new Date() }))).toBe('open');
  });
});

describe('searchWords', () => {
  it('splits on spaces and commas', () => {
    expect(searchWords('  gha, kU  क ')).toEqual(['gha', 'kU', 'क']);
    expect(searchWords('   ')).toEqual([]);
  });
});

describe('matchBatch', () => {
  it('matches everything without words', () => {
    expect(matchBatch(batch(), []).matches).toBe(true);
  });

  it('matches the title case-insensitively', () => {
    const match = matchBatch(batch({ title: 'Svara batch' }), [{ raw: 'SVARA', keys: [] }]);
    expect(match.matches).toBe(true);
    expect(match.matchedGestureIds.size).toBe(0);
  });

  it('matches akṣaras by their Normal key, exactly', () => {
    const match = matchBatch(batch(), [{ raw: 'ghaa', keys: ['ghA', 'ghaa'] }]);
    expect(match.matches).toBe(true);
    expect([...match.matchedGestureIds]).toEqual([4]);
    // "gh" is no akṣara of the batch: no prefix matching on keys
    expect(matchBatch(batch({ title: 'x' }), [{ raw: 'gh', keys: ['gh'] }]).matches).toBe(false);
  });

  it('matches native text and the akṣaras built on it', () => {
    const match = matchBatch(batch(), [{ raw: 'क', keys: ['ka'] }]);
    expect([...match.matchedGestureIds].sort()).toEqual([1, 2]);
  });

  it('needs every word to match', () => {
    expect(
      matchBatch(batch(), [
        { raw: 'gha', keys: ['gha'] },
        { raw: 'zz', keys: [] }
      ]).matches
    ).toBe(false);
  });
});

describe('script filter', () => {
  const item = (id: number, script_id: number) => ({
    text_gesture_id: id,
    status: 'proposed' as const,
    text: 'क',
    text_key: 'ka',
    script_id
  });
  const batch = (items: ReturnType<typeof item>[]) => ({
    title: 'b',
    cancelled_at: null,
    queued: 0,
    running: 0,
    proposed: 1,
    failed: 0,
    no_proposal: 0,
    items
  });
  const devanagari = batch([item(1, 1), item(2, 1)]);
  const mixed = batch([item(3, 1), item(4, 5)]);

  it('keeps the batches with akṣaras of the script', () => {
    expect(batchHasScript(mixed, 5)).toBe(true);
    expect(batchHasScript(devanagari, 5)).toBe(false);
    expect(batchHasScript(devanagari, 'all')).toBe(true);
  });

  it('counts batches per script, each batch once', () => {
    expect(batchScripts([devanagari, mixed])).toEqual([
      { id: 1, count: 2 },
      { id: 5, count: 1 }
    ]);
  });

  it('reads a stored filter, anything else as every script', () => {
    expect(parseScriptFilter('5')).toBe(5);
    expect(parseScriptFilter('all')).toBe('all');
    expect(parseScriptFilter(null)).toBe('all');
    expect(parseScriptFilter('x')).toBe('all');
    expect(parseScriptFilter('0')).toBe('all');
  });
});
