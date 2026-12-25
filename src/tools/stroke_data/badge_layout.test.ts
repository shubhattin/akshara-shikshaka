import { describe, expect, it } from 'vitest';
import { placeBadges, strokeAnchors, strokeHeading, type Pt } from './badge_layout';

const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);

const minGap = (placed: { at: Pt }[]) => {
  let m = Infinity;
  for (let i = 0; i < placed.length; i++)
    for (let j = i + 1; j < placed.length; j++) m = Math.min(m, dist(placed[i]!.at, placed[j]!.at));
  return m;
};

describe('badge layout', () => {
  it('keeps badges that do not overlap on their stroke starts', () => {
    const placed = placeBadges(
      strokeAnchors([
        [
          [50, 50],
          [100, 50]
        ],
        [
          [200, 200],
          [200, 260]
        ]
      ]),
      { r: 14 }
    );
    expect(placed.map((b) => b.at)).toEqual([
      [50, 50],
      [200, 200]
    ]);
    expect(placed.every((b) => !b.moved)).toBe(true);
  });

  it('moves a later badge off an earlier one at the same start, back along its stroke', () => {
    // ऋ: stroke 2 and stroke 4 start at the same crossing
    const placed = placeBadges(
      strokeAnchors([
        [
          [150, 160],
          [120, 200]
        ],
        [
          [150, 160],
          [210, 160]
        ]
      ]),
      { r: 14, gap: 3 }
    );
    expect(placed[0]).toEqual({ at: [150, 160], moved: false });
    expect(placed[1]!.moved).toBe(true);
    expect(dist(placed[0]!.at, placed[1]!.at)).toBeGreaterThanOrEqual(31 - 1e-9);
    // stroke 2 heads right: its badge steps left, off the stroke
    expect(placed[1]!.at[0]).toBeLessThan(150);
  });

  it('never lets any two badges overlap, even many at one point', () => {
    const anchors = strokeAnchors(
      Array.from({ length: 7 }, (_, i): Pt[] => [
        [200, 200],
        [200 + Math.cos(i) * 50, 200 + Math.sin(i) * 50]
      ])
    );
    const placed = placeBadges(anchors, { r: 13, gap: 2 });
    expect(minGap(placed)).toBeGreaterThanOrEqual(28 - 1e-9);
  });

  it('keeps moved badges inside the bounds', () => {
    const placed = placeBadges(
      strokeAnchors([
        [
          [10, 10],
          [60, 10]
        ],
        [
          [10, 10],
          [10, 60]
        ],
        [
          [12, 12],
          [60, 60]
        ]
      ]),
      { r: 9, gap: 2, bounds: [0, 0, 400, 400] }
    );
    for (const { at } of placed) {
      expect(at[0]).toBeGreaterThanOrEqual(9);
      expect(at[1]).toBeGreaterThanOrEqual(9);
    }
    expect(minGap(placed)).toBeGreaterThanOrEqual(20 - 1e-9);
  });

  it('does not push a badge onto the start of a later stroke', () => {
    // stroke 2 would step left from (100,100) onto stroke 3's start at (70,100)
    const placed = placeBadges(
      strokeAnchors([
        [
          [100, 100],
          [100, 150]
        ],
        [
          [100, 100],
          [150, 100]
        ],
        [
          [70, 100],
          [70, 150]
        ]
      ]),
      { r: 14, gap: 2 }
    );
    expect(placed[2]).toEqual({ at: [70, 100], moved: false });
    expect(minGap(placed)).toBeGreaterThanOrEqual(30 - 1e-9);
  });

  it('reads the heading past the first few points', () => {
    expect(
      strokeHeading([
        [0, 0],
        [1, 0],
        [0, 20]
      ])
    ).toEqual([0, 1]);
    expect(strokeHeading([[5, 5]])).toBeNull();
  });
});
