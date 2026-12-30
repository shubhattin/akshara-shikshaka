import { resolveReviewShortcut } from '../review/review_shortcuts';

/** Keyboard of the word review dialog: which keys act, and which belong to a field. */

export type WordReviewAction = 'next' | 'prev' | 'accept' | 'reject' | 'steer';

type FocusedElement = { tagName: string; isContentEditable: boolean };

/** Keys typed here are text. */
export const isTypingField = ({ tagName, isContentEditable }: FocusedElement) =>
  isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(tagName.toUpperCase());

export const isTypingTarget = (target: EventTarget | null) =>
  target instanceof HTMLElement && isTypingField(target);

/** Tabs and radio buttons move with the arrow keys themselves. */
export const ownsArrowKeys = (target: EventTarget | null) =>
  target instanceof HTMLElement && target.closest('[role="tablist"], [role="radiogroup"]') !== null;

export type WordReviewKey = {
  key: string;
  defaultPrevented: boolean;
  repeat: boolean;
  hasModifier: boolean;
  /** Not in a menu or popup opened from the dialog */
  insideDialog: boolean;
  isTyping: boolean;
  ownsArrows: boolean;
  hasNext: boolean;
  hasPrev: boolean;
  canAccept: boolean;
  canReject: boolean;
  canSteer: boolean;
};

export function resolveWordReviewKey(input: WordReviewKey): WordReviewAction | null {
  const action = resolveReviewShortcut({
    key: input.key,
    defaultPrevented: input.defaultPrevented,
    repeat: input.repeat,
    hasModifier: input.hasModifier,
    insideDialog: input.insideDialog,
    isEditable: input.isTyping,
    inTabList: input.ownsArrows,
    hasNext: input.hasNext,
    hasPrev: input.hasPrev,
    canAccept: input.canAccept,
    canReject: input.canReject,
    canFix: input.canSteer,
    canPlay: false,
    inFixTab: false,
    hasUnsavedFix: false
  });
  if (action === 'fix') return 'steer';
  return action === 'play' ? null : action;
}

/**
 * What Escape does: leave the field (`handled`: the field reverted itself already), take back an
 * armed confirmation, or close the dialog.
 */
export function escapeAction(input: {
  isTyping: boolean;
  handled: boolean;
  confirming: boolean;
}): 'ignore' | 'leave_field' | 'disarm' | 'close' {
  if (input.handled) return 'ignore';
  if (input.isTyping) return 'leave_field';
  return input.confirming ? 'disarm' : 'close';
}
