import { describe, expect, it } from 'vitest';
import {
  baseGlyphScale,
  fitGlyphFontSize,
  glyphInkBox,
  inkBox,
  matchGlyphInFont,
  rasterizeGlyph
} from './glyph_raster';
import { SCRIPT_FONT_LISTS } from '~/state/font_families';
import { serverCanvasEnv } from './server_canvas.server';

const glyph = (text: string, font_family: string, font_size: number) => {
  const text_center_offset: [number, number] = [0, 0];
  return { text, font_family, font_size, text_center_offset };
};

const margin = ([x0, y0, x1, y1]: readonly number[]) => Math.min(x0!, y0!, 400 - x1!, 400 - y1!);

describe('glyph fitting', () => {
  it('measures the ink box the glyph renders with', async () => {
    const g = glyph('ಕಿ', 'Noto_Sans_Kannada', 14);
    const rendered = inkBox(await rasterizeGlyph(g, serverCanvasEnv))!;
    const measured = await glyphInkBox(g, serverCanvasEnv);
    measured.forEach((v, i) => expect(Math.abs(v - rendered[i]!)).toBeLessThanOrEqual(1.5));
  });

  it('keeps a glyph that fits at its size', async () => {
    expect(await fitGlyphFontSize(glyph('क', 'Noto_Sans_Devanagari', 12), serverCanvasEnv)).toBe(
      12
    );
  });

  it('shrinks a wide glyph to the largest size that keeps it off the edge', async () => {
    const g = glyph('ಘೋ', 'Noto_Sans_Kannada', 14);
    expect(margin(await glyphInkBox(g, serverCanvasEnv))).toBeLessThan(0);
    const size = await fitGlyphFontSize(g, serverCanvasEnv);
    expect(size).toBeLessThan(14);
    const fitted = inkBox(await rasterizeGlyph({ ...g, font_size: size }, serverCanvasEnv))!;
    expect(margin(fitted)).toBeGreaterThanOrEqual(8);
    const larger = await glyphInkBox({ ...g, font_size: size + 1 }, serverCanvasEnv);
    expect(margin(larger)).toBeLessThan(8);
  });
});

/** A sample akṣara and the fonts of each script */
const SCRIPT_SAMPLES: [string, readonly string[]][] = [
  ['क', SCRIPT_FONT_LISTS.Devanagari],
  ['క', SCRIPT_FONT_LISTS.Telugu],
  ['ಕ', SCRIPT_FONT_LISTS.Kannada],
  ['କ', SCRIPT_FONT_LISTS.Odia],
  ['ക', SCRIPT_FONT_LISTS.Malayalam],
  ['க', SCRIPT_FONT_LISTS.Tamil],
  ['ক', SCRIPT_FONT_LISTS.Bengali],
  ['ક', SCRIPT_FONT_LISTS.Gujarati]
];

const size = ([x0, y0, x1, y1]: readonly number[]) => Math.sqrt((x1! - x0!) * (y1! - y0!));
const centre = ([x0, y0, x1, y1]: readonly number[]) => [(x0! + x1!) / 2, (y0! + y1!) / 2];

describe('glyph fonts', () => {
  it('draws every script in each of its fonts', async () => {
    expect(SCRIPT_SAMPLES).toHaveLength(Object.keys(SCRIPT_FONT_LISTS).length);
    for (const [text, fonts] of SCRIPT_SAMPLES) {
      for (const font of fonts) {
        const ink = inkBox(await rasterizeGlyph(glyph(text, font, 14), serverCanvasEnv));
        expect(ink, `${font} draws ${text}`).not.toBeNull();
      }
    }
  });

  it('keeps the size and place of a glyph moved to another font', async () => {
    const offset: [number, number] = [20, -15];
    const from = { ...glyph('क्ष', 'Noto_Sans_Devanagari', 12), text_center_offset: offset };
    const old = await glyphInkBox(from, serverCanvasEnv);
    for (const font of ['Adobe_Devanagari', 'Noto_Serif_Devanagari', 'Nirmala_UI']) {
      const moved = await matchGlyphInFont(from, font, serverCanvasEnv);
      expect(moved.font_family).toBe(font);
      const now = await glyphInkBox({ ...from, ...moved }, serverCanvasEnv);
      // font_size is a whole number, so the size lands within about half a step
      expect(Math.abs(size(now) / size(old) - 1), font).toBeLessThan(0.06);
      const [ox, oy] = centre(old);
      const [nx, ny] = centre(now);
      expect(Math.hypot(nx! - ox!, ny! - oy!), font).toBeLessThanOrEqual(1.5);
    }
  });

  it('scales a base in another font by how large it looks, not by font_size', async () => {
    const target = glyph('का', 'Noto_Sans_Devanagari', 12);
    // क as large as Noto Sans 12 makes it, but in Adobe Devanagari (a larger font_size)
    const base = await matchGlyphInFont(
      glyph('क', 'Noto_Sans_Devanagari', 12),
      'Adobe_Devanagari',
      serverCanvasEnv
    );
    expect(base.font_size).toBeGreaterThan(12);
    const scale = await baseGlyphScale({ ...base, text: 'क' }, target, serverCanvasEnv);
    expect(Math.abs(scale - 1)).toBeLessThan(0.06);
    // within one font it stays the font_size ratio
    expect(
      await baseGlyphScale(glyph('क', 'Noto_Sans_Devanagari', 10), target, serverCanvasEnv)
    ).toBe(1.2);
  });
});
