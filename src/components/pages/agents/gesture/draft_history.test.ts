import { describe, expect, it } from 'vitest';
import {
  HISTORY_LIMIT,
  MERGE_WINDOW_MS,
  pushHistory,
  redoHistory,
  startHistory,
  undoHistory
} from './draft_history';

describe('draft history', () => {
  it('undoes and redoes step by step; a new edit drops what was undone', () => {
    let h = startHistory(0);
    h = pushHistory(h, 1, undefined, 0);
    h = pushHistory(h, 2, undefined, 0);
    h = undoHistory(h);
    expect(h.present).toBe(1);
    h = redoHistory(h);
    expect(h.present).toBe(2);
    h = undoHistory(undoHistory(h));
    expect(h.present).toBe(0);
    expect(undoHistory(h)).toBe(h);
    h = pushHistory(h, 5, undefined, 0);
    expect(h.future).toEqual([]);
    expect(redoHistory(h)).toBe(h);
  });

  it('records nothing when nothing changed', () => {
    const h = startHistory('a');
    expect(pushHistory(h, 'a', undefined, 0)).toBe(h);
  });

  it('keeps quick edits to the same thing as one step', () => {
    let h = startHistory('');
    h = pushHistory(h, 'h', 'note', 0);
    h = pushHistory(h, 'hi', 'note', 300);
    h = pushHistory(h, 'hi!', 'note', 300 + MERGE_WINDOW_MS + 1);
    h = pushHistory(h, 'hi!?', 'other', 300 + MERGE_WINDOW_MS + 2);
    expect(h.past).toEqual(['', 'hi', 'hi!']);
    // an undo ends the run: the next edit is a step of its own
    h = undoHistory(h);
    h = pushHistory(h, 'hi!!', 'note', 300 + MERGE_WINDOW_MS + 3);
    expect(h.past).toEqual(['', 'hi', 'hi!']);
  });

  it('keeps at most the last steps', () => {
    let h = startHistory(0);
    for (let i = 1; i <= HISTORY_LIMIT + 5; i++) h = pushHistory(h, i, undefined, 0);
    expect(h.past).toHaveLength(HISTORY_LIMIT);
    expect(h.past[0]).toBe(5);
  });
});
