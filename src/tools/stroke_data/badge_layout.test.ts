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

  it('moves a later badge off an earlier one along its own stroke, off the others', () => {
    // ऋ: stroke 2 heads down-left and stroke 4 right from one crossing, a vertical stroke 3
    // through it
    const strokes: Pt[][] = [
      [
        [150, 160],
        [110, 200]
      ],
      [
        [150, 100],
        [150, 260]
      ],
      [
        [150, 160],
        [230, 160]
      ]
    ];
    const placed = placeBadges(strokeAnchors(strokes), { r: 14, gap: 3 });
    expect(placed[0]).toEqual({ at: [150, 160], moved: false, leader: false });
    const moved = placed[2]!;
    expect(moved.moved).toBe(true);
    expect(dist(placed[0]!.at, moved.at)).toBeGreaterThanOrEqual(31 - 1e-9);
    // on its own (horizontal) stroke, clear of the vertical one
    expect(moved.at[1]).toBeCloseTo(160);
    expect(Math.abs(moved.at[0] - 150)).toBeGreaterThanOrEqual(21);
  });

  it('steps beside a stroke too short to move along, off the other strokes', () => {
    const strokes: Pt[][] = [
      [
        [200, 200],
        [200, 300]
      ],
      [
        [200, 200],
        [210, 200]
      ]
    ];
    const [first, second] = placeBadges(strokeAnchors(strokes), { r: 10, gap: 2 });
    expect(first!.moved).toBe(false);
    // off the vertical stroke (x = 200, y 200..300), by more than a badge radius
    const offVertical =
      second!.at[1] < 200 ? dist(second!.at, [200, 200]) : Math.abs(second!.at[0] - 200);
    expect(offVertical).toBeGreaterThanOrEqual(15 - 1e-9);
  });

  it('keeps badges apart even with many strokes from one point', () => {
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
    expect(placed[2]).toEqual({ at: [70, 100], moved: false, leader: false });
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

  it('keeps numbers off obstacles such as dots', () => {
    // two strokes from one point, a dot right where the second would step along its stroke
    const placed = placeBadges(
      strokeAnchors([
        [
          [100, 100],
          [100, 200]
        ],
        [
          [100, 100],
          [200, 100]
        ]
      ]),
      { r: 14, gap: 2, obstacles: [{ at: [135, 100], r: 9 }] }
    );
    expect(dist(placed[1]!.at, [135, 100])).toBeGreaterThanOrEqual(25 - 1e-9);
    expect(dist(placed[0]!.at, placed[1]!.at)).toBeGreaterThanOrEqual(30 - 1e-9);
  });

  it('gives a stroke without points no room', () => {
    const placed = placeBadges(
      strokeAnchors([
        [],
        [
          [14, 14],
          [80, 14]
        ]
      ]),
      { r: 14, gap: 2, bounds: [0, 0, 400, 400] }
    );
    expect(placed[1]).toEqual({ at: [14, 14], moved: false, leader: false });
  });
});
