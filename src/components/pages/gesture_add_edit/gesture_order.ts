import { canJoin, splitPoints } from '~/agents/gesture_creator/draft_plan';
import {
  concatGestures,
  reindexGestures,
  reverseGesturePoints,
  sliceGesture
} from '~/tools/stroke_data/stroke_order';
import type { AnimationGesture, Gesture } from '~/tools/stroke_data/types';

export { reindexGestures, reverseGesturePoints };

/**
 * Reordering, reversing, splitting, joining and deleting the strokes of a gesture, shared by the
 * editor's stroke list and its "Edit order" dialog so both behave the same. A gesture's `index` is its position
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

/**
 * The stroke at `position` cut at its point `point` into two strokes that both keep the cut
 * point; the same array when either half would be too short (`splitPoints`).
 */
export function splitGestureAt(gestures: Gesture[], position: number, point: number): Gesture[] {
  const gesture = gestures[position];
  if (!gesture || !splitPoints(gesture.points, point)) return gestures;
  const halves = [
    sliceGesture(gesture, 0, point),
    sliceGesture(gesture, point, gesture.points.length - 1)
  ];
  return reindexGestures([
    ...gestures.slice(0, position),
    ...halves,
    ...gestures.slice(position + 1)
  ]);
}

/** Where position `position` is after the stroke at `split` became two (that one: both halves). */
export const remapAfterSplit = (position: number, split: number): number | number[] =>
  position === split ? [split, split + 1] : position > split ? position + 1 : position;

const samePoint = (a: readonly number[] | undefined, b: readonly number[] | undefined) =>
  !!a && !!b && a[0] === b[0] && a[1] === b[1];

/**
 * The two strokes turned so that the first ends where the second starts: as they are, or with
 * one or both reversed. Null when their ends never meet or one is a single point.
 */
function joinOrientation(a: Gesture, b: Gesture): [Gesture, Gesture] | null {
  if (!canReverseGesture(a) || !canReverseGesture(b)) return null;
  const options: [Gesture, Gesture][] = [
    [a, b],
    [reverseGesturePoints(a), b],
    [a, reverseGesturePoints(b)],
    [reverseGesturePoints(a), reverseGesturePoints(b)]
  ];
  return options.find(([x, y]) => canJoin(x.points, y.points)) ?? null;
}

/** The stroke at `position` and the next one can be joined: their ends meet. */
export const canJoinGestures = (gestures: readonly Gesture[], position: number) => {
  const [a, b] = [gestures[position], gestures[position + 1]];
  return !!a && !!b && joinOrientation(a, b) !== null;
};

/**
 * The stroke at `position` and the next one as one stroke, either reversed first when that is
 * what makes their ends meet; the same array when they don't. A point both share (a split
 * joined again) is drawn once.
 */
export function joinGestureWithNext(gestures: Gesture[], position: number): Gesture[] {
  const [a, b] = [gestures[position], gestures[position + 1]];
  const oriented = a && b ? joinOrientation(a, b) : null;
  if (!oriented) return gestures;
  const [first, second] = oriented;
  const tail = samePoint(first.points.at(-1), second.points[0])
    ? sliceGesture(second, 1, second.points.length - 1)
    : second;
  return reindexGestures([
    ...gestures.slice(0, position),
    concatGestures(first, tail),
    ...gestures.slice(position + 2)
  ]);
}

/** Where position `position` is after the stroke at `joined` took in the next one. */
export const remapAfterJoin = (position: number, joined: number) =>
  position > joined ? position - 1 : position;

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

/** Where a position goes in an edit: one place, gone (null), or several (a split stroke). */
export type Remapped = number | number[] | null;

/** A set of positions (the pinned strokes) carried through an edit; dropped ones leave it. */
export function remapPositions(
  positions: ReadonlySet<number>,
  remap: (position: number) => Remapped
): Set<number> {
  const next = new Set<number>();
  for (const position of positions) {
    const mapped = remap(position);
    if (mapped === null) continue;
    for (const p of Array.isArray(mapped) ? mapped : [mapped]) next.add(p);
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
