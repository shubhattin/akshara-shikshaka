import { describe, expect, it } from 'vitest';
import { nextLessonSession } from './use_lesson_session';

const session = { loaded: 3, held: 3, restarts: 0 };
const now = { revision: 3, dirty: false, restarts: 0 };

describe('nextLessonSession', () => {
  it('starts from the loaded revision', () => {
    expect(nextLessonSession(null, now)).toEqual(session);
  });

  it('stays while nothing newer is loaded', () => {
    expect(nextLessonSession(session, now)).toBe(session);
    expect(nextLessonSession(session, { ...now, dirty: true })).toBe(session);
  });

  it('starts again when words were applied beside a clean editor', () => {
    expect(nextLessonSession(session, { ...now, revision: 4 })).toEqual({
      loaded: 4,
      held: 4,
      restarts: 0
    });
  });

  it('never drops unsaved edits for a newer version, until asked to', () => {
    const newer = { revision: 4, dirty: true };
    expect(nextLessonSession(session, { ...newer, restarts: 0 })).toBe(session);
    expect(nextLessonSession(session, { ...newer, restarts: 1 })).toEqual({
      loaded: 4,
      held: 4,
      restarts: 1
    });
  });

  it('keeps the editor, and its undo history, after its own save', () => {
    const saved = { ...session, held: 4 };
    // the page still has the old data, then loads what was just saved
    expect(nextLessonSession(saved, now)).toBe(saved);
    expect(nextLessonSession(saved, { ...now, revision: 4 })).toBe(saved);
    expect(nextLessonSession(saved, { ...now, revision: 5 }).loaded).toBe(5);
  });
});
