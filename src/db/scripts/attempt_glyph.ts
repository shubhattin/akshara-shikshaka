import type { GesturePoints } from '~/tools/stroke_data/types';

/** Coordinates as stored in `real[]` columns (float32) vs the glyph's JSON points */
const EPSILON = 0.01;

export const unflattenPoints = (flat: number[]): GesturePoints[] => {
  const points: GesturePoints[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) points.push([flat[i], flat[i + 1]]);
  return points;
};

const sameStroke = (a: GesturePoints[], b: GesturePoints[] | undefined) =>
  b !== undefined &&
  a.length === b.length &&
  a.every((p, i) => Math.abs(p[0] - b[i][0]) < EPSILON && Math.abs(p[1] - b[i][1]) < EPSILON);

/**
 * The glyph's strokes as the learner saw them in a practice session, for re-scoring its attempts.
 *
 * Each attempt stores the reference stroke it was drawn against (`recorded_vector`), but strokes
 * the learner never reached aren't stored. Those are taken from the glyph's current strokes only
 * while the glyph is unchanged since the session (every stored stroke still matches). Once the
 * glyph was re-recorded or resized, its current strokes sit elsewhere (or there are more of them)
 * and would be judged as look-alike neighbours, so the session is scored with its own strokes only.
 */
export const sessionGlyphStrokes = (
  current: GesturePoints[][] | undefined,
  attempts: { index: number; recorded_vector: number[] }[]
): GesturePoints[][] => {
  const recorded = new Map(attempts.map((a) => [a.index, unflattenPoints(a.recorded_vector)]));
  const unchanged =
    current !== undefined && [...recorded].every(([i, stroke]) => sameStroke(stroke, current[i]));
  const count = unchanged ? current.length : Math.max(...recorded.keys()) + 1;
  return Array.from({ length: count }, (_, i) => recorded.get(i) ?? (unchanged ? current[i] : []));
};
