import { describe, expect, it } from 'vitest';
import { DEFAULT_STROKE_COLOR } from '~/tools/stroke_data/stroke_colors';
import type { Gesture } from '~/tools/stroke_data/types';
import {
  deleteGestureAt,
  moveGesture,
  pinnedCanvasPaths,
  reindexGestures,
  remapAfterDelete,
  remapAfterMove,
  remapPositions,
  reverseGestureAt,
  reverseGesturePoints,
  samePositions
} from './gesture_order';

const gesture = (index: number, points: Gesture['points'] = [[index, 0]]): Gesture => ({
  index,
  points,
  width: 12,
  color: DEFAULT_STROKE_COLOR,
  duration: 600,
  anim_fn: 'linear',
  simulate_pressure: false
});

/** Strokes tagged by their first x, so a test can follow each one through an edit. */
const strokes = (count: number) => Array.from({ length: count }, (_, i) => gesture(i));
const tags = (gestures: Gesture[]) => gestures.map((g) => g.points[0]![0]);
const indices = (gestures: Gesture[]) => gestures.map((g) => g.index);

describe('reindexGestures', () => {
  it('numbers by position and keeps untouched gestures as they are', () => {
    const [a, b, c] = strokes(3);
    const next = reindexGestures([a!, c!, b!]);
    expect(indices(next)).toEqual([0, 1, 2]);
    expect(next[0]).toBe(a);
    expect(next[1]).not.toBe(c);
    expect(next[1]!.points).toBe(c!.points);
  });
});

describe('moveGesture', () => {
  it('moves a stroke down and re-indexes', () => {
    const next = moveGesture(strokes(4), 0, 2);
    expect(tags(next)).toEqual([1, 2, 0, 3]);
    expect(indices(next)).toEqual([0, 1, 2, 3]);
  });

  it('moves a stroke up and re-indexes', () => {
    const next = moveGesture(strokes(4), 3, 1);
    expect(tags(next)).toEqual([0, 3, 1, 2]);
    expect(indices(next)).toEqual([0, 1, 2, 3]);
  });

  it('returns the same array when nothing moves', () => {
    const list = strokes(3);
    expect(moveGesture(list, 1, 1)).toBe(list);
    expect(moveGesture(list, -1, 1)).toBe(list);
    expect(moveGesture(list, 0, 3)).toBe(list);
  });

  it('agrees with remapAfterMove for every position', () => {
    for (const [from, to] of [
      [0, 3],
      [3, 0],
      [1, 2],
      [2, 1]
    ] as const) {
      const before = strokes(4);
      const after = moveGesture(before, from, to);
      for (let p = 0; p < 4; p++) {
        expect(tags(after)[remapAfterMove(p, from, to)]).toBe(tags(before)[p]);
      }
    }
  });
});

describe('reverseGesturePoints', () => {
  it('reverses points, pressures and re-bases timings on the new start', () => {
    const g: Gesture = {
      ...gesture(0, [
        [0, 0],
        [10, 0],
        [30, 0]
      ]),
      timings: [0, 40, 100],
      pressures: [0.2, 0.5, 0.9]
    };
    const r = reverseGesturePoints(g);
    expect(r.points).toEqual([
      [30, 0],
      [10, 0],
      [0, 0]
    ]);
    expect(r.timings).toEqual([0, 60, 100]);
    expect(r.pressures).toEqual([0.9, 0.5, 0.2]);
    // the original is untouched
    expect(g.points[0]).toEqual([0, 0]);
  });

  it('leaves absent capture metadata absent', () => {
    const r = reverseGesturePoints(
      gesture(0, [
        [0, 0],
        [5, 5]
      ])
    );
    expect(r.timings).toBeUndefined();
    expect(r.pressures).toBeUndefined();
  });
});

describe('reverseGestureAt', () => {
  it('reverses only that stroke', () => {
    const list = [
      gesture(0, [
        [0, 0],
        [1, 1]
      ]),
      gesture(1, [
        [5, 5],
        [9, 9]
      ])
    ];
    const next = reverseGestureAt(list, 1);
    expect(next[0]).toBe(list[0]);
    expect(next[1]!.points).toEqual([
      [9, 9],
      [5, 5]
    ]);
    expect(next[1]!.index).toBe(1);
  });

  it('returns the same array for a stroke with fewer than two points or none there', () => {
    const list = [gesture(0, []), gesture(1, [[1, 1]])];
    expect(reverseGestureAt(list, 0)).toBe(list);
    expect(reverseGestureAt(list, 1)).toBe(list);
    expect(reverseGestureAt(list, 5)).toBe(list);
  });
});

describe('deleteGestureAt', () => {
  it('removes the stroke and re-indexes the rest', () => {
    const next = deleteGestureAt(strokes(4), 1);
    expect(tags(next)).toEqual([0, 2, 3]);
    expect(indices(next)).toEqual([0, 1, 2]);
  });

  it('returns the same array when there is no such stroke', () => {
    const list = strokes(2);
    expect(deleteGestureAt(list, 2)).toBe(list);
  });

  it('agrees with remapAfterDelete', () => {
    expect(remapAfterDelete(1, 1)).toBeNull();
    expect(remapAfterDelete(0, 1)).toBe(0);
    expect(remapAfterDelete(3, 1)).toBe(2);
  });
});

describe('remapPositions', () => {
  it('carries pinned strokes through a move', () => {
    expect([...remapPositions(new Set([0, 3]), (p) => remapAfterMove(p, 0, 2))].sort()).toEqual([
      2, 3
    ]);
  });

  it('drops the deleted stroke', () => {
    expect([...remapPositions(new Set([0, 1, 2]), (p) => remapAfterDelete(p, 1))]).toEqual([0, 1]);
  });

  it('compares sets', () => {
    expect(samePositions(new Set([1, 2]), new Set([2, 1]))).toBe(true);
    expect(samePositions(new Set([1]), new Set([2]))).toBe(false);
  });
});

describe('pinnedCanvasPaths', () => {
  it('keeps only the pinned strokes', () => {
    const paths = pinnedCanvasPaths(strokes(3), new Set([2]));
    expect(paths.map((p) => p.index)).toEqual([2]);
    expect(paths[0]).not.toHaveProperty('reveal');
  });
});
