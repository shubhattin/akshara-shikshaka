import { useState } from 'react';

/**
 * Undo and redo for the draft editor: every edit is one step, except a run of edits to the same
 * thing (a ring dragged, a note typed) that follow each other quickly, which stays one step.
 */

/** Steps kept to undo */
export const HISTORY_LIMIT = 100;
/** Edits with the same merge key this close together (ms) are one step */
export const MERGE_WINDOW_MS = 1000;

export type History<T> = {
  past: T[];
  present: T;
  future: T[];
  /** What the last edit changed, while it can still take more of the same */
  merge: { key: string; at: number } | null;
};

export const startHistory = <T>(present: T): History<T> => ({
  past: [],
  present,
  future: [],
  merge: null
});

/** `next` as the new present; the same history when nothing changed. */
export function pushHistory<T>(
  history: History<T>,
  next: T,
  mergeKey: string | undefined,
  now: number
): History<T> {
  if (Object.is(next, history.present)) return history;
  const merges =
    mergeKey !== undefined &&
    history.merge?.key === mergeKey &&
    now - history.merge.at <= MERGE_WINDOW_MS;
  return {
    past: merges ? history.past : [...history.past, history.present].slice(-HISTORY_LIMIT),
    present: next,
    future: [],
    merge: mergeKey === undefined ? null : { key: mergeKey, at: now }
  };
}

export function undoHistory<T>(history: History<T>): History<T> {
  if (history.past.length === 0) return history;
  return {
    past: history.past.slice(0, -1),
    present: history.past.at(-1)!,
    future: [history.present, ...history.future],
    merge: null
  };
}

export function redoHistory<T>(history: History<T>): History<T> {
  if (history.future.length === 0) return history;
  return {
    past: [...history.past, history.present],
    present: history.future[0]!,
    future: history.future.slice(1),
    merge: null
  };
}

/** A value with undo and redo (see `pushHistory` for what counts as one step). */
export function useHistory<T>(initial: () => T) {
  const [history, setHistory] = useState(() => startHistory(initial()));
  return {
    present: history.present,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    /** Change the value; edits with the same `mergeKey` in quick succession are one step */
    update: (change: (prev: T) => T, mergeKey?: string) => {
      const now = Date.now();
      setHistory((prev) => pushHistory(prev, change(prev.present), mergeKey, now));
    },
    undo: () => setHistory(undoHistory),
    redo: () => setHistory(redoHistory)
  };
}
