import { describe, expect, it } from 'vitest';
import type { Gesture } from '~/tools/stroke_data/types';
import { alignBaseStrokes, baseTexts, BASE_STROKE_FIT } from './base_strokes';
import { rasterizeGlyph } from './glyph_raster';
import {
  closeupsForDraft,
  createGestureHarness,
  type HarnessBaseGesture,
  type HarnessGesture
} from './harness';
import { serverCanvasEnv } from './server_canvas.server';

const signal = new AbortController().signal;

const glyph = (
  id: number,
  text: string,
  font_family: string,
  font_size: number,
  offset: [number, number] = [0, 0]
): HarnessGesture => ({
  id,
  uuid: `00000000-0000-0000-0000-${String(id).padStart(12, '0')}`,
  text,
  script_id: 1,
  font_family,
  font_size,
  text_center_offset: offset,
  gestures: []
});

/** A base with strokes: one per skeleton edge, traced by the harness on its own glyph. */
async function tracedBase(base: HarnessGesture): Promise<HarnessBaseGesture> {
  const harness = createGestureHarness({
    env: serverCanvasEnv,
    loadGesture: async () => base,
    findTrace: () => undefined
  });
  const inspected = await harness.inspect({ gesture_id: base.id }, signal);
  const traced = await harness.trace(
    {
      gesture_id: base.id,
      strokes: inspected.edges.map((edge) => ({ path: [edge.from, edge.id, edge.to] }))
    },
    signal
  );
  const gestures: Gesture[] = traced.strokes.map((stroke, index) => ({
    index,
    width: 8,
    color: 'ink',
    duration: 700,
    anim_fn: 'linear',
    simulate_pressure: false,
    points: stroke.points
  }));
  return { ...base, gestures, review_status: 'unreviewed' };
}

describe('baseTexts', () => {
  it('drops trailing combining marks one at a time, longest first', () => {
    expect(baseTexts('का')).toEqual(['क']);
    expect(baseTexts('कृ')).toEqual(['क']);
    expect(baseTexts('క్షి')).toEqual(['క్ష']);
    expect(baseTexts('ಕೈ')).toEqual(['ಕ']);
    expect(baseTexts('क़ि')).toEqual(['क़', 'क']);
  });

  it('has no base for a bare letter, conjunct or digit', () => {
    expect(baseTexts('क')).toEqual([]);
    expect(baseTexts('क्ष')).toEqual([]);
    expect(baseTexts('३')).toEqual([]);
    expect(baseTexts('ा')).toEqual([]);
  });
});

describe('alignBaseStrokes', () => {
  it('lines क up inside का and कि at another size and offset', async () => {
    const base = await tracedBase(glyph(1, 'क', 'Noto_Sans_Devanagari', 15, [-4, 5]));
    const baseMask = await rasterizeGlyph(base, serverCanvasEnv);
    for (const text of ['का', 'कि']) {
      const target = glyph(2, text, 'Noto_Sans_Devanagari', 12);
      const aligned = alignBaseStrokes({
        baseMask,
        baseFontSize: base.font_size,
        baseStrokes: base.gestures.map((g) => g.points),
        mask: await rasterizeGlyph(target, serverCanvasEnv),
        fontSize: target.font_size
      })!;
      expect(aligned.scale).toBeCloseTo(0.8);
      expect(aligned.match).toBeGreaterThan(0.97);
      expect(Math.min(...aligned.fit)).toBeGreaterThanOrEqual(BASE_STROKE_FIT);
    }
  });

  it('flags the Telugu talakaṭṭu that ి replaces', async () => {
    const base = await tracedBase(glyph(1, 'క', 'Noto_Sans_Telugu', 13, [0, 16]));
    const target = glyph(2, 'కి', 'Noto_Sans_Telugu', 14);
    const aligned = alignBaseStrokes({
      baseMask: await rasterizeGlyph(base, serverCanvasEnv),
      baseFontSize: base.font_size,
      baseStrokes: base.gestures.map((g) => g.points),
      mask: await rasterizeGlyph(target, serverCanvasEnv),
      fontSize: target.font_size
    })!;
    expect(aligned.match).toBeGreaterThan(0.7);
    expect(aligned.fit.some((f) => f >= BASE_STROKE_FIT)).toBe(true);
    expect(aligned.fit.some((f) => f < BASE_STROKE_FIT)).toBe(true);
  });
});

describe('harness with a base', () => {
  it('shows the moved base strokes and reuses them in a trace', async () => {
    const base = await tracedBase(glyph(1, 'क', 'Noto_Sans_Devanagari', 15, [-4, 5]));
    const target = glyph(2, 'का', 'Noto_Sans_Devanagari', 12);
    const harness = createGestureHarness({
      env: serverCanvasEnv,
      loadGesture: async () => target,
      loadBase: async () => base,
      findTrace: () => undefined
    });
    const inspected = await harness.inspect({ gesture_id: 2 }, signal);
    expect(inspected.base?.text).toBe('क');
    expect(inspected.base?.pace_ms).toBe(700);
    expect(inspected.base?.strokes.every((s) => s.fits)).toBe(true);
    // the ा and the headline over it are still to draw
    expect(inspected.base?.coverage).toBeLessThan(0.95);
    expect(inspected.images.base).toMatch(/^data:image\/png;base64,/);

    const n = inspected.base!.strokes.length;
    const strokes = inspected.base!.strokes.map((s) => ({ base: s.stroke, label: 'Base' }));
    const traced = await harness.trace({ gesture_id: 2, strokes }, signal);
    expect(traced.strokes).toHaveLength(n);
    expect(traced.coverage).toBeCloseTo(inspected.base!.coverage, 1);
    // a reused stroke keeps the moved base stroke's ends
    const first = traced.strokes[0]!;
    expect(first.start[0]).toBeCloseTo(inspected.base!.strokes[0]!.start[0], 0);

    const reversed = await harness.trace(
      { gesture_id: 2, strokes: [{ base: 1, reverse: true }] },
      signal
    );
    expect(reversed.strokes[0]!.start).toEqual(first.end);
    // the base strokes as they are: their knots and crossings are not looked at again, and
    // their order is the base's…
    expect(traced.images.closeups).toBeUndefined();
    expect(traced.images.order).toBeUndefined();
    // …which a draft drawn from the glyph alone gets close-ups of
    const fromGlyph = await harness.trace(
      {
        gesture_id: 2,
        strokes: inspected.edges.map((edge) => ({ path: [edge.from, edge.id, edge.to] }))
      },
      signal
    );
    expect(fromGlyph.images.closeups).toMatch(/^data:image\/png;base64,/);
    expect(fromGlyph.images.order).toMatch(/^data:image\/png;base64,/);
    expect(traced.images.strokes).toMatch(/^data:image\/png;base64,/);
    await expect(
      harness.trace({ gesture_id: 2, strokes: [{ base: n + 1 }] }, signal)
    ).rejects.toThrow(/no stroke/);
  });

  it('drops a base none of whose strokes fit', async () => {
    const traced = await tracedBase(glyph(1, 'क', 'Noto_Sans_Devanagari', 12));
    // the glyphs match, but every stroke lies off the ink (as in a ligature like Bengali শু)
    const base = {
      ...traced,
      gestures: traced.gestures.map((g) => ({
        ...g,
        points: g.points.map(([x, y]): [number, number] => [x * 0.05 + 2, y * 0.05 + 2])
      }))
    };
    const harness = createGestureHarness({
      env: serverCanvasEnv,
      loadGesture: async () => glyph(2, 'का', 'Noto_Sans_Devanagari', 12),
      loadBase: async () => base,
      findTrace: () => undefined
    });
    const inspected = await harness.inspect({ gesture_id: 2 }, signal);
    expect(inspected.base).toBeUndefined();
    expect(inspected.images.base).toBeUndefined();
  });

  it('refuses base strokes without a base', async () => {
    const harness = createGestureHarness({
      env: serverCanvasEnv,
      loadGesture: async () => glyph(2, 'का', 'Noto_Sans_Devanagari', 12),
      findTrace: () => undefined
    });
    const inspected = await harness.inspect({ gesture_id: 2 }, signal);
    expect(inspected.base).toBeUndefined();
    await expect(harness.trace({ gesture_id: 2, strokes: [{ base: 1 }] }, signal)).rejects.toThrow(
      /no base/
    );
  });
});

describe('close-ups of a draft', () => {
  const areas = [
    { label: 'K1', x: 100, y: 100, r: 10 },
    { label: 'N3–N4', x: 300, y: 300, r: 10 }
  ];
  const at = (x: number, y: number, fromBase: boolean) => ({
    points: [x - 20, x, x + 20].map((px): [number, number] => [px, y]),
    fromBase
  });

  it('shows every knot and crossing of a draft drawn from the glyph', () => {
    expect(closeupsForDraft(areas, [at(100, 100, false)])).toEqual(areas);
    const many = Array.from({ length: 9 }, (_, i) => ({ ...areas[0]!, label: `K${i}` }));
    expect(closeupsForDraft(many, [at(100, 100, false)])).toHaveLength(6);
  });

  it('shows only the places the new strokes touch when the draft reuses base strokes', () => {
    expect(closeupsForDraft(areas, [at(100, 100, true), at(300, 300, false)])).toEqual([areas[1]]);
    expect(closeupsForDraft(areas, [at(100, 100, true), at(300, 300, true)])).toEqual([]);
    // a new stroke through the base's knot (e.g. a sign that runs on from it) keeps it
    expect(closeupsForDraft(areas, [at(100, 100, true), at(100, 100, false)])).toEqual([areas[0]]);
  });
});
