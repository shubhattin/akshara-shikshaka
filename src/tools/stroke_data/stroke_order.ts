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

/** How close one stroke's end must be to the next one's start to join them (canvas units). */
export const JOIN_GAP = 16;

/**
 * A run of one drawn stroke's points: `from` is the stroke (1-based), `range` its first and last
 * point (inclusive, in the stroke's own order), `reversed` when the run is drawn end to start.
 */
export type StrokePiece = { from: number; range: [number, number]; reversed: boolean };

/**
 * One stroke of the new order: pieces of the drawn strokes, drawn on one after the other without
 * lifting the pen. A whole stroke is one piece; a split leaves part of one; a join chains them.
 */
export type StrokeOrderEntry = { pieces: StrokePiece[] };

/** The whole of drawn stroke `from` (1-based) with `count` points, in its own direction. */
export const wholePiece = (from: number, count: number): StrokePiece => ({
  from,
  range: [0, Math.max(0, count - 1)],
  reversed: false
});

const firstIndex = (piece: StrokePiece) => (piece.reversed ? piece.range[1] : piece.range[0]);
const lastIndex = (piece: StrokePiece) => (piece.reversed ? piece.range[0] : piece.range[1]);
const pieceSize = (piece: StrokePiece) => piece.range[1] - piece.range[0] + 1;

/**
 * `next` starts on the very point `prev` ends on (the two halves of a split joined again): the
 * point is drawn once.
 */
export const sharesPoint = (prev: StrokePiece, next: StrokePiece) =>
  prev.from === next.from && lastIndex(prev) === firstIndex(next);

const isPoint = (piece: StrokePiece) => piece.range[0] === piece.range[1];

/**
 * The same drawing spelled one way: a lone point has no direction, and a piece that carries on
 * where the one before it stopped (a split joined again) is merged into it.
 */
export function normalizePieces(pieces: readonly StrokePiece[]): StrokePiece[] {
  const out: StrokePiece[] = [];
  for (const raw of pieces) {
    const piece = isPoint(raw) && raw.reversed ? { ...raw, reversed: false } : raw;
    const prev = out.at(-1);
    if (!prev || !sharesPoint(prev, piece)) {
      out.push(piece);
    } else if (isPoint(piece)) {
      // the shared point again: nothing new to draw
    } else if (isPoint(prev)) {
      out[out.length - 1] = piece;
    } else if (prev.reversed === piece.reversed) {
      out[out.length - 1] = {
        ...prev,
        range: prev.reversed ? [piece.range[0], prev.range[1]] : [prev.range[0], piece.range[1]]
      };
    } else {
      // turning back over the same points: left for the validation to refuse
      out.push(piece);
    }
  }
  return out;
}

/** Pieces drawn from their other end, last first. */
export const reversePieces = (pieces: readonly StrokePiece[]): StrokePiece[] =>
  [...pieces].reverse().map((piece) => ({ ...piece, reversed: !piece.reversed }));

/**
 * Pieces cut at point `index` of the stroke they make (counted as `strokePieces` draws them),
 * as two strokes that both keep the cut point. Null when the index is outside the stroke.
 */
export function splitPieces(
  pieces: readonly StrokePiece[],
  index: number
): [StrokePiece[], StrokePiece[]] | null {
  let offset = 0;
  for (let k = 0; k < pieces.length; k++) {
    const piece = pieces[k]!;
    const skip = k > 0 && sharesPoint(pieces[k - 1]!, piece) ? 1 : 0;
    const count = pieceSize(piece) - skip;
    if (index < offset + count) {
      // position of the cut point along the piece, in drawing order
      const along = index - offset + skip;
      const cut = piece.reversed ? piece.range[1] - along : piece.range[0] + along;
      const [start, end] = piece.range;
      const head: StrokePiece = { ...piece, range: piece.reversed ? [cut, end] : [start, cut] };
      const tail: StrokePiece = { ...piece, range: piece.reversed ? [start, cut] : [cut, end] };
      return [
        [...pieces.slice(0, k), head],
        [tail, ...pieces.slice(k + 1)]
      ];
    }
    offset += count;
  }
  return null;
}

/** Capture data parallel to the points (absent, or recorded for fewer points, is not). */
const parallel = (values: readonly number[] | undefined, points: readonly unknown[]) =>
  !!values && values.length === points.length;

/** Points `start`…`end` (inclusive) of a stroke; capture timings count from the new start. */
export function sliceGesture(gesture: Gesture, start: number, end: number): Gesture {
  if (start === 0 && end === gesture.points.length - 1) return gesture;
  const sliced: Gesture = { ...gesture, points: gesture.points.slice(start, end + 1) };
  if (parallel(gesture.timings, gesture.points)) {
    const timings = gesture.timings!.slice(start, end + 1);
    const t0 = timings[0] ?? 0;
    sliced.timings = timings.map((t) => t - t0);
  } else sliced.timings = undefined;
  sliced.pressures = parallel(gesture.pressures, gesture.points)
    ? gesture.pressures!.slice(start, end + 1)
    : undefined;
  return sliced;
}

/** Capture time between two strokes drawn on as one (about one pointer event). */
const JOIN_TIMING_GAP_MS = 16;

/**
 * One stroke: `b` drawn on from where `a` ends without lifting the pen. It keeps `a`'s width,
 * colour, pace and animation; capture data stays only when both strokes have it.
 */
export function concatGestures(a: Gesture, b: Gesture): Gesture {
  const joined: Gesture = { ...a, points: [...a.points, ...b.points] };
  const timed = parallel(a.timings, a.points) && parallel(b.timings, b.points);
  if (timed) {
    const offset = (a.timings!.at(-1) ?? 0) + JOIN_TIMING_GAP_MS;
    joined.timings = [...a.timings!, ...b.timings!.map((t) => t + offset)];
  } else joined.timings = undefined;
  joined.pressures =
    parallel(a.pressures, a.points) && parallel(b.pressures, b.points)
      ? [...a.pressures!, ...b.pressures!]
      : undefined;
  return joined;
}

/** A piece as a stroke of its own; null when nothing is left once its first point is dropped. */
function pieceGesture(stroke: Gesture, piece: StrokePiece, dropFirst: boolean): Gesture | null {
  let [start, end] = piece.range;
  if (dropFirst) {
    if (piece.reversed) end--;
    else start++;
  }
  if (start > end) return null;
  const sliced = sliceGesture(stroke, start, end);
  return piece.reversed && sliced.points.length >= 2 ? reverseGesturePoints(sliced) : sliced;
}

const pointDistance = (a: readonly number[], b: readonly number[]) =>
  Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!);

/**
 * Every piece is inside its stroke, no point of a stroke is used twice (except the cut point
 * the two halves of a split share), and each piece starts within `JOIN_GAP` of where the one
 * before it ends.
 */
function validPieces(drawn: readonly Gesture[], order: readonly StrokeOrderEntry[]) {
  const used = new Map<number, [number, number][]>();
  for (const entry of order) {
    if (entry.pieces.length === 0) return false;
    for (let k = 0; k < entry.pieces.length; k++) {
      const piece = entry.pieces[k]!;
      const stroke = drawn[piece.from - 1];
      const [start, end] = piece.range;
      if (!stroke || !Number.isInteger(start) || !Number.isInteger(end)) return false;
      if (start < 0 || start > end || end >= stroke.points.length) return false;
      used.set(piece.from, [...(used.get(piece.from) ?? []), piece.range]);
      const prev = entry.pieces[k - 1];
      if (!prev) continue;
      const prevEnd = drawn[prev.from - 1]!.points[lastIndex(prev)]!;
      if (pointDistance(prevEnd, stroke.points[firstIndex(piece)]!) > JOIN_GAP) return false;
    }
  }
  // ranges of a stroke may only touch, and a point at most twice (the cut of a split)
  for (const ranges of used.values()) {
    let reached = -1;
    let uses = 0;
    for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
      if (start < reached) return false;
      if (start === reached) {
        uses++;
        if (uses > 2) return false;
        if (end > start) [reached, uses] = [end, 1];
      } else [reached, uses] = [end, 1];
    }
  }
  return true;
}

/**
 * `gestures`' drawn strokes rebuilt from `order`: reordered, reversed, split, joined, some left
 * out. Null when the order names a piece that is not there, uses a point twice, joins strokes
 * whose ends do not meet, or leaves nothing.
 */
export function applyStrokeOrder(
  gestures: readonly Gesture[],
  order: readonly StrokeOrderEntry[]
): Gesture[] | null {
  const drawn = drawnStrokes(gestures);
  if (order.length === 0 || !validPieces(drawn, order)) return null;
  const next = order.map((entry) => {
    const pieces = normalizePieces(entry.pieces);
    // the first piece is never dropped, so there is always a stroke
    let stroke = pieceGesture(drawn[pieces[0]!.from - 1]!, pieces[0]!, false)!;
    for (let k = 1; k < pieces.length; k++) {
      const piece = pieces[k]!;
      const part = pieceGesture(drawn[piece.from - 1]!, piece, sharesPoint(pieces[k - 1]!, piece));
      if (part) stroke = concatGestures(stroke, part);
    }
    return stroke;
  });
  return reindexGestures(next);
}

/**
 * The order changes nothing: every drawn stroke whole, in place, none reversed (a split joined
 * back counts as whole).
 */
export const isIdentityOrder = (
  drawn: readonly { points: readonly unknown[] }[],
  order: readonly StrokeOrderEntry[]
) =>
  order.length === drawn.length &&
  order.every((entry, i) => {
    const [piece, ...rest] = normalizePieces(entry.pieces);
    if (!piece || rest.length > 0) return false;
    const whole = wholePiece(i + 1, drawn[i]!.points.length);
    return (
      piece.from === whole.from &&
      !piece.reversed &&
      piece.range[0] === whole.range[0] &&
      piece.range[1] === whole.range[1]
    );
  });
