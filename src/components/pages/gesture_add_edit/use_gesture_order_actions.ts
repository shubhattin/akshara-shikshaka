import { useMemo } from 'react';
import { useStore } from 'jotai';
import type { Gesture } from '~/tools/stroke_data/types';
import {
  canvas_gestures_path_atom,
  gesture_data_atom,
  not_to_clear_gestures_index_atom,
  selected_gesture_index_atom
} from './gesture_add_edit_state';
import {
  deleteGestureAt,
  joinGestureWithNext,
  moveGesture,
  pinnedCanvasPaths,
  remapAfterDelete,
  remapAfterJoin,
  remapAfterMove,
  remapAfterSplit,
  remapPositions,
  reverseGestureAt,
  samePositions,
  splitGestureAt,
  type Remapped
} from './gesture_order';

/**
 * Move, reverse, split, join and delete strokes of the gesture being edited, in its unsaved state. Each one
 * writes `gesture_data_atom` once, so the editor history records it as one undoable step, and
 * carries the selected and pinned strokes along with it. The canvas is cleared to the pinned
 * strokes, drawn as they now are.
 *
 * Each action reads the store when it runs (no stale closures) and returns the new strokes, or
 * null when nothing changed.
 */
export function useGestureOrderActions() {
  const store = useStore();

  return useMemo(() => {
    const apply = (
      prev: Gesture[],
      next: Gesture[],
      remap: (position: number) => Remapped
    ): Gesture[] | null => {
      if (next === prev) return null;
      store.set(gesture_data_atom, next);

      const selected = store.get(selected_gesture_index_atom);
      if (selected !== null) {
        const remapped = remap(selected);
        // a split stroke: its first half stays selected
        const mapped = Array.isArray(remapped) ? remapped[0]! : remapped;
        if (mapped !== selected) store.set(selected_gesture_index_atom, mapped);
      }

      const pinnedBefore = store.get(not_to_clear_gestures_index_atom);
      const pinned = remapPositions(pinnedBefore, remap);
      if (!samePositions(pinned, pinnedBefore)) store.set(not_to_clear_gestures_index_atom, pinned);

      store.set(canvas_gestures_path_atom, pinnedCanvasPaths(next, pinned));
      return next;
    };

    return {
      /** The stroke at position `from` moved to `to`. */
      move(from: number, to: number) {
        const prev = store.get(gesture_data_atom);
        return apply(prev, moveGesture(prev, from, to), (p) => remapAfterMove(p, from, to));
      },
      /** The stroke at `position` drawn from its other end. */
      reverse(position: number) {
        const prev = store.get(gesture_data_atom);
        return apply(prev, reverseGestureAt(prev, position), (p) => p);
      },
      /** The stroke at `position` cut in two at its point `point`. */
      split(position: number, point: number) {
        const prev = store.get(gesture_data_atom);
        return apply(prev, splitGestureAt(prev, position, point), (p) =>
          remapAfterSplit(p, position)
        );
      },
      /** The stroke at `position` and the next one drawn as one. */
      join(position: number) {
        const prev = store.get(gesture_data_atom);
        return apply(prev, joinGestureWithNext(prev, position), (p) => remapAfterJoin(p, position));
      },
      /** The stroke at `position` removed. */
      remove(position: number) {
        const prev = store.get(gesture_data_atom);
        return apply(prev, deleteGestureAt(prev, position), (p) => remapAfterDelete(p, position));
      }
    };
  }, [store]);
}
