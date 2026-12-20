import { describe, expect, it } from 'vitest';
import { createGestureHarness, type HarnessGesture } from './harness';
import { serverCanvasEnv } from './server_canvas.server';

type Pt = [number, number];

const glyph = (id: number, text: string, font: string): HarnessGesture => ({
  id,
  uuid: `00000000-0000-0000-0000-${String(id).padStart(12, '0')}`,
  text,
  script_id: 1,
  font_family: font,
  font_size: 15,
  // SAFETY: literal pair matches the fixed 2-tuple shape of text_center_offset.
  text_center_offset: [0, 0] as [number, number],
  gestures: []
});

const harnessFor = (gesture: HarnessGesture) =>
  createGestureHarness({
    env: serverCanvasEnv,
    loadGesture: async () => gesture,
    findTrace: () => undefined
  });

const signal = new AbortController().signal;

/**
 * Which way the pen moves across the top of the loop drawn in a knot: left for an anticlockwise
 * loop (as seen on screen), right for a clockwise one.
 */
function topOfLoop(points: Pt[], knot: { x: number; y: number; r: number }): 'left' | 'right' {
  let top = -1;
  points.forEach((p, i) => {
    if (Math.hypot(p[0] - knot.x, p[1] - knot.y) < knot.r && (top < 0 || p[1] < points[top]![1]))
      top = i;
  });
  const dx = points[top + 2]![0] - points[top - 2]![0];
  return dx < 0 ? 'left' : 'right';
}

describe('knots and crossings on क्ष', () => {
  const KSHA = glyph(71, 'क्ष', 'Noto_Sans_Devanagari');

  it('finds the filled lower loop and the crossing at the neck', async () => {
    const out = await harnessFor(KSHA).inspect({ gesture_id: 71 }, signal);
    expect(out.knots).toHaveLength(1);
    const knot = out.knots![0]!;
    // the lower loop closes the stroke: Noto Sans fills it in where the stroke ends
    expect(knot.at).toBe('end');
    expect(Math.hypot(knot.x - 199, knot.y - 239)).toBeLessThan(6);
    // the neck of the upper loop: two junctions joined by a short connector
    const neck = out.straight_through!.find((s) => s.via);
    expect(neck).toBeDefined();
    const loop = out.edges.find(
      (e) => e.from === neck!.nodes[0] && e.to === neck!.nodes[1] && e.id !== neck!.via
    )!;
    // each end of the loop runs straight on into another edge across the neck
    const partners = neck!.pairs.filter((pair) =>
      pair.some((ref) => ref.startsWith(`${loop.id}@`))
    );
    expect(partners).toHaveLength(2);
    expect(out.images.skeleton).toMatch(/^data:image\/png/);
  });

  it('refuses a knot the stroke does not pass', async () => {
    const harness = harnessFor(KSHA);
    const out = await harness.inspect({ gesture_id: 71 }, signal);
    const bar = out.edges.find((e) => e.from === 'N2' && e.to === 'N6')!;
    await expect(
      harness.trace(
        { gesture_id: 71, strokes: [{ path: [bar.from, bar.id, 'K1', bar.to] }] },
        signal
      )
    ).rejects.toThrow(/does not pass K1/);
  });
});

describe('knots on filled Devanagari curls', () => {
  const KHA = glyph(41, 'ख', 'Noto_Sans_Devanagari');

  it('marks the filled curl of म, which the stroke runs through, as a through knot', async () => {
    const out = await harnessFor(glyph(62, 'म', 'Noto_Sans_Devanagari')).inspect(
      { gesture_id: 62 },
      signal
    );
    expect(out.knots).toHaveLength(1);
    expect(out.knots![0]!.at).toBe('through');
  });

  it('marks the starting curl of न as a knot at a stroke end', async () => {
    const out = await harnessFor(glyph(57, 'न', 'Noto_Sans_Devanagari')).inspect(
      { gesture_id: 57 },
      signal
    );
    expect(out.knots!.some((k) => k.at === 'end')).toBe(true);
  });

  it('draws a small loop inside the knot, flowing on with the stroke, and shows it close up', async () => {
    const harness = harnessFor(KHA);
    const out = await harness.inspect({ gesture_id: 41 }, signal);
    const knot = out.knots![0]!;
    // the long lower curve that runs past the knot to the tail
    const curve = out.edges.reduce((a, b) => (b.length > a.length && !b.closed ? b : a));
    const plain = await harness.trace(
      { gesture_id: 41, strokes: [{ path: [curve.from, curve.id, curve.to] }] },
      signal
    );
    const looped = await harness.trace(
      { gesture_id: 41, strokes: [{ path: [curve.from, curve.id, knot.id, curve.to] }] },
      signal
    );
    const before = plain.strokes[0]!;
    const after = looped.strokes[0]!;
    // one extra turn of roughly 2π·r more ink, kept on the glyph
    expect(after.length - before.length).toBeGreaterThan(knot.r * 3);
    expect(after.off_ink).toBeLessThan(0.08);
    // the stroke comes up out of the curl of ख, so the loop flows on clockwise
    expect(topOfLoop(after.points, knot)).toBe('right');
    expect(looped.images.closeups).toMatch(/^data:image\/png/);

    const forced = await harness.trace(
      { gesture_id: 41, strokes: [{ path: [curve.from, curve.id, `${knot.id}:ccw`, curve.to] }] },
      signal
    );
    expect(topOfLoop(forced.strokes[0]!.points, knot)).toBe('left');
  });

  it('turns the right-side loop of ऋ with the flow (anticlockwise) and flags a forced clockwise one', async () => {
    // as saved in production: Noto Sans 12, offset -3,-20 (the batch that drew it clockwise)
    const RI = { ...glyph(17, 'ऋ', 'Noto_Sans_Devanagari'), font_size: 12 };
    RI.text_center_offset = [-3, -20];
    const harness = harnessFor(RI);
    const out = await harness.inspect({ gesture_id: 17 }, signal);
    const knot = out.knots![0]!;
    const right = (token: string) => ({ path: ['N7', 'E9', token, 'N10'], label: 'Right loop' });
    const flowing = await harness.trace({ gesture_id: 17, strokes: [right('K1')] }, signal);
    expect(flowing.strokes[0]!.loops).toEqual([{ knot: 'K1', turn: 'ccw' }]);
    expect(topOfLoop(flowing.strokes[0]!.points, knot)).toBe('left');
    expect(flowing.issues.some((issue) => issue.includes("against the pen's flow"))).toBe(false);
    // a loop with a hole: it reaches well out from the knot's centre on every side
    const inKnot = flowing.strokes[0]!.points.filter(
      (p) => Math.hypot(p[0] - knot.x, p[1] - knot.y) < knot.r * 1.2
    );
    const far = inKnot.filter((p) => Math.hypot(p[0] - knot.x, p[1] - knot.y) > knot.r * 0.5);
    expect(far.length / inKnot.length).toBeGreaterThan(0.6);

    const forced = await harness.trace({ gesture_id: 17, strokes: [right('K1:cw')] }, signal);
    expect(forced.strokes[0]!.loops).toEqual([{ knot: 'K1', turn: 'cw' }]);
    expect(forced.issues.find((issue) => issue.includes('forced clockwise'))).toMatch(
      /arrives circling it anticlockwise/
    );
  });

  it('flags a stroke that goes into the filled curl of ई and straight back out', async () => {
    const II = { ...glyph(5, 'ई', 'Noto_Sans_Devanagari'), font_size: 15 };
    II.text_center_offset = [-2, 7];
    const harness = harnessFor(II);
    await harness.inspect({ gesture_id: 5 }, signal);
    const hairpin = await harness.trace(
      {
        gesture_id: 5,
        strokes: [{ path: ['N4', 'E4', 'N7', 'E6', 'N6', 'E6', 'N7', 'E7', 'N8'], label: 'Body' }]
      },
      signal
    );
    expect(hairpin.ok).toBe(false);
    expect(hairpin.issues.join('\n')).toMatch(/filled-in curl .* straight back out/);
  });

  it('does not take the thick bottom of a Telugu bowl for a knot', async () => {
    const TELUGU_A = { ...glyph(8, 'అ', 'Noto_Sans_Telugu'), script_id: 2 };
    const out = await harnessFor(TELUGU_A).inspect({ gesture_id: 8 }, signal);
    expect(out.knots!.filter((k) => k.y > 230)).toHaveLength(0);
  });
});
