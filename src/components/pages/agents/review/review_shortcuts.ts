import type { ReviewSession } from './ReviewDialogContext';

export type ReviewShortcutAction = 'next' | 'prev' | 'accept' | 'reject' | null;

export type ReviewShortcutInput = {
  key: string;
  defaultPrevented: boolean;
  repeat: boolean;
  hasModifier: boolean;
  insideDialog: boolean;
  isEditable: boolean;
  inTabList: boolean;
  hasNext: boolean;
  hasPrev: boolean;
  canAccept: boolean;
  canReject: boolean;
};

/**
 * Resolve a keyboard event inside the Review Dialog to a review action, guarding against nested
 * portaled dialogs, editable inputs, tablist arrow navigation, modifier combos, and key repeats.
 */
export function resolveReviewShortcut(input: ReviewShortcutInput): ReviewShortcutAction {
  if (
    input.defaultPrevented ||
    input.repeat ||
    input.hasModifier ||
    !input.insideDialog ||
    input.isEditable
  ) {
    return null;
  }
  const key = input.key.toLowerCase();
  if (key === 'j' || (input.key === 'ArrowRight' && !input.inTabList)) {
    return input.hasNext ? 'next' : null;
  }
  if (key === 'k' || (input.key === 'ArrowLeft' && !input.inTabList)) {
    return input.hasPrev ? 'prev' : null;
  }
  if (key === 'a') {
    return input.canAccept ? 'accept' : null;
  }
  if (key === 'r') {
    return input.canReject ? 'reject' : null;
  }
  return null;
}

/**
 * Advance a review session after accepting or rejecting `settledGestureId`, ONLY if the user is
 * still viewing that exact gesture (so pressing `J` while a mutation is in flight never skips an
 * extra gesture).
 */
export function advanceSessionAfterSettle(
  session: ReviewSession | null,
  settledGestureId: number
): ReviewSession | null {
  if (!session) return null;
  if (session.gestureIds[session.index] !== settledGestureId) return session;
  if (session.index >= session.gestureIds.length - 1) return session;
  return { ...session, index: session.index + 1 };
}
