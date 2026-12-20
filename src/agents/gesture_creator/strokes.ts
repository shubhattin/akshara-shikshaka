import type { StrokeSpec } from './schemas';
import type { SkeletonKnot } from './glyph_features';
import type { SkeletonEdge, SkeletonGraph } from './skeleton';

/**
 * Stroke plans → stroke points. A plan walks the skeleton graph (or gives freehand waypoints,
 * or a dot); the result is smoothed and resampled into the `[x, y][]` a gesture stores.
 */

type Pt = [number, number];

/** A plan the model wrote that does not fit the graph; the message goes back to the model. */
export class StrokePlanError extends Error {}

/** Spacing of the output points in canvas units (playback paces by distance, not point count). */
const SPACING = 2;
const DENSE_STEP = 0.5;
/** Gaussian smoothing of graph walks, canvas units: irons out thinning wobble and junction jogs */
const PATH_SIGMA = 3;
const WAYPOINT_SIGMA = 1.2;

const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const round1 = (v: number) => Math.round(v * 10) / 10;

export const pathLength = (pts: readonly Pt[]) => {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += dist(pts[i]!, pts[i - 1]!);
  return total;
};

/** Points every `step` along the polyline (always keeping both ends). */
export function resample(pts: readonly Pt[], step: number): Pt[] {
  const clean = pts.filter((p, i) => i === 0 || dist(p, pts[i - 1]!) > 1e-6);
  if (clean.length < 2) return clean.map((p) => [p[0], p[1]]);
  const out: Pt[] = [[clean[0]![0], clean[0]![1]]];
  let carry = 0;
  for (let i = 1; i < clean.length; i++) {
    const a = clean[i - 1]!;
    const b = clean[i]!;
    const seg = dist(a, b);
    let t = step - carry;
    while (t <= seg) {
      out.push([a[0] + ((b[0] - a[0]) * t) / seg, a[1] + ((b[1] - a[1]) * t) / seg]);
      t += step;
    }
    carry = seg - (t - step);
  }
  const last = clean.at(-1)!;
  if (dist(out.at(-1)!, last) > step * 0.25) out.push([last[0], last[1]]);
  else out[out.length - 1] = [last[0], last[1]];
  return out;
}

/** Gaussian smoothing over arc length with the ends pinned (edge values repeat). */
export function smooth(pts: readonly Pt[], sigma: number): Pt[] {
  const dense = resample(pts, DENSE_STEP);
  const s = sigma / DENSE_STEP;
  if (dense.length < 3 || s < 0.5) return dense;
  const radius = Math.ceil(3 * s);
  const kernel = Array.from({ length: 2 * radius + 1 }, (_, k) =>
    Math.exp(-((k - radius) ** 2) / (2 * s * s))
  );
  const n = dense.length;
  return dense.map((_, i) => {
    let sx = 0,
      sy = 0,
      sw = 0;
    for (let k = -radius; k <= radius; k++) {
      const p = dense[Math.min(n - 1, Math.max(0, i + k))]!;
      const wk = kernel[k + radius]!;
      sx += p[0] * wk;
      sy += p[1] * wk;
      sw += wk;
    }
    return [sx / sw, sy / sw];
  });
}

/** Centripetal Catmull–Rom spline through the waypoints. */
export function catmullRom(points: readonly Pt[], samplesPerSegment = 24): Pt[] {
  if (points.length < 3) return points.map((p) => [p[0], p[1]]);
  const pts = [points[0]!, ...points, points.at(-1)!];
  const out: Pt[] = [];
  for (let i = 1; i < pts.length - 2; i++) {
    const p0 = pts[i - 1]!,
      p1 = pts[i]!,
      p2 = pts[i + 1]!,
      p3 = pts[i + 2]!;
    const t0 = 0;
    const t1 = t0 + Math.sqrt(Math.max(dist(p0, p1), 1e-6));
    const t2 = t1 + Math.sqrt(Math.max(dist(p1, p2), 1e-6));
    const t3 = t2 + Math.sqrt(Math.max(dist(p2, p3), 1e-6));
    for (let k = 0; k < samplesPerSegment; k++) {
      const t = t1 + ((t2 - t1) * k) / samplesPerSegment;
      const lerp = (a: Pt, b: Pt, ta: number, tb: number): Pt => {
        const u = (t - ta) / (tb - ta);
        return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
      };
      const a1 = lerp(p0, p1, t0, t1),
        a2 = lerp(p1, p2, t1, t2),
        a3 = lerp(p2, p3, t2, t3);
      const b1 = lerp(a1, a2, t0, t2),
        b2 = lerp(a2, a3, t1, t3);
      out.push(lerp(b1, b2, t1, t2));
    }
  }
  out.push([points.at(-1)![0], points.at(-1)![1]]);
  return out;
}

/** Shoelace area; on screen (y down) a visually counter-clockwise loop is negative. */
const signedArea = (pts: readonly Pt[]) => {
  let a = 0;
  for (let i = 1; i < pts.length; i++)
    a += pts[i - 1]![0] * pts[i]![1] - pts[i]![0] * pts[i - 1]![1];
  return a;
};

const parseCut = (cut: string) => {
  const match = /^(to|from)=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(cut.replace(/\s+/g, ''));
  if (!match) return null;
  // SAFETY: regex alternation guarantees match[1] is 'to'|'from' and groups 2-3 are numeric strings, so Number() yields the cut coordinates.
  return { kind: match[1] as 'to' | 'from', at: [Number(match[2]), Number(match[3])] as Pt };
};

const nearestIndex = (pts: readonly Pt[], at: Pt) => {
  let best = 0;
  let bestD = Infinity;
  pts.forEach((p, i) => {
    const d = dist(p, at);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return { index: best, distance: bestD };
};

/**
 * A stroke may start with a `from=` cut edge or end with a `to=` cut edge without naming the
 * node beyond the cut (["E1|from=243,119","N2"], [..., "N1","E1|to=243,119"]): fill it in.
 */
function completeCutEnds(graph: SkeletonGraph, steps: readonly string[]): string[] {
  const out = [...steps];
  const edgeOf = (token: string) =>
    graph.edges.find((e) => e.id === token.split('|')[0]!.split(':')[0]!.trim());
  if (out.length >= 2 && out[0]!.includes('|from=')) {
    const edge = edgeOf(out[0]!);
    if (edge && !edge.closed) out.unshift(out[1] === edge.to ? edge.from : edge.to);
  }
  if (out.length >= 2 && out.at(-1)!.includes('|to=')) {
    const edge = edgeOf(out.at(-1)!);
    if (edge && !edge.closed) out.push(out.at(-2) === edge.from ? edge.to : edge.from);
  }
  return out;
}

/** Centreline of one graph walk plus the nodes it starts/ends on (undefined when cut short). */
export type WalkPathResult = { pts: Pt[]; startNode?: string; endNode?: string };

/** One cut edge of a walk: the trimmed points, or the end of the walk for a `to=` cut. */
type CutOutcome = { pts: Pt[]; startNode: string | undefined; done: boolean };

/** Closed-loop edge: both ends must name the loop anchor plus an explicit cw/ccw direction. */
function resolveClosedSegment(
  edge: SkeletonEdge,
  from: string,
  to: string,
  orient: string | undefined
): Pt[] {
  if (from !== edge.from || to !== edge.from) {
    throw new StrokePlanError(
      `${edge.id} is a closed loop at ${edge.from}: write ${edge.from}, ${edge.id}:cw|ccw, ${edge.from}`
    );
  }
  if (orient !== 'cw' && orient !== 'ccw') {
    throw new StrokePlanError(
      `${edge.id} is a closed loop: give its direction as "${edge.id}:cw" or "${edge.id}:ccw"`
    );
  }
  const ccw = signedArea(edge.points) < 0;
  return (orient === 'ccw') === ccw ? edge.points : [...edge.points].reverse();
}

/** Open edge: pick the point order matching the walk direction. */
function resolveOpenSegment(edge: SkeletonEdge, from: string, to: string): Pt[] {
  const forward = edge.from === from && edge.to === to;
  const backward = edge.to === from && edge.from === to;
  if (!forward && !backward) {
    throw new StrokePlanError(`${edge.id} connects ${edge.from}–${edge.to}, not ${from}–${to}`);
  }
  return forward ? edge.points : [...edge.points].reverse();
}

/** One walk edge, oriented along the travel direction. */
function resolveSegment(
  edge: SkeletonEdge,
  from: string,
  to: string,
  orient: string | undefined
): Pt[] {
  return edge.closed
    ? resolveClosedSegment(edge, from, to, orient)
    : resolveOpenSegment(edge, from, to);
}

/**
 * Trim the edge centreline at a `to=`/`from=` cut point. `isFirst`/`isLast` say whether this
 * edge opens/closes the stroke; a `to=` cut ends the walk (`done`).
 */
function applyCut(
  seg: Pt[],
  cutText: string,
  edge: SkeletonEdge,
  token: string,
  isFirst: boolean,
  isLast: boolean,
  pts: Pt[],
  startNode: string | undefined
): CutOutcome {
  const cut = parseCut(cutText);
  if (!cut) throw new StrokePlanError(`Bad cut "${cutText}": use to=x,y or from=x,y`);
  const { index, distance } = nearestIndex(seg, cut.at);
  if (distance > Math.max(12, edge.width)) {
    throw new StrokePlanError(
      `Cut point ${cut.at.join(',')} is ${Math.round(distance)} px from ${edge.id}; pick a point on that edge (it runs from ${seg[0]!.join(',')} to ${seg.at(-1)!.join(',')})`
    );
  }
  if (cut.kind === 'to') {
    if (!isLast) throw new StrokePlanError(`"to=" cuts end the stroke: put ${token} last`);
    return { pts: [...pts, ...seg.slice(0, index + 1)], startNode, done: true };
  }
  if (!isFirst) throw new StrokePlanError(`"from=" cuts start the stroke: put ${token} first`);
  return { pts: seg.slice(index), startNode: undefined, done: false };
}

/** The centreline of a graph walk: ["N1","E2","N3", …]. */
export function walkPath(graph: SkeletonGraph, rawSteps: readonly string[]): WalkPathResult {
  const steps = completeCutEnds(graph, rawSteps);
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const edges = new Map(graph.edges.map((e) => [e.id, e]));
  const nodeIds = () => graph.nodes.map((n) => n.id).join(', ');
  if (steps.length === 1)
    throw new StrokePlanError(`A path needs at least one edge: got only ${steps[0]}`);
  if (steps.length % 2 === 0) {
    throw new StrokePlanError(
      `A path alternates node, edge, node… and ends on a node: [${steps.join(', ')}]`
    );
  }
  const first = nodes.get(steps[0]!);
  if (!first) throw new StrokePlanError(`Unknown node ${steps[0]} (nodes: ${nodeIds()})`);
  let pts: Pt[] = [[first.x, first.y]];
  let startNode: string | undefined = first.id;
  let endNode: string | undefined;
  for (let i = 1; i < steps.length; i += 2) {
    // SAFETY: walk steps alternate node, edge, node, so steps[i] is always an edge token "id[:orient][|cut]"; split yields the edge id plus optional cut/orient parts.
    const [token, cutText] = steps[i]!.split('|') as [string, string | undefined];
    // SAFETY: edge token holds "edgeId[:orient]" with at most one ':'; split yields the id plus an optional orientation suffix.
    const [edgeId, orient] = token.split(':') as [string, string | undefined];
    const edge = edges.get(edgeId.trim());
    const from = steps[i - 1]!;
    const to = steps[i + 1]!;
    if (!edge)
      throw new StrokePlanError(
        `Unknown edge ${edgeId} (edges: ${graph.edges.map((e) => e.id).join(', ')})`
      );
    if (!nodes.has(to)) throw new StrokePlanError(`Unknown node ${to} after ${edgeId}`);
    const seg = resolveSegment(edge, from, to, orient);
    if (cutText) {
      const cut = applyCut(
        seg,
        cutText,
        edge,
        token,
        i === 1,
        i === steps.length - 2,
        pts,
        startNode
      );
      pts = cut.pts;
      startNode = cut.startNode;
      if (cut.done) {
        endNode = undefined;
        return { pts, startNode, endNode };
      }
    } else {
      pts.push(...seg);
    }
    const node = nodes.get(to)!;
    pts.push([node.x, node.y]);
    endNode = to;
  }
  return { pts, startNode, endNode };
}

/**
 * A straight stroke whose glyph end is cut at an angle (some fonts) gets a centreline that
 * bends towards the cut's sharp corner over its last stroke-width: a headline comes out tilted
 * up at one end and down at the other. When the stroke runs straight for two to three
 * stroke-widths before its end and the end bends off that line by a little, a kink sharper than
 * the run could make, continue the line instead. Curved strokes are left alone: over that length
 * a curve is not straight. With `clearance` (distance to the ink's edge), a stroke that really
 * turns at its end (a small hook) is kept too: the straight line would run off towards the
 * ink's edge there, while at an angled cut it stays about as central as the bent one.
 *
 * `pts` runs towards the free end (its last point). Null when there is nothing to straighten.
 */
export function straightenStrokeEnd(
  pts: readonly Pt[],
  width: number,
  clearance?: (p: Pt) => number
): Pt[] | null {
  const hook = 0.9 * width;
  const fromEnd = Array.from({ length: pts.length }, () => 0);
  for (let i = pts.length - 2; i >= 0; i--) {
    fromEnd[i] = fromEnd[i + 1]! + dist(pts[i]!, pts[i + 1]!);
  }
  // the run stops short of the other end, which may bend the same way
  const span = Math.min(3 * width, fromEnd[0]! - 2 * hook - 2);
  if (span < 2 * width) return null;
  const run = pts.filter((_, i) => fromEnd[i]! >= hook && fromEnd[i]! <= hook + span);
  const firstEnd = fromEnd.findIndex((d) => d < hook);
  const endPart = pts.slice(firstEnd);
  if (run.length < 8 || firstEnd < 1 || endPart.length < 2) return null;
  // best-fit line through the run (principal axis), pointing towards the end
  const cx = run.reduce((a, p) => a + p[0], 0) / run.length;
  const cy = run.reduce((a, p) => a + p[1], 0) / run.length;
  let sxx = 0,
    sxy = 0,
    syy = 0;
  for (const [x, y] of run) {
    sxx += (x - cx) ** 2;
    sxy += (x - cx) * (y - cy);
    syy += (y - cy) ** 2;
  }
  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  let u: Pt = [Math.cos(angle), Math.sin(angle)];
  const toward: Pt = [pts.at(-1)![0] - run[0]![0], pts.at(-1)![1] - run[0]![1]];
  if (u[0] * toward[0] + u[1] * toward[1] < 0) u = [-u[0], -u[1]];
  const off = (p: Pt) => Math.abs((p[0] - cx) * u[1] - (p[1] - cy) * u[0]);
  const runOff = Math.max(...run.map(off));
  if (runOff > Math.max(0.75, 0.05 * width)) return null;
  const endOff = Math.max(...endPart.map(off));
  // a small kink, much sharper than any curvature of the run; a bigger turn is a real feature
  if (endOff <= 1 || endOff > 0.6 * width || endOff < 4 * Math.max(runOff, 0.25)) return null;
  const project = (p: Pt): number => (p[0] - cx) * u[0] + (p[1] - cy) * u[1];
  const onLine = (t: number): Pt => [cx + u[0] * t, cy + u[1] * t];
  const from = project(pts[firstEnd - 1]!);
  const to = project(pts.at(-1)!);
  const line: Pt[] = [];
  for (let t = from + DENSE_STEP; t < to; t += DENSE_STEP) line.push(onLine(t));
  line.push(onLine(Math.max(to, from)));
  const straight = [...pts.slice(0, firstEnd), ...line];
  if (clearance && keepsLessInk(pts, straight, width, clearance)) return null;
  return straight;
}

/** Points from `skip` to `upto` units back from the end of a polyline. */
function nearEnd(pts: readonly Pt[], upto: number, skip: number): Pt[] {
  const out: Pt[] = [];
  let d = 0;
  for (let i = pts.length - 1; i > 0 && d <= upto; i--) {
    if (d >= skip) out.push(pts[i]!);
    d += dist(pts[i]!, pts[i - 1]!);
  }
  return out;
}

/**
 * Does the straightened end run much closer to the ink's edge than the original one? Measured
 * over the end part, leaving out its last stretch (every end gets thin there). Checked on all
 * 167 gestures: angled cuts keep ≥ 0.83 of the clearance, real hooks (ए, ऐ) about 0.73.
 */
function keepsLessInk(
  original: readonly Pt[],
  straight: readonly Pt[],
  width: number,
  clearance: (p: Pt) => number
) {
  const least = (p: readonly Pt[]) =>
    Math.min(...nearEnd(p, 0.9 * width, 0.3 * width).map(clearance));
  return least(straight) < 0.8 * least(original);
}

const straightenAt = (
  pts: Pt[],
  atStart: boolean,
  width: number,
  clearance?: (p: Pt) => number
): Pt[] => {
  const towardEnd = atStart ? [...pts].reverse() : pts;
  const fixed = straightenStrokeEnd(towardEnd, width, clearance);
  if (!fixed) return pts;
  return atStart ? fixed.reverse() : fixed;
};

/** Push a free end outward along its tangent while it stays on ink (thinning shortens ends). */
function extendEnd(pts: Pt[], atStart: boolean, reach: number, onInk: (p: Pt) => boolean): Pt[] {
  if (pts.length < 2 || reach <= 0) return pts;
  const end = atStart ? pts[0]! : pts.at(-1)!;
  // tangent from a point ~6 units in
  let inner = end;
  const seq = atStart ? pts : [...pts].reverse();
  for (const p of seq) {
    inner = p;
    if (dist(p, end) >= 6) break;
  }
  const len = dist(end, inner);
  if (len < 1e-3) return pts;
  const ux = (end[0] - inner[0]) / len;
  const uy = (end[1] - inner[1]) / len;
  let ext: Pt = end;
  for (let t = 1; t <= reach; t += 1) {
    const p: Pt = [end[0] + ux * t, end[1] + uy * t];
    if (!onInk(p)) break;
    ext = p;
  }
  if (ext === end) return pts;
  return atStart ? [ext, ...pts] : [...pts, ext];
}

type LoopDir = 'cw' | 'ccw' | undefined;

/** Knot tokens ("K1", "K1:ccw") anywhere in a path: a small loop drawn where the stroke passes. */
function splitKnotSteps(graph: SkeletonGraph, path: readonly string[]) {
  const steps: string[] = [];
  const loops: { knot: SkeletonKnot; dir: LoopDir }[] = [];
  for (const token of path) {
    const match = /^(K\d+)(?::(cw|ccw))?$/.exec(token.trim());
    if (!match) {
      steps.push(token);
      continue;
    }
    const knot = graph.knots.find((k) => k.id === match[1]);
    if (!knot) {
      const known = graph.knots.map((k) => k.id).join(', ') || 'none';
      throw new StrokePlanError(`Unknown knot ${match[1]} (knots: ${known})`);
    }
    // SAFETY: the regex group only matches 'cw' or 'ccw' (or nothing).
    loops.push({ knot, dir: match[2] as LoopDir });
  }
  return { steps, loops };
}

/**
 * A small closed loop where the stroke passes a knot, the way a hand draws the loop a font fills
 * in: leave the stroke, go once around inside the blob, come back and carry on. Without a
 * direction the loop turns the way the stroke is already curving round the knot, so it flows.
 */
export function spliceLoop(pts: Pt[], knot: SkeletonKnot, dir: LoopDir, strokeWidth: number): Pt[] {
  const centre: Pt = [knot.x, knot.y];
  const { index, distance } = nearestIndex(pts, centre);
  if (distance > knot.r + strokeWidth * 0.6) {
    throw new StrokePlanError(
      `This stroke does not pass ${knot.id} (it comes ${Math.round(distance)} px from its centre ${knot.x},${knot.y}); put ${knot.id} in the stroke that runs through it`
    );
  }
  const at = pts[index]!;
  const before = pts[Math.max(0, index - 3)]!;
  const after = pts[Math.min(pts.length - 1, index + 3)]!;
  const len = dist(before, after) || 1;
  const t: Pt = [(after[0] - before[0]) / len, (after[1] - before[1]) / len];
  // on screen (y down), the centre of a clockwise turn lies to the right of the travel direction
  const rightOfTravel = (p: Pt) => t[0] * (p[1] - at[1]) - t[1] * (p[0] - at[0]) > 0;
  let centreOfLoop: Pt;
  let radius: number;
  let clockwise: boolean;
  if (distance >= 0.35 * knot.r) {
    // the stroke runs past the blob: circle its centre
    radius = Math.min(distance, 0.7 * knot.r);
    const k = radius / distance;
    centreOfLoop = [at[0] + (centre[0] - at[0]) * k, at[1] + (centre[1] - at[1]) * k];
    clockwise = dir ? dir === 'cw' : rightOfTravel(centre);
  } else {
    // the stroke runs through the middle: a loop to one side of it, inside the blob
    radius = Math.max(2, 0.5 * knot.r);
    clockwise = dir !== 'ccw';
    const side = clockwise ? 1 : -1;
    centreOfLoop = [at[0] - t[1] * radius * side, at[1] + t[0] * radius * side];
  }
  const start = Math.atan2(at[1] - centreOfLoop[1], at[0] - centreOfLoop[0]);
  const steps = Math.max(24, Math.ceil((2 * Math.PI * radius) / DENSE_STEP));
  const loop: Pt[] = [];
  for (let k = 1; k <= steps; k++) {
    // angles grow clockwise on screen
    const a = start + (clockwise ? 1 : -1) * ((2 * Math.PI * k) / steps);
    loop.push([centreOfLoop[0] + Math.cos(a) * radius, centreOfLoop[1] + Math.sin(a) * radius]);
  }
  return [...pts.slice(0, index + 1), ...loop, ...pts.slice(index + 1)];
}

export type BuiltStroke = { points: Pt[]; startNode?: string; endNode?: string };

/** One stroke spec → finished points (canvas units, one decimal). */
export function buildStroke(
  spec: StrokeSpec,
  graph: SkeletonGraph,
  onInk: (p: Pt) => boolean,
  /** Distance to the ink's edge, canvas units: lets straight ends tell an angled cut from a hook */
  clearance?: (p: Pt) => number,
  /** The base akṣara's strokes moved onto this glyph, for `{"base": n}` */
  baseStrokes?: readonly Pt[][]
): BuiltStroke {
  const finish = (pts: Pt[]) =>
    resample(pts, SPACING).map(([x, y]) => {
      // SAFETY: round1 returns finite numbers, so the pair is a valid 2-tuple canvas point.
      return [round1(x), round1(y)] as Pt;
    });
  if ('dot' in spec) {
    const [x, y] = spec.dot;
    // a tiny circle, like a pen tap that wobbles a little
    return {
      points: Array.from({ length: 6 }, (_, k) => {
        const a = (k / 6) * Math.PI * 2;
        // SAFETY: cos/sin offsets of the dot centre stay finite numbers, so the pair is a valid 2-tuple canvas point.
        return [round1(x + Math.cos(a) * 1.5), round1(y + Math.sin(a) * 1.5)] as Pt;
      })
    };
  }
  if ('waypoints' in spec) {
    return { points: finish(smooth(catmullRom(spec.waypoints), WAYPOINT_SIGMA)) };
  }
  if ('base' in spec) {
    if (!baseStrokes?.length) {
      throw new StrokePlanError('This gesture has no base akṣara to reuse strokes from');
    }
    const points = baseStrokes[spec.base - 1];
    if (!points) {
      throw new StrokePlanError(
        `The base has strokes 1–${baseStrokes.length}; there is no stroke ${spec.base}`
      );
    }
    // a dot stays a dot; a recorded stroke is evened out like a traced one
    const kept = points.length < 3 ? [...points] : finish([...points]);
    return { points: spec.reverse ? kept.reverse() : kept };
  }
  const { steps, loops } = splitKnotSteps(graph, spec.path);
  const walk = walkPath(graph, steps);
  let pts = smooth(walk.pts, PATH_SIGMA);
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const reach = graph.strokeWidth * 0.45;
  const freeStart = !!walk.startNode && nodes.get(walk.startNode)?.kind === 'end';
  const freeEnd = !!walk.endNode && nodes.get(walk.endNode)?.kind === 'end';
  // straight strokes end straight even where the glyph's end is cut at an angle
  if (freeStart) pts = straightenAt(pts, true, graph.strokeWidth, clearance);
  if (freeEnd) pts = straightenAt(pts, false, graph.strokeWidth, clearance);
  if (freeStart) pts = extendEnd(pts, true, reach, onInk);
  if (freeEnd) pts = extendEnd(pts, false, reach, onInk);
  for (const loop of loops) pts = spliceLoop(pts, loop.knot, loop.dir, graph.strokeWidth);
  if (loops.length > 0) pts = smooth(pts, WAYPOINT_SIGMA);
  return { points: finish(pts), startNode: walk.startNode, endNode: walk.endNode };
}
