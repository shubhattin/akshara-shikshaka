/**
 * Where the stroke-order numbers go so no two overlap. Each number wants to sit on its stroke's
 * start; when an earlier number already sits there (two strokes starting at one point, like the
 * crossing of Devanagari ऋ), the later one steps out of the way, keeping to its own stroke: a
 * little way along it, so it still reads as that stroke's number and never sits on a stroke of
 * another colour; only when its stroke has no free room, beside it, off the other strokes. Pure,
 * so the stroke-order sheet, the editor and agent canvases and the agent's images all lay
 * numbers out the same way.
 */

export type Pt = readonly [number, number];

export type BadgeAnchor = {
  /** Where the number wants to sit (a stroke's start) */
  at: Pt;
  /** Which way the stroke leaves `at`, for stepping away from it; null for a dot */
  heading: Pt | null;
  /** The stroke's centreline: a moved number keeps to it, and the others keep off it */
  path?: readonly Pt[];
  /** No number to draw (a stroke without points): it takes no room */
  hidden?: boolean;
};

/** A mark no number may cover (a dot stroke, a start dot), as a circle. */
export type BadgeObstacle = { at: Pt; r: number };

export type BadgeBounds = readonly [number, number, number, number];

export type PlacedBadge = {
  at: Pt;
  /** Moved off its anchor */
  moved: boolean;
  /**
   * Moved clear of its own stroke: draw a line from the anchor so the number still points at it.
   * A number that still touches its stroke needs none (fewer lines, less clutter).
   */
  leader: boolean;
};

/** Points along the start of a stroke before its heading is read: past the round cap. */
const HEADING_REACH = 12;

/** Which way a stroke leaves its first point (unit vector), or null for a stroke without length. */
export function strokeHeading(points: readonly Pt[]): Pt | null {
  const [x0, y0] = points[0] ?? [0, 0];
  for (const [x, y] of points.slice(1)) {
    const d = Math.hypot(x - x0, y - y0);
    if (d >= HEADING_REACH) return [(x - x0) / d, (y - y0) / d];
  }
  const last = points.at(-1);
  if (!last) return null;
  const d = Math.hypot(last[0] - x0, last[1] - y0);
  return d > 0 ? [(last[0] - x0) / d, (last[1] - y0) / d] : null;
}

/** Anchors for strokes: their starts, heading the way they are written, along their paths. */
export const strokeAnchors = (strokes: readonly (readonly Pt[])[]): BadgeAnchor[] =>
  strokes.map((points) => ({
    at: points[0] ?? [0, 0],
    heading: strokeHeading(points),
    path: points.length >= 2 ? points : undefined,
    hidden: points.length === 0
  }));

const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Distance from a point to a polyline (Infinity without one). */
function distToPath(p: Pt, path: readonly Pt[] | undefined): number {
  if (!path || path.length === 0) return Infinity;
  if (path.length === 1) return dist(p, path[0]!);
  let best = Infinity;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1]!;
    const [bx, by] = path[i]!;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy));
  }
  return best;
}

/** Points along a polyline every `step` units of length, from `from` to `to`. */
function pointsAlong(path: readonly Pt[], from: number, to: number, step: number): Pt[] {
  const out: Pt[] = [];
  let walked = 0;
  let next = from;
  for (let i = 1; i < path.length && next <= to; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const len = dist(a, b);
    while (len > 0 && next <= walked + len && next <= to) {
      const t = (next - walked) / len;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      next += step;
    }
    walked += len;
  }
  return out;
}

const ANGLE_STEPS = [0, 30, -30, 60, -60, 90, -90, 120, -120, 150, -150, 180];
const RING_STEPS = [1, 1.5, 2, 2.6, 3.3];

/**
 * Place badges of radius `r` apart: no two closer than `2r + gap` (centre to centre), and none on
 * an `obstacle`, wherever a free spot exists within about three badges of the anchor; only past
 * that (a dozen strokes from one canvas corner) does a badge take the least crowded spot.
 * Earlier badges keep their anchor; a later one that would overlap moves to the best free spot
 * near it: along its own stroke if there is room, else round its anchor (first the way its stroke
 * comes from). A spot on another stroke, or on the anchor of a later badge (which would push that
 * one off its start too), counts against it. `bounds` [x0, y0, x1, y1] keeps badges in the view.
 */
export function placeBadges(
  anchors: readonly BadgeAnchor[],
  {
    r,
    gap = 2,
    bounds,
    obstacles = []
  }: { r: number; gap?: number; bounds?: BadgeBounds; obstacles?: readonly BadgeObstacle[] }
): PlacedBadge[] {
  const min = 2 * r + gap;
  /** How far a badge's centre keeps from another stroke's centreline: its radius and the line's */
  const offStroke = 1.5 * r;
  /** How near its own stroke's centreline a badge still touches it (with the line's width) */
  const touch = 1.5 * r;
  const inside = ([x, y]: Pt) =>
    !bounds ||
    (x >= bounds[0] + r && y >= bounds[1] + r && x <= bounds[2] - r && y <= bounds[3] - r);
  const clampIn = ([x, y]: Pt): Pt =>
    bounds
      ? [
          Math.min(bounds[2] - r, Math.max(bounds[0] + r, x)),
          Math.min(bounds[3] - r, Math.max(bounds[1] + r, y))
        ]
      : [x, y];
  const placed: Pt[] = [];
  const clearance = (p: Pt, others: readonly Pt[]) =>
    others.reduce((m, q) => Math.min(m, dist(p, q)), Infinity);
  /** Clear of every obstacle (by its own radius as well as the badge's)? */
  const offObstacles = (p: Pt) => obstacles.every((o) => dist(p, o.at) >= r + o.r + gap);
  const free = (p: Pt) => clearance(p, placed) >= min && offObstacles(p);

  return anchors.map((anchor, i) => {
    if (anchor.hidden) return { at: anchor.at, moved: false, leader: false };
    const home = clampIn(anchor.at);
    if (free(home)) {
      placed.push(home);
      return {
        at: home,
        moved: home[0] !== anchor.at[0] || home[1] !== anchor.at[1],
        leader: false
      };
    }
    const later = anchors.slice(i + 1).flatMap((a) => (a.hidden ? [] : [a.at]));
    const otherPaths = anchors.flatMap((a, j) => (j !== i && a.path ? [a.path] : []));
    // along its own stroke, from just clear of its start
    const along = anchor.path ? pointsAlong(anchor.path, min * 0.9, min * 3.5, min / 8) : [];
    // round the start, first back the way the stroke comes from (straight up for a dot)
    const [hx, hy] = anchor.heading ?? [0, 1];
    const base = Math.atan2(-hy, -hx);
    const ring = RING_STEPS.flatMap((step) =>
      ANGLE_STEPS.map((deg): Pt => {
        const a = base + (deg * Math.PI) / 180;
        return [anchor.at[0] + Math.cos(a) * min * step, anchor.at[1] + Math.sin(a) * min * step];
      })
    );
    const candidates = [...along, ...ring].filter(inside);
    const nearOther = (p: Pt) =>
      otherPaths.reduce((m, path) => Math.min(m, distToPath(p, path)), Infinity);
    /** Does the leader from the start to `p` run over another stroke (past the start's crossing)? */
    const leaderCrosses = (p: Pt) => {
      const length = dist(anchor.at, p) - r;
      for (let d = r; d < length; d += r / 2) {
        const t = d / (length + r);
        const q: Pt = [
          anchor.at[0] + (p[0] - anchor.at[0]) * t,
          anchor.at[1] + (p[1] - anchor.at[1]) * t
        ];
        if (nearOther(q) < r / 2) return true;
      }
      return false;
    };
    /** Is a badge at `p` clear of its own stroke (a dot: well off it), so it needs a leader? */
    const detached = (p: Pt) =>
      anchor.path ? distToPath(p, anchor.path) > touch : dist(p, anchor.at) > 1.2 * min;
    const cost = (p: Pt) => {
      const onOther = nearOther(p);
      const roomy = 1.3 * min;
      const near = clearance(p, placed);
      return (
        dist(p, anchor.at) +
        // keep to its own stroke, touching it so no leader line is needed
        2 * Math.min(distToPath(p, anchor.path), min) +
        (detached(p) ? min : 0) +
        // never on another colour's stroke: worse than any clear spot, the deeper the worse
        (onOther < offStroke ? 6 * min + 4 * min * (1 - onOther / offStroke) : 0) +
        // a leader over another stroke reads as part of it
        (leaderCrosses(p) ? 2 * min : 0) +
        // some air from the other numbers, not just apart
        (near < roomy ? roomy - near : 0) +
        (clearance(p, later) < min ? 3 * min : 0)
      );
    };
    let spot: Pt | null = null;
    let best = Infinity;
    for (const p of candidates) {
      if (!free(p)) continue;
      const c = cost(p);
      if (c < best) [spot, best] = [p, c];
    }
    // nowhere free (a crowded corner): the spot furthest from the others
    spot ??= candidates.reduce<Pt>(
      (far, p) => (clearance(p, placed) > clearance(far, placed) ? p : far),
      home
    );
    placed.push(spot);
    return { at: spot, moved: true, leader: detached(spot) };
  });
}
