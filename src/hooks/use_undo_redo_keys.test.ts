// @vitest-environment jsdom
import { fireEvent, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useUndoRedoKeys } from './use_undo_redo_keys';

describe('useUndoRedoKeys', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('calls undo on Ctrl/Cmd+Z and redo on Shift+Z or Ctrl+Y when enabled', () => {
    const undo = vi.fn();
    const redo = vi.fn();
    renderHook(() => useUndoRedoKeys(undo, redo, true));

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(undo).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true, shiftKey: true });
    expect(redo).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'y', ctrlKey: true });
    expect(redo).toHaveBeenCalledTimes(2);
  });

  it('does nothing when disabled', () => {
    const undo = vi.fn();
    const redo = vi.fn();
    const { rerender } = renderHook(({ enabled }) => useUndoRedoKeys(undo, redo, enabled), {
      initialProps: { enabled: false }
    });

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'z', metaKey: true, shiftKey: true });
    expect(undo).not.toHaveBeenCalled();
    expect(redo).not.toHaveBeenCalled();

    rerender({ enabled: true });
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    expect(undo).toHaveBeenCalledTimes(1);
  });

  it('ignores events from inputs and alertdialogs', () => {
    const undo = vi.fn();
    const redo = vi.fn();
    renderHook(() => useUndoRedoKeys(undo, redo, true));

    const input = document.createElement('input');
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    expect(undo).not.toHaveBeenCalled();

    const alertDialog = document.createElement('div');
    alertDialog.setAttribute('role', 'alertdialog');
    const button = document.createElement('button');
    alertDialog.appendChild(button);
    document.body.appendChild(alertDialog);
    fireEvent.keyDown(button, { key: 'z', ctrlKey: true });
    expect(undo).not.toHaveBeenCalled();
  });
});
