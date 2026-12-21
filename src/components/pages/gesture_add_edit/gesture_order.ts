import { reindexGestures, reverseGesturePoints } from '~/tools/stroke_data/stroke_order';
import type { AnimationGesture, Gesture } from '~/tools/stroke_data/types';

export { reindexGestures, reverseGesturePoints };

/**
 * Reordering, reversing and deleting the strokes of a gesture, shared by the editor's stroke
 * list and its "Edit order" dialog so both behave the same. A gesture's `index` is its position
 * in the list: every edit here keeps them sequential (0, 1, 2, …). The `remap*` helpers say
 * where a position (the selected stroke, a pinned stroke) ends up after the edit.
 */

const inRange = (gestures: readonly Gesture[], position: number) =>
  Number.isInteger(position) && position >= 0 && position < gestures.length;

/** The stroke at `from` moved to `to` (as dnd-kit's `arrayMove`); the same array if nothing moves. */
export function moveGesture(gestures: Gesture[], from: number, to: number): Gesture[] {
  if (from === to || !inRange(gestures, from) || !inRange(gestures, to)) return gestures;
  const next = [...gestures];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return reindexGestures(next);
}

/** Where position `position` is after the stroke at `from` moved to `to`. */
export function remapAfterMove(position: number, from: number, to: number): number {
  if (position === from) return to;
  if (from < to && position > from && position <= to) return position - 1;
  if (from > to && position >= to && position < from) return position + 1;
  return position;
}

/** A stroke can be reversed once it has two points. */
export const canReverseGesture = (gesture: Pick<Gesture, 'points'>) => gesture.points.length >= 2;

/** The stroke at `position` reversed; the same array if it can't be. */
export function reverseGestureAt(gestures: Gesture[], position: number): Gesture[] {
  const gesture = gestures[position];
  if (!gesture || !canReverseGesture(gesture)) return gestures;
  return gestures.map((g, i) => (i === position ? reverseGesturePoints(g) : g));
}

/** The stroke at `position` removed, the rest re-indexed; the same array if there is none. */
export function deleteGestureAt(gestures: Gesture[], position: number): Gesture[] {
  if (!inRange(gestures, position)) return gestures;
  return reindexGestures(gestures.filter((_, i) => i !== position));
}

/** Where position `position` is after the stroke at `deleted` is removed (null: it was that one). */
export function remapAfterDelete(position: number, deleted: number): number | null {
  if (position === deleted) return null;
  return position > deleted ? position - 1 : position;
}

/** A set of positions (the pinned strokes) carried through an edit; dropped ones leave it. */
export function remapPositions(
  positions: ReadonlySet<number>,
  remap: (position: number) => number | null
): Set<number> {
  const next = new Set<number>();
  for (const position of positions) {
    const mapped = remap(position);
    if (mapped !== null) next.add(mapped);
  }
  return next;
}

export const samePositions = (a: ReadonlySet<number>, b: ReadonlySet<number>) =>
  a.size === b.size && [...a].every((position) => b.has(position));

/** What the editor canvas keeps drawn when it is cleared: the pinned strokes. */
export const pinnedCanvasPaths = (
  gestures: readonly Gesture[],
  pinned: ReadonlySet<number>
): AnimationGesture[] =>
  gestures
    .filter((g) => pinned.has(g.index))
    .map((g) => ({
      index: g.index,
      color: g.color,
      width: g.width,
      points: g.points,
      simulate_pressure: g.simulate_pressure
    }));
