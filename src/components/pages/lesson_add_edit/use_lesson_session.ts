import { useCallback, useRef, useState } from 'react';

/** Which loaded version of the lesson the editor works on. */
export type LessonSession = {
  /** The revision it started from */
  loaded: number;
  /** The revision its words are based on: newer than `loaded` after a save */
  held: number;
  /** How many `restart`s it has taken into account */
  restarts: number;
};

/**
 * The session for the lesson as loaded now. A version newer than the editor's (words applied in the
 * agent panel, a save in another tab) starts a fresh editor, but waits while there are unsaved
 * edits. The editor's own saves start none: its undo history goes on past them.
 */
export function nextLessonSession(
  current: LessonSession | null,
  { revision, dirty, restarts }: { revision: number; dirty: boolean; restarts: number }
): LessonSession {
  const newer = current !== null && revision > current.held;
  if (current && current.restarts === restarts && (!newer || dirty)) return current;
  return { loaded: revision, held: revision, restarts };
}

/** The lesson editor's version, its unsaved changes, and when newer words are waiting for it. */
export function useLessonSession(revision: number) {
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const onDirtyChange = useCallback((value: boolean) => {
    dirtyRef.current = value;
    setDirty(value);
  }, []);
  const [stored, setStored] = useState<LessonSession | null>(null);
  const [restarts, setRestarts] = useState(0);
  const session = nextLessonSession(stored, { revision, dirty, restarts });
  if (session !== stored) setStored(session);

  return {
    /** Changes when the editor has to start again from the loaded lesson */
    key: `${session.loaded}-${session.restarts}`,
    held: session.held,
    /** Unsaved edits as of now, for callbacks */
    isDirty: () => dirtyRef.current,
    onDirtyChange,
    /** Unsaved edits keep the editor from a newer version that was loaded */
    outdated: dirty && revision > session.held,
    /** The editor saved its words, now at `saved` */
    markSaved: (saved: number) => setStored((prev) => (prev ? { ...prev, held: saved } : prev)),
    /** Take the loaded version, dropping unsaved edits */
    restart: () => setRestarts((count) => count + 1)
  };
}
