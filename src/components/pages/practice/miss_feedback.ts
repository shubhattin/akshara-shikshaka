import type { GesturePoints } from '~/tools/stroke_data/types';

/** Misses in a row on one stroke before the skip arrow shows. */
export const SKIP_AFTER_MISSES = 2;

/** Keyframes of the board's shake on a miss: a quick, damped side-to-side (px). */
export const SHAKE_X = [0, -11, 10, -7, 5, -2, 0];
export const SHAKE_DURATION_S = 0.42;

const strokeLength = (points: readonly GesturePoints[]) => {
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    length += Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]);
  }
  return length;
};

/**
 * How long the rejected ink stays before it is gone, in ms. Longer strokes take a little longer
 * (canvas units: the board is 400 across), so a long scribble never vanishes before it is seen
 * and a short flick never holds the learner up.
 */
export const missDurationMs = (points: readonly GesturePoints[]) =>
  Math.round(Math.min(950, Math.max(520, 420 + strokeLength(points) * 0.7)));

/** A short buzz on phones that support it (ignored elsewhere). */
export const missHaptic = () => {
  try {
    navigator.vibrate?.(35);
  } catch {
    // not supported
  }
};
