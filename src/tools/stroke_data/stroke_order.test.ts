import { describe, expect, it } from 'vitest';
import { DEFAULT_STROKE_COLOR } from './stroke_colors';
import {
  applyStrokeOrder,
  concatGestures,
  isIdentityOrder,
  normalizePieces,
  reversePieces,
  sliceGesture,
  splitPieces,
  wholePiece,
  type StrokeOrderEntry,
  type StrokePiece
} from './stroke_order';
import type { Gesture } from './types';

type Pt = [number, number];

const line = (a: Pt, b: Pt, n = 10): Pt[] =>
  Array.from({ length: n + 1 }, (_, i) => [
    a[0] + ((b[0] - a[0]) * i) / n,
    a[1] + ((b[1] - a[1]) * i) / n
  ]);

const stroke = (index: number, points: Pt[], extra: Partial<Gesture> = {}): Gesture => ({
  index,
  points,
  width: 12,
  color: DEFAULT_STROKE_COLOR,
  duration: 600,
  anim_fn: 'linear',
  simulate_pressure: false,
  ...extra
});

const timed = (index: number, points: Pt[]) =>
  stroke(index, points, {
    timings: points.map((_, i) => i * 10),
    pressures: points.map((_, i) => i / 100)
  });

const whole = (gestures: Gesture[]): StrokeOrderEntry[] =>
  gestures.map((g, i) => ({ pieces: [wholePiece(i + 1, g.points.length)] }));

describe('applyStrokeOrder', () => {
  const bar = timed(0, line([100, 100], [200, 100]));
  const stem = timed(1, line([200, 104], [200, 200]));

  it('keeps whole strokes as they are and reorders them', () => {
    const next = applyStrokeOrder([bar, stem], [...whole([bar, stem])].reverse())!;
    expect(next.map((g) => g.points[0])).toEqual([stem.points[0], bar.points[0]]);
    expect(next.map((g) => g.index)).toEqual([0, 1]);
    expect(next[1]!.points).toBe(bar.points);
  });

  it('reverses a piece with its capture data', () => {
    const [reversed] = applyStrokeOrder(
      [bar],
      [{ pieces: [{ ...wholePiece(1, 11), reversed: true }] }]
    )!;
    expect(reversed!.points[0]).toEqual([200, 100]);
    expect(reversed!.timings).toEqual([...bar.timings!].reverse().map((t) => 100 - t));
    expect(reversed!.pressures![0]).toBe(0.1);
  });

  it('splits a stroke into halves that share the cut point', () => {
    const [head, tail] = splitPieces([wholePiece(1, 11)], 4)!;
    const [a, b] = applyStrokeOrder([bar], [{ pieces: head }, { pieces: tail }])!;
    expect(a!.points).toEqual(bar.points.slice(0, 5));
    expect(b!.points).toEqual(bar.points.slice(4));
    // capture timings count from each half's own start
    expect(b!.timings![0]).toBe(0);
    expect(b!.pressures).toEqual(bar.pressures!.slice(4));
  });

  it('joins a split again into the stroke it was', () => {
    const [head, tail] = splitPieces([wholePiece(1, 11)], 4)!;
    const [joined] = applyStrokeOrder([bar], [{ pieces: [...head, ...tail] }])!;
    expect(joined!.points).toEqual(bar.points);
    expect(joined!.pressures).toEqual(bar.pressures);
  });

  it('joins strokes whose ends meet, the second drawn on after the first', () => {
    const [joined] = applyStrokeOrder(
      [bar, stem],
      [{ pieces: [wholePiece(1, 11), wholePiece(2, 11)] }]
    )!;
    expect(joined!.points).toHaveLength(22);
    expect(joined!.points.at(-1)).toEqual([200, 200]);
    expect(joined!.timings![11]).toBeGreaterThan(joined!.timings![10]!);
    expect(joined!.width).toBe(bar.width);
  });

  it('refuses joins whose ends are far apart, overlaps and pieces outside a stroke', () => {
    const far = timed(1, line([300, 300], [350, 300]));
    expect(
      applyStrokeOrder([bar, far], [{ pieces: [wholePiece(1, 11), wholePiece(2, 11)] }])
    ).toBeNull();
    // the same points twice
    expect(applyStrokeOrder([bar], [...whole([bar]), ...whole([bar])])).toBeNull();
    expect(
      applyStrokeOrder(
        [bar],
        [
          { pieces: [{ from: 1, range: [0, 6], reversed: false }] },
          { pieces: [{ from: 1, range: [5, 10], reversed: false }] }
        ]
      )
    ).toBeNull();
    expect(
      applyStrokeOrder([bar], [{ pieces: [{ from: 1, range: [0, 11], reversed: false }] }])
    ).toBeNull();
    expect(applyStrokeOrder([bar], [{ pieces: [wholePiece(2, 11)] }])).toBeNull();
    expect(applyStrokeOrder([bar], [])).toBeNull();
  });
});

describe('splitPieces', () => {
  it('cuts inside a reversed piece', () => {
    const [head, tail] = splitPieces(reversePieces([wholePiece(1, 11)]), 3)!;
    expect(head).toEqual([{ from: 1, range: [7, 10], reversed: true }]);
    expect(tail).toEqual([{ from: 1, range: [0, 7], reversed: true }]);
  });

  it('counts a shared point once', () => {
    const joined = [
      { from: 1, range: [0, 4], reversed: false },
      { from: 1, range: [4, 10], reversed: false }
    ] satisfies StrokeOrderEntry['pieces'];
    // point 6 of the joined stroke is point 6 of the stroke
    const [head] = splitPieces(joined, 6)!;
    expect(head.at(-1)).toEqual({ from: 1, range: [4, 6], reversed: false });
    expect(splitPieces(joined, 11)).toBeNull();
  });
});

describe('isIdentityOrder', () => {
  const a = stroke(0, line([0, 0], [10, 0]));
  const b = stroke(1, line([0, 10], [10, 10]));

  it('is the drawn strokes whole, in place, unreversed', () => {
    expect(isIdentityOrder([a, b], whole([a, b]))).toBe(true);
    expect(isIdentityOrder([a, b], [...whole([a, b])].reverse())).toBe(false);
    expect(
      isIdentityOrder([a, b], [{ pieces: reversePieces([wholePiece(1, 11)]) }, ...whole([b])])
    ).toBe(false);
    expect(isIdentityOrder([a], [{ pieces: [{ from: 1, range: [0, 5], reversed: false }] }])).toBe(
      false
    );
  });
});

describe('sliceGesture and concatGestures', () => {
  it('drops capture data either stroke lacks', () => {
    const a = timed(0, line([0, 0], [10, 0]));
    const b = stroke(1, line([10, 0], [20, 0]));
    const joined = concatGestures(a, b);
    expect(joined.timings).toBeUndefined();
    expect(joined.pressures).toBeUndefined();
    expect(sliceGesture(a, 0, a.points.length - 1)).toBe(a);
  });
});

describe('review edge cases', () => {
  const pts = line([100, 100], [300, 100], 29);
  const g = stroke(0, pts, {
    timings: pts.map((_, i) => i * 10),
    pressures: pts.map(() => 0.5)
  });
  const rejoined = [
    { from: 1, range: [0, 10], reversed: false },
    { from: 1, range: [10, 29], reversed: false }
  ] satisfies StrokeOrderEntry['pieces'];

  it('reads a split joined back as the whole stroke, timings included', () => {
    expect(normalizePieces(rejoined)).toEqual([wholePiece(1, 30)]);
    expect(normalizePieces(reversePieces(rejoined))).toEqual(reversePieces([wholePiece(1, 30)]));
    expect(isIdentityOrder([g], [{ pieces: rejoined }])).toBe(true);
    expect(applyStrokeOrder([g], [{ pieces: rejoined }])![0]!.timings).toEqual(g.timings);
  });

  it('treats a lone point as having no direction', () => {
    const dot = stroke(0, [[50, 50]]);
    expect(isIdentityOrder([dot], [{ pieces: [{ from: 1, range: [0, 0], reversed: true }] }])).toBe(
      true
    );
  });

  it('refuses a point used more than twice', () => {
    const dot: StrokePiece = { from: 1, range: [5, 5], reversed: false };
    const dots = Array.from({ length: 3 }, () => ({ pieces: [dot] }));
    expect(applyStrokeOrder([g], dots)).toBeNull();
    // a whole stroke plus one of its points again
    expect(
      applyStrokeOrder(
        [g],
        [
          { pieces: [{ from: 1, range: [0, 0], reversed: false }] },
          { pieces: [{ from: 1, range: [0, 29], reversed: false }] },
          { pieces: [{ from: 1, range: [0, 0], reversed: false }] }
        ]
      )
    ).toBeNull();
    // the two halves of a split, saved apart, share their cut point
    const [head, tail] = splitPieces([wholePiece(1, 30)], 10)!;
    expect(applyStrokeOrder([g], [{ pieces: head }, { pieces: tail }])).toHaveLength(2);
  });
});
