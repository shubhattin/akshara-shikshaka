import type { FontFamily } from '~/state/font_families';
import type { ReviewSession } from './ReviewDialogContext';

export type ReviewShortcutAction = 'next' | 'prev' | 'accept' | 'reject' | 'fix' | 'play';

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
  /** The Fix tab can open (it is not open yet, and there are strokes to fix) */
  canFix: boolean;
  canPlay: boolean;
  /** The Fix tab is open: arrow keys belong to its editor (dragging rows by keyboard) */
  inFixTab: boolean;
  /** Fixes not saved or sent yet: a stray step must not drop them */
  hasUnsavedFix: boolean;
};

const LETTER_ACTIONS = new Map<string, ReviewShortcutAction>([
  ['j', 'next'],
  ['k', 'prev'],
  ['a', 'accept'],
  ['r', 'reject'],
  ['f', 'fix'],
  ['p', 'play']
]);

function actionOfKey(input: ReviewShortcutInput): ReviewShortcutAction | null {
  if (!input.inTabList && !input.inFixTab) {
    if (input.key === 'ArrowRight') return 'next';
    if (input.key === 'ArrowLeft') return 'prev';
  }
  return LETTER_ACTIONS.get(input.key.toLowerCase()) ?? null;
}

function isAvailable(action: ReviewShortcutAction, input: ReviewShortcutInput): boolean {
  switch (action) {
    case 'next':
      return input.hasNext && !input.hasUnsavedFix;
    case 'prev':
      return input.hasPrev && !input.hasUnsavedFix;
    case 'accept':
      return input.canAccept;
    case 'reject':
      return input.canReject;
    case 'fix':
      return input.canFix;
    case 'play':
      return input.canPlay;
  }
}

/**
 * Resolve a keyboard event inside the Review Dialog to a review action, guarding against nested
 * portaled dialogs, editable inputs, tablist arrow navigation, modifier combos, and key repeats.
 */
export function resolveReviewShortcut(input: ReviewShortcutInput): ReviewShortcutAction | null {
  if (
    input.defaultPrevented ||
    input.repeat ||
    input.hasModifier ||
    !input.insideDialog ||
    input.isEditable
  ) {
    return null;
  }
  const action = actionOfKey(input);
  return action && isAvailable(action, input) ? action : null;
}

/** What `agents.gesture_review` is asked for one gesture of a session (also its query key). */
export const reviewInput = (session: ReviewSession, gestureId: number) => ({
  gesture_id: gestureId,
  batch_id: session.batchId,
  font_family: session.fonts?.[gestureId]
});

/** The session with one gesture shown in another font; the others keep theirs. */
export const withReviewFont = (
  session: ReviewSession,
  gestureId: number,
  font: FontFamily
): ReviewSession => ({ ...session, fonts: { ...session.fonts, [gestureId]: font } });

/** The gestures to preload around the current one: the next two, then the previous. */
export function neighbourGestureIds({ gestureIds, index }: ReviewSession): number[] {
  const around = [gestureIds[index + 1], gestureIds[index + 2], gestureIds[index - 1]];
  return [...new Set(around)].filter(
    (id): id is number => id !== undefined && id !== gestureIds[index]
  );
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
