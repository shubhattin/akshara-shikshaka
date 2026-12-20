import type { TraceStrokesOutput } from './schemas';
import type { SkeletonGraph } from './skeleton';

/**
 * Self-checks for a drafted set of strokes: does it cover the whole glyph, stay on the ink,
 * avoid drawing parts twice and hit every dot. Strokes saved for the gesture are never compared:
 * the draft is judged on the glyph alone.
 */

type Pt = [number, number];

const COVERAGE_OK = 0.92;
const OFF_INK_OK = 0.08;
const RETRACE_OK = 0.1;

const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const round3 = (v: number) => Math.round(v * 1000) / 1000;
const pct = (v: number) => `${Math.round(v * 100)}%`;

/** Samples every `step` units along a polyline. */
function samples(pts: readonly Pt[], step: number): Pt[] {
  const out: Pt[] = [];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const seg = dist(a, b);
    let t = carry;
    while (t <= seg) {
      out.push(
        seg === 0 ? a : [a[0] + ((b[0] - a[0]) * t) / seg, a[1] + ((b[1] - a[1]) * t) / seg]
      );
      t += step;
    }
    carry = t - seg;
  }
  return out;
}

/**
 * Where a stroke runs back over its own line (a there-and-back): the pen reverses and the two
 * stretches either side of the turn lie on each other for at least `HAIRPIN_MIN` stroke widths.
 * A sharp corner or cusp opens up at once and a loop's sides are a loop-width apart, so neither
 * counts. The between-strokes retrace check misses this.
 */
const HAIRPIN_MIN = 0.9;
/**
 * A there-and-back that turns inside ink this much thicker than the strokes (as a multiple of
 * half the stroke width) turns inside a curl the font fills in solid: the hand draws a loop there.
 * Running up a stem and back down (म, प, य) turns in ink of ordinary width; measured over every
 * saved gesture those stay at ≤ 1.23, while ई's filled bottom curl is 1.52.
 */
const FILLED_CURL = 1.4;

export function doubledBack(
  stroke: readonly Pt[],
  width: number
): { at: Pt; length: number } | null {
  const step = 1;
  const pts = samples(stroke, step);
  const reach = Math.max(2, Math.ceil((0.5 * width) / step));
  if (pts.length < 2 * reach + 1) return null;
  const unit = (p: Pt, q: Pt): Pt => {
    const len = dist(p, q) || 1;
    return [(q[0] - p[0]) / len, (q[1] - p[1]) / len];
  };
  const near = width * 0.3;
  let best: { at: Pt; length: number } | null = null;
  for (let i = reach; i < pts.length - reach; i++) {
    const before = unit(pts[i - reach]!, pts[i]!);
    const after = unit(pts[i]!, pts[i + reach]!);
    if (before[0] * after[0] + before[1] * after[1] > -0.7) continue;
    // the pen turns back at i: how far do the two stretches stay on each other?
    let m = 1;
    while (i - m >= 0 && i + m < pts.length && dist(pts[i - m]!, pts[i + m]!) <= near) m++;
    const length = (m - 1) * step;
    if (!best || length > best.length) {
      best = { at: [Math.round(pts[i]![0]), Math.round(pts[i]![1])], length };
    }
    i += m;
  }
  return best && best.length >= HAIRPIN_MIN * width ? best : null;
}

/** A there-and-back turning inside a filled-in curl (see `FILLED_CURL`), if the stroke has one. */
export function doublesBackInCurl(
  stroke: readonly Pt[],
  width: number,
  clearance: (p: Pt) => number
): { at: Pt; length: number } | null {
  const hairpin = doubledBack(stroke, width);
  return hairpin && clearance(hairpin.at) >= FILLED_CURL * (width / 2) ? hairpin : null;
}

const nearestDistance = (p: Pt, pts: readonly Pt[]) => {
  let best = Infinity;
  for (const q of pts) {
    const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
};

export type DraftEvaluation = Omit<
  TraceStrokesOutput,
  'gesture_id' | 'glyph' | 'images' | 'strokes'
> & {
  perStroke: { off_ink: number }[];
  /** Uncovered skeleton runs with their points, for drawing */
  gaps: { from: Pt; to: Pt; points: Pt[] }[];
};

export function evaluateDraft(input: {
  graph: SkeletonGraph;
  strokes: Pt[][];
  onInk: (p: Pt) => boolean;
  /** Distance to the ink's edge: lets the checks tell a filled-in curl from an ordinary stroke */
  clearance?: (p: Pt) => number;
}): DraftEvaluation {
  const { graph, strokes, onInk, clearance } = input;
  const tol = Math.max(4, graph.strokeWidth * 0.55);
  const junctions = graph.nodes.filter((n) => n.kind === 'junction').map((n): Pt => [n.x, n.y]);
  const nearJunction = (p: Pt) => junctions.some((j) => dist(j, p) < graph.strokeWidth * 0.9);

  let total = 0;
  let covered = 0;
  let retraceBase = 0;
  let retraced = 0;
  const uncovered: TraceStrokesOutput['uncovered'] = [];
  const gaps: DraftEvaluation['gaps'] = [];
  for (const edge of graph.edges) {
    const pts = samples(edge.points, 2);
    let edgeMissed = 0;
    let run: Pt[] = [];
    const flush = () => {
      if (run.length >= 3) {
        gaps.push({ from: run[0]!, to: run.at(-1)!, points: run });
      }
      run = [];
    };
    for (const p of pts) {
      const hits = strokes.filter((stroke) => nearestDistance(p, stroke) <= tol).length;
      total++;
      if (hits > 0) {
        covered++;
        flush();
      } else {
        edgeMissed++;
        run.push(p);
      }
      if (!nearJunction(p)) {
        retraceBase++;
        if (hits > 1) retraced++;
      }
    }
    flush();
    if (pts.length > 0 && edgeMissed / pts.length >= 0.1) {
      const missedPts = pts.filter(
        (p) => !strokes.some((stroke) => nearestDistance(p, stroke) <= tol)
      );
      uncovered.push({
        edge: edge.id,
        fraction: round3(edgeMissed / pts.length),
        from: missedPts[0]!,
        to: missedPts.at(-1)!
      });
    }
  }
  const coverage = total > 0 ? covered / total : 1;
  const retraceShare = retraceBase > 0 ? retraced / retraceBase : 0;

  const missedDots = graph.dots
    .filter(
      (dot) => !strokes.some((stroke) => nearestDistance([dot.x, dot.y], stroke) <= dot.r + 5)
    )
    .map((dot) => dot.id);

  const perStroke = strokes.map((stroke) => ({
    off_ink: round3(stroke.length > 0 ? stroke.filter((p) => !onInk(p)).length / stroke.length : 1)
  }));

  const issues: string[] = [];
  if (coverage < COVERAGE_OK) {
    issues.push(
      `Only ${pct(coverage)} of the glyph is covered. Missing: ${uncovered
        .map(
          (u) =>
            `${u.edge} (${pct(u.fraction)} of it, ${u.from.map(Math.round).join(',')} → ${u.to.map(Math.round).join(',')})`
        )
        .join('; ')}`
    );
  }
  perStroke.forEach((s, index) => {
    if (s.off_ink > OFF_INK_OK)
      issues.push(
        `Stroke ${index + 1} leaves the glyph: ${pct(s.off_ink)} of its points are off the ink`
      );
  });
  if (retraceShare > RETRACE_OK)
    issues.push(
      `${pct(retraceShare)} of the glyph is drawn by two strokes; check for overlapping strokes`
    );
  if (missedDots.length > 0) issues.push(`Dots not drawn: ${missedDots.join(', ')}`);
  const hairpins = clearance
    ? strokes.map((stroke) => doublesBackInCurl(stroke, graph.strokeWidth, clearance))
    : [];
  hairpins.forEach((hairpin, index) => {
    if (!hairpin) return;
    issues.push(
      `Stroke ${index + 1} goes into the filled-in curl near ${hairpin.at.join(',')} and straight back out along the same line (about ${hairpin.length} px there and back). A curl the font fills in solid is a loop in handwriting: draw it going round and crossing its own path (with waypoints where no knot is listed), never in and back out.`
    );
  });
  const ok =
    coverage >= COVERAGE_OK &&
    perStroke.every((s) => s.off_ink <= OFF_INK_OK) &&
    retraceShare <= RETRACE_OK &&
    missedDots.length === 0 &&
    hairpins.every((hairpin) => hairpin === null);

  return {
    ok,
    coverage: round3(coverage),
    uncovered,
    retraced: round3(retraceShare),
    missed_dots: missedDots,
    issues,
    perStroke,
    gaps
  };
}
