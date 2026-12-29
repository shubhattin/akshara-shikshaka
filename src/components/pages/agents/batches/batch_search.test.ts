import { describe, expect, it } from 'vitest';
import type { FontFamily } from '~/state/font_families';
import {
  batchFontsForScript,
  batchGroup,
  batchHasFont,
  batchHasScript,
  batchScripts,
  matchBatch,
  parseFontFilter,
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

describe('font filter', () => {
  const SANS: FontFamily = 'Noto_Sans_Devanagari';
  const ADOBE: FontFamily = 'Adobe_Devanagari';
  const TELUGU: FontFamily = 'Noto_Sans_Telugu';

  const mkItem = (id: number, script_id: number, font_family: FontFamily): SearchableBatchItem => ({
    text_gesture_id: id,
    status: 'applied',
    text: 'क',
    text_key: 'ka',
    script_id,
    font_family
  });
  const mkBatch = (
    font_family: FontFamily | null,
    items: SearchableBatchItem[]
  ): SearchableBatch => ({
    title: 'b',
    font_family,
    cancelled_at: null,
    queued: 0,
    running: 0,
    proposed: 0,
    failed: 0,
    no_proposal: 0,
    items
  });

  const devSans = mkBatch(SANS, [mkItem(1, 1, SANS)]);
  const devAdobe = mkBatch(ADOBE, [mkItem(2, 1, ADOBE)]);
  const legacyMixed = mkBatch(null, [mkItem(3, 1, SANS), mkItem(4, 2, TELUGU)]);
  const teluguOnly = mkBatch(TELUGU, [mkItem(5, 2, TELUGU)]);

  it('parses stored font filters safely', () => {
    expect(parseFontFilter('all')).toBe('all');
    expect(parseFontFilter(null)).toBe('all');
    expect(parseFontFilter('Arial')).toBe('all');
    expect(parseFontFilter(ADOBE)).toBe(ADOBE);
  });

  it('matches single-font and legacy mixed-font batches accurately', () => {
    expect(batchHasFont(devSans, 'all', 1)).toBe(true);
    expect(batchHasFont(devSans, SANS, 1)).toBe(true);
    expect(batchHasFont(devSans, ADOBE, 1)).toBe(false);
    expect(batchHasFont(legacyMixed, SANS, 1)).toBe(true);
    expect(batchHasFont(legacyMixed, TELUGU, 1)).toBe(false);
    expect(batchHasFont(legacyMixed, TELUGU, 2)).toBe(true);
  });

  it('lists only the script’s fonts in configured order with accurate counts', () => {
    expect(batchFontsForScript([devSans, devAdobe, legacyMixed, teluguOnly], 1)).toEqual([
      { font: 'Noto_Sans_Devanagari', count: 2 },
      { font: 'Adobe_Devanagari', count: 1 },
      { font: 'Noto_Serif_Devanagari', count: 0 },
      { font: 'Nirmala_UI', count: 0 }
    ]);
  });
});
