import { CANVAS_DIMS } from '~/tools/stroke_data/types';
import { GLYPH_FONT_SCALE, glyphTextPosition } from '~/tools/stroke_data/glyph_layout';
import { context2d, type CanvasEnv } from './canvas_env';
import { distanceTransform, type GlyphMask } from './skeleton';

/** Raster pixels per canvas unit: an 800×800 raster for the 400×400 canvas. */
export const RASTER_SCALE = 2;

export type GlyphSource = {
  text: string;
  font_family: string;
  font_size: number;
  text_center_offset: readonly [number, number];
};

/**
 * Where the editor's Konva text puts the background glyph: box = text width × font size
 * (Konva's single-line client rect), positioned by `glyphTextPosition` and rounded, drawn on the
 * alphabetic baseline at Konva's offset of (ascent − descent) / 2 + lineHeight / 2 with the
 * font-box metrics of "M". Sets the context's font and text alignment.
 */
function placeGlyphText(ctx: CanvasRenderingContext2D, source: GlyphSource) {
  const fontSize = source.font_size * GLYPH_FONT_SCALE;
  ctx.font = `normal normal ${fontSize}px ${source.font_family}`;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const metrics = ctx.measureText(source.text);
  const box = { width: metrics.width, height: fontSize };
  const [x, y] = glyphTextPosition(box, source.text_center_offset);
  const m = ctx.measureText('M');
  const ascent = m.fontBoundingBoxAscent ?? m.actualBoundingBoxAscent;
  const descent = m.fontBoundingBoxDescent ?? m.actualBoundingBoxDescent;
  return {
    x: Math.round(x),
    y: Math.round(y) + (ascent - descent) / 2 + fontSize / 2,
    metrics
  };
}

function drawGlyphText(ctx: CanvasRenderingContext2D, source: GlyphSource) {
  const { x, y } = placeGlyphText(ctx, source);
  ctx.fillStyle = 'black';
  ctx.fillText(source.text, x, y);
}

/** Render the gesture's background glyph, placed exactly like the editor, into an ink mask. */
export async function rasterizeGlyph(source: GlyphSource, env: CanvasEnv): Promise<GlyphMask> {
  await env.loadGlyphFont(source.font_family);
  const canvas = env.createCanvas(
    CANVAS_DIMS.width * RASTER_SCALE,
    CANVAS_DIMS.height * RASTER_SCALE
  );
  const ctx = context2d(canvas);
  ctx.scale(RASTER_SCALE, RASTER_SCALE);
  drawGlyphText(ctx, source);
  const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i++) mask[i] = data[i * 4 + 3]! >= 128 ? 1 : 0;
  return { data: mask, width, height, scale: RASTER_SCALE };
}

/** Is a canvas point on (or within `slack` units of) the glyph ink? */
export function inkLookup(mask: GlyphMask, slack = 0) {
  const { data, width, height, scale } = mask;
  const r = Math.round(slack * scale);
  return ([x, y]: readonly [number, number]) => {
    const cx = Math.round(x * scale);
    const cy = Math.round(y * scale);
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        const px = cx + dx;
        const py = cy + dy;
        if (px >= 0 && py >= 0 && px < width && py < height && data[py * width + px]) return true;
      }
    }
    return false;
  };
}

/** Distance from a canvas point to the nearest non-ink pixel, in canvas units (0 off the ink). */
export function inkClearance(mask: GlyphMask) {
  const { data, width, height, scale } = mask;
  const dt = distanceTransform(data, width, height);
  return ([x, y]: readonly [number, number]) => {
    const px = Math.round(x * scale);
    const py = Math.round(y * scale);
    if (px < 0 || py < 0 || px >= width || py >= height) return 0;
    return dt[py * width + px]! / scale;
  };
}

/** Ink bounding box [x0, y0, x1, y1] in canvas units, or null for a glyph without ink. */
export function inkBox(mask: GlyphMask): [number, number, number, number] | null {
  const { data, width, height, scale } = mask;
  let [x0, y0, x1, y1] = [width, height, -1, -1];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!data[y * width + x]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : [x0 / scale, y0 / scale, (x1 + 1) / scale, (y1 + 1) / scale];
}

/** Canvas units a glyph keeps clear of every canvas edge. */
export const GLYPH_EDGE_PAD = 8;
const MIN_FONT_SIZE = 4;

/**
 * Ink box [x0, y0, x1, y1] of the glyph as placed on the canvas, from the font's outline bounds
 * (no pixels read: reading a Skia canvas's pixels leaks native memory on the server, 2.8 MB a
 * call in @napi-rs/canvas 1.0). Within a pixel of the rendered ink.
 */
export async function glyphInkBox(
  source: GlyphSource,
  env: CanvasEnv
): Promise<[number, number, number, number]> {
  await env.loadGlyphFont(source.font_family);
  const ctx = context2d(env.createCanvas(1, 1));
  const { x, y, metrics: m } = placeGlyphText(ctx, source);
  return [
    x - m.actualBoundingBoxLeft,
    y - m.actualBoundingBoxAscent,
    x + m.actualBoundingBoxRight,
    y + m.actualBoundingBoxDescent
  ];
}

/**
 * The largest `font_size` up to the given one at which the glyph stays `pad` units inside the
 * 400×400 canvas: wide akṣaras (Malayalam കൈ, Kannada ಘೋ) run off it at their script's size.
 * The glyph is laid out around the canvas centre (moved by its offset), so its reach from there
 * shrinks with the size: jump to about the size that fits, then step down until it does.
 */
export async function fitGlyphFontSize(
  source: GlyphSource,
  env: CanvasEnv,
  pad = GLYPH_EDGE_PAD
): Promise<number> {
  const { width: W, height: H } = CANVAS_DIMS;
  const cx = W / 2 + source.text_center_offset[0];
  const cy = H / 2 + source.text_center_offset[1];
  let size = source.font_size;
  while (size > MIN_FONT_SIZE) {
    const [x0, y0, x1, y1] = await glyphInkBox({ ...source, font_size: size }, env);
    if (x1 <= x0 || Math.min(x0, y0, W - x1, H - y1) >= pad) return size;
    // room over reach, per side (the canvas edge less the pad, from the layout centre)
    const ratio = Math.min(
      (cx - pad) / Math.max(cx - x0, 1e-6),
      (W - pad - cx) / Math.max(x1 - cx, 1e-6),
      (cy - pad) / Math.max(cy - y0, 1e-6),
      (H - pad - cy) / Math.max(y1 - cy, 1e-6)
    );
    // rounded up: the next check steps down one more if the pixel rounding of the layout needs it
    size = Math.max(MIN_FONT_SIZE, Math.min(size - 1, Math.ceil(size * ratio)));
  }
  return size;
}

const inkSize = ([x0, y0, x1, y1]: readonly number[]) =>
  Math.sqrt(Math.max(0, x1! - x0!) * Math.max(0, y1! - y0!));
const inkCentre = ([x0, y0, x1, y1]: readonly number[]): [number, number] => [
  (x0! + x1!) / 2,
  (y0! + y1!) / 2
];

/**
 * How much larger the base glyph's strokes must be drawn to match a gesture built on it: the
 * ratio of font sizes within one font, else of the base text's ink box (√(w·h)) in the gesture's
 * font and size over the base as saved (fonts differ in size at one `font_size`).
 */
export async function baseGlyphScale(
  base: GlyphSource,
  target: Pick<GlyphSource, 'font_family' | 'font_size'>,
  env: CanvasEnv
): Promise<number> {
  const byFontSize = target.font_size / base.font_size;
  if (base.font_family === target.font_family) return byFontSize;
  const saved = inkSize(await glyphInkBox(base, env));
  const inTarget = inkSize(
    await glyphInkBox(
      { ...base, font_family: target.font_family, font_size: target.font_size },
      env
    )
  );
  const ratio = inTarget / saved;
  return Number.isFinite(ratio) && ratio > 0 ? ratio : byFontSize;
}

/**
 * The glyph moved to another font at about the size and place it had: fonts differ in size (Noto
 * Sans Devanagari at 15 is larger than Adobe Devanagari at 15), so `font_size` is scaled by the
 * ratio of the two ink boxes (√(w·h)) and `text_center_offset` moves the new ink box centre onto
 * the old one. Then shrunk if needed to stay on the canvas (`fitGlyphFontSize`).
 */
export async function matchGlyphInFont<F extends string>(
  source: GlyphSource,
  font_family: F,
  env: CanvasEnv
): Promise<{ font_family: F; font_size: number; text_center_offset: [number, number] }> {
  const offset: [number, number] = [source.text_center_offset[0], source.text_center_offset[1]];
  const old = await glyphInkBox(source, env);
  const same = await glyphInkBox({ ...source, font_family }, env);
  const ratio = inkSize(old) / inkSize(same);
  if (!Number.isFinite(ratio) || ratio <= 0)
    return { font_family, font_size: source.font_size, text_center_offset: offset };
  const font_size = Math.max(MIN_FONT_SIZE, Math.round(source.font_size * ratio));
  const now = await glyphInkBox({ ...source, font_family, font_size }, env);
  const [ox, oy] = inkCentre(old);
  const [nx, ny] = inkCentre(now);
  const text_center_offset: [number, number] = [
    Math.round(offset[0] + ox - nx),
    Math.round(offset[1] + oy - ny)
  ];
  const placed = { ...source, font_family, font_size, text_center_offset };
  const fitted = await fitGlyphFontSize(placed, env);
  if (fitted === font_size) return placed;
  // shrunk to fit: centre it on the old glyph again, unless that runs it off the canvas
  const shrunk = { ...placed, font_size: fitted };
  const centred = await recentre(shrunk, old, env);
  const [x0, y0, x1, y1] = await glyphInkBox(centred, env);
  const { width: W, height: H } = CANVAS_DIMS;
  return Math.min(x0, y0, W - x1, H - y1) >= GLYPH_EDGE_PAD ? centred : shrunk;
}

/** The glyph with its offset moved so its ink box centre lands on that of `box`. */
async function recentre<G extends GlyphSource & { text_center_offset: [number, number] }>(
  glyph: G,
  box: readonly number[],
  env: CanvasEnv
): Promise<G> {
  const [ox, oy] = inkCentre(box);
  const [nx, ny] = inkCentre(await glyphInkBox(glyph, env));
  const [dx, dy] = glyph.text_center_offset;
  return { ...glyph, text_center_offset: [Math.round(dx + ox - nx), Math.round(dy + oy - ny)] };
}
