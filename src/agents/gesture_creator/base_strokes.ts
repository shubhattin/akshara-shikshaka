import { CANVAS_DIMS } from '~/tools/stroke_data/types';
import type { GlyphMask } from './skeleton';

/**
 * Building a gesture on its base akṣara: का on क, కి on క, क्षा on क्ष. The base's saved strokes
 * are moved onto the new glyph (same font, so a scale from the two font sizes and a shift found
 * by sliding the base's ink over the new glyph's ink), and each moved stroke is scored by how much
 * of it lands on the new ink. Strokes that fit are reused as they are; the agent draws the rest.
 */

type Pt = [number, number];

/** A moved base stroke is reused when at least this share of it lies on the new glyph's ink. */
export const BASE_STROKE_FIT = 0.9;

/** Below this share of the base glyph's ink inside the new glyph, the base is not offered. */
export const BASE_MIN_MATCH = 0.6;

/**
 * Texts the gesture may build on, longest first: the text with its trailing combining marks
 * (vowel signs, anusvāra, visarga, nukta, virama) taken off one at a time. Empty for a text
 * without trailing marks (a bare consonant, a conjunct, a digit).
 */
export function baseTexts(text: string): string[] {
  const chars = Array.from(text);
  const out: string[] = [];
  while (chars.length > 1 && /\p{M}/u.test(chars.at(-1)!)) {
    chars.pop();
    out.push(chars.join(''));
  }
  return out;
}

export type BaseAlignment = {
  /** new = base × scale + shift, canvas units */
  scale: number;
  shift: Pt;
  /** Share of the base glyph's ink that lands on the new glyph's ink at the best shift */
  match: number;
  /** The base strokes moved onto the new glyph, in their order */
  strokes: Pt[][];
  /** Per moved stroke: of its points on the base glyph's ink, the share on the new glyph's ink */
  fit: number[];
};

/** Ink pixels of a mask as canvas points, every `stride` raster pixels. */
function inkPoints(mask: GlyphMask, stride: number): Pt[] {
  const pts: Pt[] = [];
  for (let y = 0; y < mask.height; y += stride) {
    for (let x = 0; x < mask.width; x += stride) {
      if (mask.data[y * mask.width + x]) pts.push([x / mask.scale, y / mask.scale]);
    }
  }
  return pts;
}

/** The mask grown by `r` raster pixels (a square kernel is close enough for matching). */
function dilate(mask: GlyphMask, r: number): Uint8Array {
  const { data, width, height } = mask;
  const rows = new Uint8Array(data.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!data[y * width + x]) continue;
      for (let dx = -r; dx <= r; dx++) {
        const px = x + dx;
        if (px >= 0 && px < width) rows[y * width + px] = 1;
      }
    }
  }
  const out = new Uint8Array(data.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!rows[y * width + x]) continue;
      for (let dy = -r; dy <= r; dy++) {
        const py = y + dy;
        if (py >= 0 && py < height) out[py * width + x] = 1;
      }
    }
  }
  return out;
}

/** Every `step`-th point, so a search stays cheap on large glyphs. */
const sample = (pts: readonly Pt[], max: number) => {
  const step = Math.max(1, Math.ceil(pts.length / max));
  return pts.filter((_, i) => i % step === 0);
};

/**
 * Line the base glyph up inside the new one and move its strokes there. Null when the base
 * glyph has no ink.
 */
export function alignBaseStrokes(input: {
  baseMask: GlyphMask;
  baseFontSize: number;
  baseStrokes: Pt[][];
  mask: GlyphMask;
  fontSize: number;
}): BaseAlignment | null {
  const { mask } = input;
  const scale = input.fontSize / input.baseFontSize;
  const ink = inkPoints(input.baseMask, 2).map(([x, y]): Pt => [x * scale, y * scale]);
  if (ink.length === 0) return null;
  // a point is "on ink" within one canvas unit, for antialiasing and rounding
  const grown = dilate(mask, mask.scale);
  const hitRate = (pts: readonly Pt[], tx: number, ty: number) => {
    let hits = 0;
    for (const [x, y] of pts) {
      const px = Math.round((x + tx) * mask.scale);
      const py = Math.round((y + ty) * mask.scale);
      if (px >= 0 && py >= 0 && px < mask.width && py < mask.height && grown[py * mask.width + px])
        hits++;
    }
    return hits / pts.length;
  };

  const xs = ink.map((p) => p[0]);
  const ys = ink.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  // shifts that keep the base glyph on the canvas
  const range = (lo: number, hi: number, step: number) => {
    const out: number[] = [];
    for (let v = lo; v <= hi; v += step) out.push(v);
    return out;
  };
  const txs = range(-x0, CANVAS_DIMS.width - x1, 3);
  const tys = range(-y0, CANVAS_DIMS.height - y1, 3);

  // coarse grid on a small sample, then refine the best few on more points
  const coarse = sample(ink, 600);
  const candidates: { tx: number; ty: number; score: number }[] = [];
  for (const tx of txs) {
    for (const ty of tys) candidates.push({ tx, ty, score: hitRate(coarse, tx, ty) });
  }
  candidates.sort((a, b) => b.score - a.score);
  const fine = sample(ink, 4000);
  /** The best shift within ±3 steps of `from`. */
  const refine = (from: { tx: number; ty: number; score: number }, step: number) => {
    let local = from;
    for (const dx of range(-3 * step, 3 * step, step)) {
      for (const dy of range(-3 * step, 3 * step, step)) {
        const score = hitRate(fine, from.tx + dx, from.ty + dy);
        if (score > local.score) local = { tx: from.tx + dx, ty: from.ty + dy, score };
      }
    }
    return local;
  };
  let best = { tx: 0, ty: 0, score: -1 };
  for (const c of candidates.slice(0, 6)) {
    const start = { ...c, score: hitRate(fine, c.tx, c.ty) };
    const local = refine(refine(start, 1), 0.25);
    if (local.score > best.score) best = local;
  }

  const baseGrown = dilate(input.baseMask, input.baseMask.scale);
  const onMask = (m: GlyphMask, data: Uint8Array, [x, y]: Pt) => {
    const px = Math.round(x * m.scale);
    const py = Math.round(y * m.scale);
    return px >= 0 && py >= 0 && px < m.width && py < m.height && data[py * m.width + px] === 1;
  };
  const moved = input.baseStrokes.map((points) =>
    points.map(([x, y]): Pt => [round1(x * scale + best.tx), round1(y * scale + best.ty)])
  );
  // Of each stroke's points on the base glyph's ink (a hand wobbles off it), the share still on
  // the new glyph's ink: 1 when the new glyph keeps that part of the base unchanged.
  const fit = input.baseStrokes.map((points, i) => {
    const kept = points.flatMap((p, k) => (onMask(input.baseMask, baseGrown, p) ? [k] : []));
    if (kept.length === 0) return 0;
    const still = kept.filter((k) => onMask(mask, grown, moved[i]![k]!)).length;
    return Math.round((still / kept.length) * 100) / 100;
  });
  return {
    scale,
    shift: [round1(best.tx), round1(best.ty)],
    match: Math.round(best.score * 100) / 100,
    strokes: moved,
    fit
  };
}

const round1 = (v: number) => Math.round(v * 10) / 10;
