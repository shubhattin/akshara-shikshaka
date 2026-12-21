import { describe, expect, it } from 'vitest';
import { scoreGesture, scoreGlyphStroke } from './gesture_scoring';
import type { GesturePoints } from './types';

// Deterministic pseudo-random jitter so results don't flake
const seeded = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31;
  return seed / 2 ** 31 - 0.5;
};

const line = (x0: number, y0: number, x1: number, y1: number, n = 40): GesturePoints[] =>
  Array.from({ length: n }, (_, i) => [
    x0 + ((x1 - x0) * i) / (n - 1),
    y0 + ((y1 - y0) * i) / (n - 1)
  ]);

const arc = (
  cx: number,
  cy: number,
  r: number,
  from: number,
  to: number,
  n = 60
): GesturePoints[] =>
  Array.from({ length: n }, (_, i) => {
    const a = from + ((to - from) * i) / (n - 1);
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  });

const jitter = (pts: GesturePoints[], amount = 3, seed = 1): GesturePoints[] => {
  const rand = seeded(seed);
  return pts.map(([x, y]) => [x + rand() * amount, y + rand() * amount]);
};

const reversed = (pts: GesturePoints[]) => [...pts].reverse();

const shift = (pts: GesturePoints[], dx: number, dy: number): GesturePoints[] =>
  pts.map(([x, y]) => [x + dx, y + dy]);

/** Rotate (and optionally scale) about the centroid */
const rotate = (pts: GesturePoints[], degrees: number, scale = 1): GesturePoints[] => {
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const a = (degrees * Math.PI) / 180;
  return pts.map(([x, y]) => {
    const dx = (x - cx) * scale;
    const dy = (y - cy) * scale;
    return [cx + dx * Math.cos(a) - dy * Math.sin(a), cy + dx * Math.sin(a) + dy * Math.cos(a)];
  });
};

// A Devanagari-like glyph: bowl, danda, shirorekha, then an anusvara dot
const BOWL = arc(170, 220, 60, -Math.PI / 2, Math.PI);
const DANDA = line(260, 110, 260, 320);
const SHIROREKHA = line(90, 110, 300, 110);
const BINDU = line(262, 70, 264, 72, 4);
const GLYPH = [BOWL, DANDA, SHIROREKHA, BINDU];

const glyphScore = (user: GesturePoints[], index: number) => scoreGlyphStroke(user, GLYPH, index);

describe('scoreGlyphStroke — correct drawings pass', () => {
  it('accepts a wobbly trace of each stroke', () => {
    expect(glyphScore(jitter(BOWL), 0).passed).toBe(true);
    expect(glyphScore(jitter(DANDA), 1).passed).toBe(true);
    expect(glyphScore(jitter(SHIROREKHA), 2).passed).toBe(true);
  });

  it('accepts natural slant, size change and a small offset', () => {
    expect(glyphScore(rotate(jitter(BOWL), 10, 1.15), 0).passed).toBe(true);
    expect(glyphScore(shift(jitter(DANDA), 12, -8), 1).passed).toBe(true);
    expect(glyphScore(rotate(jitter(SHIROREKHA), -6, 0.9), 2).passed).toBe(true);
  });

  it('accepts a shirorekha drawn past its end', () => {
    expect(glyphScore(jitter(line(90, 110, 390, 104)), 2).passed).toBe(true);
  });

  it('accepts sparse points from a fast stroke', () => {
    expect(
      glyphScore(
        BOWL.filter((_, i) => i % 8 === 0 || i === BOWL.length - 1),
        0
      ).passed
    ).toBe(true);
  });

  it('accepts a tap or a tiny scribble for a dot', () => {
    expect(glyphScore([[265, 73]], 3).passed).toBe(true);
    expect(glyphScore(arc(263, 71, 4, 0, 2 * Math.PI, 12), 3).passed).toBe(true);
  });

  it('accepts a loop started at a different point on it', () => {
    const loop = arc(200, 200, 50, 0, 2 * Math.PI);
    const user = arc(200, 200, 50, Math.PI / 2, Math.PI / 2 + 2 * Math.PI);
    expect(scoreGesture(jitter(user), loop, { glyphSize: 200 }).passed).toBe(true);
  });
});

describe('scoreGlyphStroke — wrong drawings fail', () => {
  it('rejects a stroke drawn backwards', () => {
    const r = glyphScore(jitter(reversed(SHIROREKHA)), 2);
    expect(r.passed).toBe(false);
    expect(r.issue).toBe('backwards');
    expect(glyphScore(jitter(reversed(BOWL)), 0).issue).toBe('backwards');
  });

  it('rejects a loop drawn the other way round', () => {
    const loop = arc(200, 200, 50, 0, 2 * Math.PI);
    const r = scoreGesture(arc(200, 200, 50, 0, -2 * Math.PI), loop, { glyphSize: 200 });
    expect(r.passed).toBe(false);
    expect(r.issue).toBe('backwards');
  });

  it('rejects a vertical line where a horizontal one is expected', () => {
    expect(glyphScore(rotate(jitter(SHIROREKHA), 90), 2).passed).toBe(false);
  });

  it('rejects a rotated or flipped curve', () => {
    expect(glyphScore(rotate(jitter(BOWL), 180), 0).passed).toBe(false);
    expect(glyphScore(rotate(jitter(BOWL), 90), 0).passed).toBe(false);
  });

  it('rejects the right shape in the wrong place', () => {
    const r = glyphScore(shift(SHIROREKHA, 0, 180), 2);
    expect(r.passed).toBe(false);
    expect(r.issue).toBe('misplaced');
  });

  it('rejects a shrunken copy drawn elsewhere', () => {
    expect(glyphScore(rotate(shift(BOWL, -60, 120), 0, 0.5), 0).passed).toBe(false);
  });

  it('rejects a half-drawn stroke', () => {
    const r = glyphScore(DANDA.slice(0, DANDA.length / 2), 1);
    expect(r.passed).toBe(false);
    expect(r.issue).toBe('incomplete');
  });

  it('rejects a scribble', () => {
    const rand = seeded(7);
    const scribble: GesturePoints[] = Array.from({ length: 60 }, () => [
      170 + rand() * 160,
      220 + rand() * 160
    ]);
    expect(glyphScore(scribble, 0).passed).toBe(false);
  });

  it('rejects a dot far from where it belongs', () => {
    expect(glyphScore([[150, 70]], 3).passed).toBe(false);
  });

  it('rejects a tap for a stroke that is not a dot', () => {
    expect(glyphScore([[260, 200]], 1).passed).toBe(false);
  });

  it('points out when a later stroke was drawn instead', () => {
    const r = glyphScore(jitter(SHIROREKHA), 1);
    expect(r.passed).toBe(false);
    expect(r.issue).toBe('wrong_stroke');
    expect(r.matchedStrokeIndex).toBe(2);
  });
});

describe('scoreGesture — edge cases', () => {
  it('handles empty and non-finite input without throwing', () => {
    expect(scoreGesture([], DANDA).passed).toBe(false);
    expect(scoreGesture(DANDA, []).passed).toBe(false);
    const withNaN: GesturePoints[] = [...DANDA.slice(0, 20), [Number.NaN, 5], ...DANDA.slice(20)];
    expect(scoreGesture(withNaN, DANDA).passed).toBe(true);
  });

  it('scores a perfect trace at 1', () => {
    expect(scoreGesture(BOWL, BOWL, { glyphSize: 230 }).score).toBeCloseTo(1, 5);
  });
});

const deg = (d: number) => (d * Math.PI) / 180;

describe('scoreGlyphStroke — retracing earlier strokes', () => {
  // Kannada/Telugu-like: a top bar, then a talakattu that runs back along the bar and hooks up
  const BAR = line(100, 150, 300, 150);
  const TICK_RETRACE = line(120, 150, 240, 150, 50);
  const TICK_HOOK = line(240, 150, 255, 40, 40);
  const TICK = [...TICK_RETRACE, ...TICK_HOOK.slice(1)];
  const TICK_GLYPH = [BAR, TICK];
  const tick = (user: GesturePoints[]) => scoreGlyphStroke(user, TICK_GLYPH, 1);

  // రి-like: a circle, then a hook over it that closes by running back along the circle's top
  const CIRCLE = arc(200, 250, 80, deg(90), deg(450), 120);
  const HOOK_NEW = arc(200, 177.5, 34, Math.PI, 2 * Math.PI);
  const HOOK_RETRACE = arc(200, 250, 80, deg(-65), deg(-115), 25);
  const HOOK = [...HOOK_NEW, ...HOOK_RETRACE.slice(1)];
  const RI = [CIRCLE, HOOK];
  const ri = (user: GesturePoints[]) => scoreGlyphStroke(user, RI, 1);

  it('accepts the stroke with the retrace drawn, skipped or half drawn', () => {
    expect(tick(jitter(TICK)).passed).toBe(true);
    expect(tick(jitter(TICK_HOOK)).passed).toBe(true);
    expect(tick(jitter([...line(180, 150, 240, 150, 25), ...TICK_HOOK.slice(1)])).passed).toBe(
      true
    );
  });

  it('accepts a hook that closes over old ink drawn open or closed (రి)', () => {
    expect(ri(jitter(HOOK)).passed).toBe(true);
    expect(ri(jitter(HOOK_NEW)).passed).toBe(true);
  });

  it('accepts running further along old ink than the reference does', () => {
    expect(tick(jitter([...line(100, 150, 240, 150, 60), ...TICK_HOOK.slice(1)])).passed).toBe(
      true
    );
  });

  it('only allows skipping ink that is already on the canvas', () => {
    expect(scoreGesture(jitter(TICK_HOOK), TICK, { glyphSize: 200 }).passed).toBe(false);
  });

  it('rejects drawing only the retraced part', () => {
    expect(tick(jitter(TICK_RETRACE)).passed).toBe(false);
  });

  it('rejects skipping the retrace and part of the new ink', () => {
    expect(tick(jitter(line(240, 150, 248, 95, 20))).passed).toBe(false);
  });

  it('rejects redrawing an earlier stroke', () => {
    expect(tick(jitter(BAR)).passed).toBe(false);
    expect(ri(jitter(CIRCLE)).passed).toBe(false);
  });
});

/** Straight segments through the given corners */
const polyline = (...corners: GesturePoints[]): GesturePoints[] =>
  corners
    .slice(1)
    .flatMap((p, i) => line(corners[i][0], corners[i][1], p[0], p[1], 20).slice(i === 0 ? 0 : 1));

describe('scoreGesture — fast, sparsely sampled strokes', () => {
  it('accepts a quick line that only left a few points', () => {
    const quick: GesturePoints[] = [
      [90, 110],
      [195, 110],
      [300, 110]
    ];
    expect(scoreGesture(quick, SHIROREKHA, { glyphSize: 230 }).passed).toBe(true);
  });

  it('keeps a sparse corner instead of shrinking the stroke', () => {
    const corner = polyline([100, 100], [100, 250], [220, 250]);
    const quick: GesturePoints[] = [
      [100, 100],
      [100, 175],
      [100, 250],
      [220, 250]
    ];
    expect(scoreGesture(quick, corner, { glyphSize: 230 }).passed).toBe(true);
  });
});

describe('scoreGesture — option and input guards', () => {
  const finiteScore = (r: { score: number }) =>
    Number.isFinite(r.score) && r.score >= 0 && r.score <= 1;

  it('never returns NaN for odd glyph sizes or tolerances', () => {
    for (const glyphSize of [Number.NaN, Infinity, 0, -10]) {
      const r = scoreGesture(DANDA, DANDA, { glyphSize });
      expect(finiteScore(r), `glyphSize ${glyphSize}`).toBe(true);
      expect(r.passed).toBe(true);
    }
    for (const minTolerance of [Number.NaN, Infinity, 0, -5]) {
      expect(finiteScore(scoreGesture(DANDA, DANDA, { minTolerance })), `${minTolerance}`).toBe(
        true
      );
    }
    const flat: GesturePoints[] = [
      [100, 100],
      [100, 100]
    ];
    expect(finiteScore(scoreGesture(flat, flat, { glyphSize: 0, minTolerance: 0 }))).toBe(true);
    const huge: GesturePoints[] = [
      [1e200, 1e200],
      [1e200, 2e200]
    ];
    expect(finiteScore(scoreGesture(huge, DANDA))).toBe(true);
    expect(
      finiteScore(
        scoreGesture(DANDA, DANDA, {
          priorStrokes: [
            [
              [Number.NaN, 0],
              [Infinity, 10]
            ]
          ]
        })
      )
    ).toBe(true);
  });

  it('does not turn a real stroke into a dot when the tolerance is huge', () => {
    expect(scoreGesture([[195, 110]], SHIROREKHA, { minTolerance: 200 }).passed).toBe(false);
  });
});

describe('scoreGlyphStroke — look-alike strokes near each other', () => {
  // ఊ-like: a body, then two short ticks side by side — the glyph's placement slack is wider
  // than the gap between them
  const BODY = arc(160, 230, 80, Math.PI, 2.2 * Math.PI, 80);
  const TICK_A = line(160, 145, 160, 170, 20);
  const TICK_B = line(192, 147, 192, 174, 20);
  const TICKS = [BODY, TICK_A, TICK_B];

  it('accepts each tick in its own place', () => {
    expect(scoreGlyphStroke(jitter(TICK_A, 2), TICKS, 1).passed).toBe(true);
    expect(scoreGlyphStroke(jitter(TICK_B, 2), TICKS, 2).passed).toBe(true);
  });

  it('rejects the next tick drawn first, naming it', () => {
    const r = scoreGlyphStroke(jitter(TICK_B, 2), TICKS, 1);
    expect(r.passed).toBe(false);
    expect(r.issue).toBe('wrong_stroke');
    expect(r.matchedStrokeIndex).toBe(2);
  });

  it('rejects redrawing the tick already on the canvas', () => {
    const r = scoreGlyphStroke(jitter(TICK_A, 2), TICKS, 2);
    expect(r.passed).toBe(false);
    expect(r.issue).toBe('wrong_stroke');
    // Already drawn, so there is no "draw stroke N first" to point at
    expect(r.matchedStrokeIndex).toBeUndefined();
  });
});

describe('scoreGlyphStroke — crossing or running along earlier ink', () => {
  const BAR = line(100, 200, 300, 200);

  it('accepts a stroke that crosses an earlier one', () => {
    const cross = line(200, 100, 200, 300);
    expect(scoreGlyphStroke(jitter(cross), [BAR, cross], 1).passed).toBe(true);
  });

  it('accepts a stroke whose middle runs along an earlier one', () => {
    const along = polyline([120, 120], [150, 200], [250, 200], [280, 280]);
    expect(scoreGlyphStroke(jitter(along), [BAR, along], 1).passed).toBe(true);
    // …but not just the shared middle, which adds nothing new
    expect(scoreGlyphStroke(jitter(line(150, 200, 250, 200)), [BAR, along], 1).passed).toBe(false);
  });
});
