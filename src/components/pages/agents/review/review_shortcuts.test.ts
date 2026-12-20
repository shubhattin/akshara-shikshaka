import { describe, expect, it } from 'vitest';
import {
  advanceSessionAfterSettle,
  resolveReviewShortcut,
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
  ...over
});

describe('resolveReviewShortcut', () => {
  it('maps A, R, J, K and arrow keys when active inside the dialog', () => {
    expect(resolveReviewShortcut(base({ key: 'a' }))).toBe('accept');
    expect(resolveReviewShortcut(base({ key: 'A' }))).toBe('accept');
    expect(resolveReviewShortcut(base({ key: 'r' }))).toBe('reject');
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
