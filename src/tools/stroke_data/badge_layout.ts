/**
 * Where the stroke-order numbers go so no two overlap. Each number wants to sit on its stroke's
 * start; when an earlier number already sits there (two strokes starting at one point, like the
 * crossing of Devanagari ऋ), the later one steps out of the way: back along the way its stroke
 * comes from, so it covers neither the other number nor its own stroke's start, else round the
 * point. Pure, so the stroke-order sheet, the editor and agent canvases and the agent's images
 * all lay numbers out the same way.
 */

export type Pt = readonly [number, number];

export type BadgeAnchor = {
  /** Where the number wants to sit (a stroke's start) */
  at: Pt;
  /** Which way the stroke leaves `at`, for stepping away from it; null for a dot */
  heading: Pt | null;
};

export type BadgeBounds = readonly [number, number, number, number];

export type PlacedBadge = {
  at: Pt;
  /** Moved off its anchor: draw a leader from the anchor so the number still points at it */
  moved: boolean;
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

/** Anchors for strokes: their starts, heading the way they are written. */
export const strokeAnchors = (strokes: readonly (readonly Pt[])[]): BadgeAnchor[] =>
  strokes.map((points) => ({ at: points[0] ?? [0, 0], heading: strokeHeading(points) }));

const ANGLE_STEPS = [0, 30, -30, 60, -60, 90, -90, 120, -120, 150, -150, 180];
const RING_STEPS = [1, 1.5, 2, 2.6, 3.3];

/**
 * Place badges of radius `r` so that no two come closer than `2r + gap` (centre to centre).
 * Earlier badges keep their anchor; a later one that would overlap moves to the nearest free spot
 * round its anchor, trying first the way its stroke comes from. Free spots also keep off the
 * anchors of later badges, so moving one does not push the next off its stroke's start too.
 * `bounds` [x0, y0, x1, y1] keeps badges inside the view.
 */
export function placeBadges(
  anchors: readonly BadgeAnchor[],
  { r, gap = 2, bounds }: { r: number; gap?: number; bounds?: BadgeBounds }
): PlacedBadge[] {
  const min = 2 * r + gap;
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
    others.reduce((m, q) => Math.min(m, Math.hypot(p[0] - q[0], p[1] - q[1])), Infinity);

  return anchors.map((anchor, i) => {
    const later = anchors.slice(i + 1).map((a) => a.at);
    const home = clampIn(anchor.at);
    if (clearance(home, placed) >= min) {
      placed.push(home);
      return { at: home, moved: home[0] !== anchor.at[0] || home[1] !== anchor.at[1] };
    }
    // back the way the stroke comes from; straight up for a dot (or a stroke without length)
    const [hx, hy] = anchor.heading ?? [0, 1];
    const base = Math.atan2(-hy, -hx);
    const candidates: Pt[] = RING_STEPS.flatMap((ring) =>
      ANGLE_STEPS.map((deg): Pt => {
        const a = base + (deg * Math.PI) / 180;
        return [anchor.at[0] + Math.cos(a) * min * ring, anchor.at[1] + Math.sin(a) * min * ring];
      })
    ).filter(inside);
    const free = (p: Pt) => clearance(p, placed) >= min;
    const spot =
      candidates.find((p) => free(p) && clearance(p, later) >= min) ??
      candidates.find(free) ??
      // nowhere free (a crowded corner): the spot furthest from the others
      candidates.reduce<Pt>(
        (best, p) => (clearance(p, placed) > clearance(best, placed) ? p : best),
        home
      );
    placed.push(spot);
    return { at: spot, moved: true };
  });
}
