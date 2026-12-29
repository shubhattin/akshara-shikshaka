import { describe, expect, it } from 'vitest';
import {
  advanceSessionAfterSettle,
  neighbourGestureIds,
  resolveReviewShortcut,
  reviewInput,
  withReviewFont,
  type ReviewShortcutInput
} from './review_shortcuts';

const base = (over: Partial<ReviewShortcutInput> = {}): ReviewShortcutInput => ({
  key: 'a',
  defaultPrevented: false,
  repeat: false,
  hasModifier: false,
  insideDialog: true,
  isEditable: false,
  inTabList: false,
  hasNext: true,
  hasPrev: true,
  canAccept: true,
  canReject: true,
  canFix: true,
  canPlay: true,
  inFixTab: false,
  hasUnsavedFix: false,
  ...over
});

describe('resolveReviewShortcut', () => {
  it('maps A, R, F, P, J, K and arrow keys when active inside the dialog', () => {
    expect(resolveReviewShortcut(base({ key: 'a' }))).toBe('accept');
    expect(resolveReviewShortcut(base({ key: 'A' }))).toBe('accept');
    expect(resolveReviewShortcut(base({ key: 'r' }))).toBe('reject');
    expect(resolveReviewShortcut(base({ key: 'f' }))).toBe('fix');
    expect(resolveReviewShortcut(base({ key: 'p' }))).toBe('play');
    expect(resolveReviewShortcut(base({ key: 'j' }))).toBe('next');
    expect(resolveReviewShortcut(base({ key: 'ArrowRight' }))).toBe('next');
    expect(resolveReviewShortcut(base({ key: 'k' }))).toBe('prev');
    expect(resolveReviewShortcut(base({ key: 'ArrowLeft' }))).toBe('prev');
  });

  it('blocks shortcuts from nested portaled dialogs, editable fields, modifiers, and repeats', () => {
    expect(resolveReviewShortcut(base({ insideDialog: false }))).toBeNull();
    expect(resolveReviewShortcut(base({ isEditable: true }))).toBeNull();
    expect(resolveReviewShortcut(base({ hasModifier: true }))).toBeNull();
    expect(resolveReviewShortcut(base({ repeat: true }))).toBeNull();
    expect(resolveReviewShortcut(base({ defaultPrevented: true }))).toBeNull();
  });

  it('yields ArrowLeft/ArrowRight to tablist navigation while keeping J/K active', () => {
    expect(resolveReviewShortcut(base({ key: 'ArrowRight', inTabList: true }))).toBeNull();
    expect(resolveReviewShortcut(base({ key: 'ArrowLeft', inTabList: true }))).toBeNull();
    expect(resolveReviewShortcut(base({ key: 'j', inTabList: true }))).toBe('next');
    expect(resolveReviewShortcut(base({ key: 'k', inTabList: true }))).toBe('prev');
  });

  it('respects disabled action flags (e.g. while steering or at boundaries)', () => {
    expect(resolveReviewShortcut(base({ key: 'a', canAccept: false }))).toBeNull();
    expect(resolveReviewShortcut(base({ key: 'r', canReject: false }))).toBeNull();
    expect(resolveReviewShortcut(base({ key: 'j', hasNext: false }))).toBeNull();
    expect(resolveReviewShortcut(base({ key: 'k', hasPrev: false }))).toBeNull();
  });
});

describe('resolveReviewShortcut in the Fix tab', () => {
  const inFix = (over: Partial<ReviewShortcutInput>) =>
    resolveReviewShortcut(base({ inFixTab: true, canFix: false, ...over }));

  it('leaves the arrow keys to the editor and keeps the letters', () => {
    expect(inFix({ key: 'ArrowRight' })).toBeNull();
    expect(inFix({ key: 'ArrowLeft' })).toBeNull();
    expect(inFix({ key: 'j' })).toBe('next');
    expect(inFix({ key: 'p' })).toBe('play');
    expect(inFix({ key: 'f' })).toBeNull();
  });

  it('never steps away from unsaved fixes', () => {
    expect(inFix({ key: 'j', hasUnsavedFix: true })).toBeNull();
    expect(inFix({ key: 'k', hasUnsavedFix: true })).toBeNull();
    expect(inFix({ key: 'p', hasUnsavedFix: true })).toBe('play');
  });
});

describe('neighbourGestureIds', () => {
  it('gives the next two and the previous, within the list and without repeats', () => {
    const gestureIds = [10, 20, 30, 40];
    expect(neighbourGestureIds({ gestureIds, index: 1 })).toEqual([30, 40, 10]);
    expect(neighbourGestureIds({ gestureIds, index: 0 })).toEqual([20, 30]);
    expect(neighbourGestureIds({ gestureIds, index: 3 })).toEqual([30]);
    expect(neighbourGestureIds({ gestureIds: [10], index: 0 })).toEqual([]);
    expect(neighbourGestureIds({ gestureIds: [10, 20, 10], index: 1 })).toEqual([10]);
  });
});

describe('advanceSessionAfterSettle', () => {
  const session = { gestureIds: [10, 20, 30], index: 0, batchId: 4 };

  it('advances to the next gesture when still viewing the settled gesture', () => {
    expect(advanceSessionAfterSettle(session, 10)).toEqual({
      gestureIds: [10, 20, 30],
      index: 1,
      batchId: 4
    });
  });

  it('does not skip an extra gesture if the user already stepped away while accept was in flight', () => {
    const alreadyMoved = { ...session, index: 1 };
    expect(advanceSessionAfterSettle(alreadyMoved, 10)).toBe(alreadyMoved);
  });

  it('stays on the last gesture when settling the final item', () => {
    const last = { ...session, index: 2 };
    expect(advanceSessionAfterSettle(last, 30)).toBe(last);
  });

  it('returns null when the dialog was closed before the mutation resolved', () => {
    expect(advanceSessionAfterSettle(null, 10)).toBeNull();
  });
});

describe('review fonts', () => {
  it('asks for each gesture in its own font, and in none when it has none', () => {
    const session = {
      gestureIds: [1, 2],
      index: 0,
      batchId: 7,
      fonts: { 1: 'Noto_Sans_Telugu' as const }
    };
    expect(reviewInput(session, 1)).toEqual({
      gesture_id: 1,
      batch_id: 7,
      font_family: 'Noto_Sans_Telugu'
    });
    expect(reviewInput(session, 2).font_family).toBeUndefined();
  });

  it('switches the font of one gesture only', () => {
    const session = { gestureIds: [1, 2], index: 1, fonts: { 1: 'Nirmala_UI' as const } };
    expect(withReviewFont(session, 2, 'Adobe_Telugu')).toEqual({
      gestureIds: [1, 2],
      index: 1,
      fonts: { 1: 'Nirmala_UI', 2: 'Adobe_Telugu' }
    });
  });
});
