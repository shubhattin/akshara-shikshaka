import { Effect } from 'effect';
import { describe, expect, it } from 'vitest';
import { matchGlyphInFont } from '~/agents/gesture_creator/glyph_raster';
import { serverCanvasEnv } from '~/agents/gesture_creator/server_canvas.server';
import type { FontFamily } from '~/state/font_families';
import type { Gesture } from '~/tools/stroke_data/types';
import { answeringDatabase } from './fake_database';
import { glyphForNewVariant, summarizeVariants } from './gesture_variants';
import { getGestureForAgent, pickBaseVariant, savedRevision } from './gestures';

const SANS: FontFamily = 'Noto_Sans_Devanagari';
const SERIF: FontFamily = 'Noto_Serif_Devanagari';
const ADOBE: FontFamily = 'Adobe_Devanagari';

const stroke = (points: [number, number][]): Gesture => ({
  index: 0,
  width: 12,
  color: 'ink',
  duration: 600,
  anim_fn: 'linear',
  simulate_pressure: false,
  points
});
const drawn = stroke([
  [100, 100],
  [200, 100]
]);

const KA = {
  id: 1,
  uuid: '11111111-1111-4111-8111-111111111111',
  text: 'क',
  script_id: 1,
  text_key: 'ka',
  agent_notes: '',
  updated_at: new Date('2026-12-20T00:00:00Z'),
  category: null
};

const variant = (id: number, font_family: FontFamily, over = {}) => ({
  id,
  text_gesture_id: 1,
  font_family,
  font_size: 12,
  text_center_offset: [5, -3],
  // an empty stroke never counts as drawn
  gestures: [drawn, stroke([])],
  revision: 4,
  is_current: false,
  ...over
});

const load = (variants: readonly unknown[], font?: FontFamily | null) =>
  Effect.runPromise(
    getGestureForAgent(1, font).pipe(
      Effect.provide(
        answeringDatabase({
          'agents.load_gestures': [KA],
          'agents.load_gesture_variants': variants
        })
      )
    )
  );

describe('getGestureForAgent', () => {
  const both = [variant(8, ADOBE, { is_current: true, revision: 2 }), variant(9, SANS)];

  it('gives the font asked for when the gesture has it', async () => {
    const gesture = await load(both, SANS);
    expect(gesture).toMatchObject({
      id: 1,
      variant_exists: true,
      variant_id: 9,
      font_family: SANS,
      revision: 4,
      is_current: false,
      is_draft: false
    });
    expect(savedRevision(gesture)).toBe(4);
  });

  it.each([undefined, null])('gives the current font when asked for %s', async (font) => {
    expect(await load(both, font)).toMatchObject({ variant_id: 8, font_family: ADOBE });
  });

  it('lists every font in the script’s order, with its drawn strokes', async () => {
    expect((await load(both)).variants).toEqual([
      { id: 9, font_family: SANS, is_current: false, strokes: 1, revision: 4 },
      { id: 8, font_family: ADOBE, is_current: true, strokes: 1, revision: 2 }
    ]);
  });

  it('makes up the glyph of a font the gesture does not have yet, without strokes', async () => {
    const gesture = await load(both, SERIF);
    expect(gesture).toMatchObject({
      variant_exists: false,
      variant_id: null,
      is_current: false,
      font_family: SERIF,
      gestures: [],
      revision: 0
    });
    // as large and in the same place as in the font it is shown in
    const { font_size, text_center_offset } = await matchGlyphInFont(
      { text: 'क', font_family: ADOBE, font_size: 12, text_center_offset: [5, -3] },
      SERIF,
      serverCanvasEnv
    );
    expect(gesture).toMatchObject({ font_size, text_center_offset });
    expect(savedRevision(gesture)).toBeNull();
    // stable, so a proposal is not refused for a glyph that "changed"
    expect(await load(both, SERIF)).toEqual(gesture);
  });

  it('is a draft when no font is current', async () => {
    expect(await load([variant(9, SANS)])).toMatchObject({ is_draft: true, variant_exists: true });
  });

  it('refuses a font of another script, a missing gesture and one without fonts', async () => {
    await expect(load(both, 'Noto_Sans_Telugu')).rejects.toThrow(/not one of the fonts/);
    await expect(load([])).rejects.toThrow(/no font variant/);
    const missing = getGestureForAgent(1).pipe(
      Effect.provide(
        answeringDatabase({ 'agents.load_gestures': [], 'agents.load_gesture_variants': [] })
      )
    );
    await expect(Effect.runPromise(missing)).rejects.toThrow('Gesture not found');
  });
});

describe('glyphForNewVariant', () => {
  it('starts as a new gesture of the script when the shown glyph cannot be measured', async () => {
    const glyph = await Effect.runPromise(
      glyphForNewVariant({
        text: 'क',
        script_id: 1,
        font_family: SERIF,
        shown: { font_family: 'Dropped_Font', font_size: 30, text_center_offset: [40, 40] }
      })
    );
    expect(glyph).toEqual({ font_family: SERIF, font_size: 12, text_center_offset: [0, 0] });
  });
});

describe('summarizeVariants', () => {
  const summary = (id: number, font_family: FontFamily, strokes: number, is_current = false) => ({
    id,
    font_family,
    is_current,
    strokes,
    revision: id
  });

  it('counts the strokes of the current font, and of each font', () => {
    expect(summarizeVariants([summary(1, SANS, 3), summary(2, ADOBE, 5, true)], 1)).toEqual({
      strokes: 5,
      revision: 2,
      current_font: ADOBE,
      is_draft: false,
      variant_count: 2,
      strokes_by_font: { [SANS]: 3, [ADOBE]: 5 }
    });
  });

  it('shows a draft in its script’s default font', () => {
    expect(summarizeVariants([summary(1, ADOBE, 5), summary(2, SANS, 3)], 1)).toMatchObject({
      strokes: 3,
      current_font: null,
      is_draft: true
    });
  });
});

describe('pickBaseVariant', () => {
  const base = (id: number, text: string, font_family: FontFamily, is_current = false) => ({
    id,
    gesture_id: id,
    text,
    font_family,
    is_current
  });
  const texts = ['क़', 'क'];
  const pick = (variants: ReturnType<typeof base>[], font_family: FontFamily) =>
    pickBaseVariant(variants, texts, { script_id: 1, font_family })?.id;

  it('only picks a base drawn in the gesture’s own font (never falls back across fonts)', () => {
    const variants = [base(1, 'क', SANS), base(2, 'क', ADOBE, true)];
    expect(pick(variants, SANS)).toBe(1);
    expect(pick(variants, ADOBE)).toBe(2);
    expect(pick(variants, SERIF)).toBeUndefined();
  });

  it('takes the longest base available in the same font, ignoring longer bases in other fonts', () => {
    expect(pick([base(1, 'क', SANS, true), base(2, 'क़', ADOBE)], SANS)).toBe(1);
    expect(pick([base(1, 'क', SANS, true), base(2, 'क़', SANS)], SANS)).toBe(2);
  });

  it('is null when no base is drawn', () => {
    expect(pick([], SANS)).toBeUndefined();
  });
});
