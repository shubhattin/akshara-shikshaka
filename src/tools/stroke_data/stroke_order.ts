import type { Gesture } from './types';

/**
 * A gesture's strokes put in another order, some drawn from their other end, some left out: the
 * reorder the editor and the review dialog do without an agent. `index` is a stroke's position
 * in the list, so every result is re-indexed (0, 1, 2, …).
 */

/** Each gesture's `index` set to its position; untouched gestures keep their identity. */
export const reindexGestures = (gestures: readonly Gesture[]): Gesture[] =>
  gestures.map((gesture, index) => (gesture.index === index ? gesture : { ...gesture, index }));

/** The same stroke drawn from its other end (capture timings still count from its new start). */
export function reverseGesturePoints(gesture: Gesture): Gesture {
  const reversed: Gesture = { ...gesture, points: [...gesture.points].reverse() };
  if (gesture.timings) {
    const end = gesture.timings.at(-1) ?? 0;
    reversed.timings = [...gesture.timings].reverse().map((t) => end - t);
  }
  if (gesture.pressures) reversed.pressures = [...gesture.pressures].reverse();
  return reversed;
}

/** Strokes with points, in drawing order: what the previews show and the order counts. */
export const drawnStrokes = (gestures: readonly Gesture[]): Gesture[] =>
  [...gestures].sort((a, b) => a.index - b.index).filter((g) => g.points.length > 0);

/** One stroke of the new order: which drawn stroke (1-based) and whether it is reversed. */
export type StrokeOrderEntry = { from: number; reversed: boolean };

/**
 * `gestures`' drawn strokes in `order`. Null when the order names a stroke that is not there or
 * one twice, or leaves nothing.
 */
export function applyStrokeOrder(
  gestures: readonly Gesture[],
  order: readonly StrokeOrderEntry[]
): Gesture[] | null {
  const drawn = drawnStrokes(gestures);
  const seen = new Set<number>();
  const next: Gesture[] = [];
  for (const entry of order) {
    const stroke = drawn[entry.from - 1];
    if (!stroke || seen.has(entry.from)) return null;
    seen.add(entry.from);
    next.push(entry.reversed && stroke.points.length >= 2 ? reverseGesturePoints(stroke) : stroke);
  }
  return next.length > 0 ? reindexGestures(next) : null;
}

/** The order changes nothing: every drawn stroke, in place, none reversed. */
export const isIdentityOrder = (strokeCount: number, order: readonly StrokeOrderEntry[]) =>
  order.length === strokeCount &&
  order.every((entry, i) => entry.from === i + 1 && !entry.reversed);
