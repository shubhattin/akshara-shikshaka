import { describe, expect, it } from 'vitest';
import { waypointsSpec } from '~/agents/gesture_creator/draft_plan';
import { DEFAULT_STROKE_COLOR } from '~/tools/stroke_data/stroke_colors';
import { applyStrokeOrder, wholePiece } from '~/tools/stroke_data/stroke_order';
import type { Gesture } from '~/tools/stroke_data/types';
import {
  canJoinStrokes,
  initialStrokes,
  isUnchanged,
  joinStrokes,
  reverseStroke,
  splitStroke,
  strokeOrderOf,
  type DraftStroke
} from './draft_state';

type Pt = [number, number];

const line = (a: Pt, b: Pt, n = 20): Pt[] =>
  Array.from({ length: n + 1 }, (_, i) => [
    a[0] + ((b[0] - a[0]) * i) / n,
    a[1] + ((b[1] - a[1]) * i) / n
  ]);

const stroke = (key: string, n: number, points: Pt[], label: string): DraftStroke => ({
  key,
  spec: { path: ['N1', 'E1', 'N2'], label },
  points,
  origin: { from: [n], reversed: false },
  pieces: [wholePiece(n, points.length)]
});

describe('joinStrokes', () => {
  // क्ष: the curls start at the junction (173,168) and end at the tail; the connector starts at
  // the junction's other node (185,167), a few units away, and runs to the stem.
  const curls = stroke('s3', 3, line([173, 168], [227, 270]), 'Left curls');
  const connector = stroke('s4', 4, line([185, 167], [240, 190]), 'Middle connector');

  it('joins strokes whose ends only meet once one is reversed', () => {
    expect(canJoinStrokes(curls, connector)).toBe(true);
    const joined = joinStrokes(curls, connector);
    // the curls are drawn backwards, from the tail into the connector
    expect(joined.points[0]).toEqual([227, 270]);
    expect(joined.points.at(-1)).toEqual([240, 190]);
    expect(joined.origin).toEqual({ from: [3, 4], reversed: true });
    expect(joined.spec.label).toBe('Left curls + Middle connector');
    expect('waypoints' in joined.spec).toBe(true);
  });

  it('keeps both directions when the ends already meet', () => {
    const a = stroke('a', 1, line([100, 100], [200, 100]), 'Bar');
    const b = stroke('b', 2, line([205, 102], [205, 200]), 'Stem');
    const joined = joinStrokes(a, b);
    expect(joined.points[0]).toEqual([100, 100]);
    expect(joined.origin.reversed).toBe(false);
  });

  it('refuses strokes that never meet', () => {
    const a = stroke('a', 1, line([100, 100], [150, 100]), 'Bar');
    const b = stroke('b', 2, line([300, 300], [350, 300]), 'Dash');
    expect(canJoinStrokes(a, b)).toBe(false);
  });
});

describe('pieces: what the editor shows is what a save without the agent stores', () => {
  // a crooked raw stroke (repeated points too, as a pen held still records them)
  // each stroke starts a few units from where the one before ends, so they can be joined
  const raw = (seed: number, n: number, [x, y]: Pt): Pt[] => {
    const pts: Pt[] = [];
    for (let i = 0; i < n; i++) {
      if (i % 7 !== 3) {
        x += 3 + ((i * seed) % 4);
        y += (i % 5) - 1;
      }
      pts.push([x, y]);
    }
    return pts;
  };
  const first = raw(1, 40, [40, 60]);
  const second = raw(2, 30, [first.at(-1)![0] + 4, first.at(-1)![1] + 3]);
  const third = raw(3, 25, [second.at(-1)![0] - 2, second.at(-1)![1] + 5]);
  const sourceStrokes = [first, second, third];
  const source = {
    id: 'saved:v1',
    gesture_id: 1,
    strokes: sourceStrokes.map((points) => ({ spec: waypointsSpec(points), points })),
    issues: []
  };
  const gestures: Gesture[] = sourceStrokes.map((points, index) => ({
    index,
    points,
    width: 12,
    color: DEFAULT_STROKE_COLOR,
    duration: 600,
    anim_fn: 'linear',
    simulate_pressure: false
  }));

  /** A small deterministic random walk through splits, reversals and joins. */
  function edit(seed: number) {
    let strokes = initialStrokes(source);
    let state = seed;
    const next = (n: number) => {
      state = (state * 1103515245 + 12345) % 2 ** 31;
      return state % n;
    };
    for (let step = 0; step < 12; step++) {
      const i = next(strokes.length);
      const op = next(3);
      if (op === 0) {
        const halves = splitStroke(strokes[i]!, next(strokes[i]!.points.length));
        if (halves) strokes = [...strokes.slice(0, i), ...halves, ...strokes.slice(i + 1)];
      } else if (op === 1) {
        strokes = strokes.map((s, k) => (k === i ? reverseStroke(s) : s));
      } else if (canJoinStrokes(strokes[i], strokes[i + 1])) {
        const joined = joinStrokes(strokes[i]!, strokes[i + 1]!);
        strokes = [...strokes.slice(0, i), joined, ...strokes.slice(i + 2)];
      }
    }
    return strokes;
  }

  it.each(Array.from({ length: 60 }, (_, seed) => seed + 1))('edit %i', (seed) => {
    const strokes = edit(seed);
    const saved = applyStrokeOrder(gestures, strokeOrderOf(strokes));
    expect(saved?.map((g) => g.points)).toEqual(strokes.map((s) => s.points));
  });

  it('the walks reach joined, split and reversed multi-piece strokes', () => {
    const all = Array.from({ length: 60 }, (_, seed) => edit(seed + 1)).flat();
    expect(all.some((s) => s.pieces.length > 1)).toBe(true);
    expect(all.some((s) => s.pieces.length > 1 && s.pieces.some((p) => p.reversed))).toBe(true);
    expect(all.some((s) => s.pieces.length > 2)).toBe(true);
  });

  it('a split joined again is the stroke it was', () => {
    const [whole] = initialStrokes(source);
    const [a, b] = splitStroke(whole!, 20)!;
    expect(canJoinStrokes(a, b)).toBe(true);
    const joined = joinStrokes(a!, b!);
    expect(joined.points).toEqual(whole!.points);
    expect(applyStrokeOrder(gestures, strokeOrderOf([joined]))?.[0]?.points).toEqual(whole!.points);
    // nothing to save: the stroke is as it was
    const [, rest2, rest3] = initialStrokes(source);
    expect(isUnchanged([joined, rest2!, rest3!], source)).toBe(true);
  });
});
