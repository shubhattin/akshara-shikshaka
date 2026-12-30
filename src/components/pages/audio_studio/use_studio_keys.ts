import { useEffect, useEffectEvent } from 'react';
import { isTypingTarget, ownsArrowKeys } from '../agents/word_batches/word_review_keys';
import { resolveStudioKey, type StudioKeyAction, type StudioKeyInput } from './audio_studio_state';

const isInside = (target: EventTarget | null, selector: string) =>
  target instanceof Element && target.closest(selector) !== null;

/** The Latin letter of the key where the layout types another script (`ज` on J). */
const latinKey = ({ key, code }: KeyboardEvent) =>
  /^[^\u0020-\u007e]$/u.test(key) && code.startsWith('Key') ? code.slice(3) : key;

/** The studio's shortcuts, wherever on the page the focus is unless the keys belong to it. */
export function useStudioKeys(can: StudioKeyInput['can'], run: (action: StudioKeyAction) => void) {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const input: StudioKeyInput = {
      key: latinKey(event),
      repeat: event.repeat,
      taken: event.defaultPrevented || event.isComposing,
      hasModifier: event.ctrlKey || event.metaKey || event.altKey,
      isTyping: isTypingTarget(event.target),
      inPopup:
        isInside(event.target, '[role="dialog"], [role="listbox"], [role="menu"]') ||
        document.querySelector('[role="alertdialog"]') !== null,
      onControl: isInside(event.target, 'button, a, summary, [role="switch"], [role="checkbox"]'),
      ownsArrows: ownsArrowKeys(event.target),
      can
    };
    const action = resolveStudioKey(input);
    // Space scrolls the page: not while it is the record button, also when it is held or too early
    const isFreeSpace = event.key === ' ' && !input.isTyping && !input.onControl && !input.inPopup;
    if (action || isFreeSpace) event.preventDefault();
    if (action) run(action);
  });
  useEffect(() => {
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
