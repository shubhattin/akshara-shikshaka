import { describe, expect, it } from 'vitest';
import { fitGlyphFontSize, glyphInkBox, inkBox, rasterizeGlyph } from './glyph_raster';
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
