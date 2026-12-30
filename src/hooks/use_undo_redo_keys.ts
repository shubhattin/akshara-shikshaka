import { useEffect } from 'react';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

function isMacPlatform(): boolean {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- runtime env check; navigator may be undefined during SSR or test
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

/** The key of a shortcut's hint: `⌘` or `Ctrl`. */
export const modKeyLabel = () => (isMacPlatform() ? '⌘' : 'Ctrl');

/** ⌘/Ctrl+Z, ⌘/Ctrl+Shift+Z and Ctrl+Y anywhere on the page but in a text field or alert dialog. */
export function useUndoRedoKeys(undo: () => void, redo: () => void, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      if (e.target instanceof HTMLElement && e.target.closest('[role="alertdialog"]')) return;
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;

      const key = e.key.toLowerCase();
      if (key === 'z' && e.shiftKey) {
        e.preventDefault();
        redo();
        return;
      }
      if (key === 'z') {
        e.preventDefault();
        undo();
        return;
      }
      if (key === 'y' && !e.metaKey) {
        e.preventDefault();
        redo();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [undo, redo, enabled]);
}
