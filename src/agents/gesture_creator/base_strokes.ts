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

const MARK = /\p{M}/u;
/** Nukta signs: part of the consonant they follow, never a vowel/diacritic sign of their own. */
const NUKTA = /[\u093C\u09BC\u0A3C\u0ABC\u0B3C\u0C3C\u0CBC\u1BE6\u{110BA}\u{11173}]/u;

export type AksharaSplit = {
  /** Base akṣara without trailing vowel/diacritic marks (keeps nukta and conjuncts intact), NFC */
  base: string;
  /** Trailing marks (vowel sign, anusvāra, visarga…), NFC */
  sign: string;
};

/**
 * Split an akṣara into its base and trailing sign(s), keeping nukta with its consonant (so क़ा →
 * क़ + ा, क्षा → क्ष + ा). Returns null for bare letters, bare conjuncts, digits, or lone marks.
 */
export function splitAkshara(text: string): AksharaSplit | null {
  const chars = Array.from(text.normalize('NFC'));
  let end = chars.length;
  while (end > 1 && MARK.test(chars[end - 1]!) && !NUKTA.test(chars[end - 1]!)) end -= 1;
  if (end === chars.length || end === 0) return null;
  const base = chars.slice(0, end).join('');
  if (Array.from(base).every((c) => MARK.test(c))) return null;
  return { base, sign: chars.slice(end).join('') };
}

/**
 * Texts the gesture may build on, longest first: the text with its trailing combining marks
 * (vowel signs, anusvāra, visarga, nukta, virama) taken off one at a time. Empty for a text
 * without trailing marks (a bare consonant, a conjunct, a digit).
 */
export function baseTexts(text: string): string[] {
  const chars = Array.from(text.normalize('NFC'));
  const out: string[] = [];
  while (chars.length > 1 && MARK.test(chars.at(-1)!)) {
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
export function inkPoints(mask: GlyphMask, stride: number): Pt[] {
  const pts: Pt[] = [];
  for (let y = 0; y < mask.height; y += stride) {
    for (let x = 0; x < mask.width; x += stride) {
      if (mask.data[y * mask.width + x]) pts.push([x / mask.scale, y / mask.scale]);
    }
  }
  return pts;
}

/** The mask grown by `r` raster pixels (a square kernel is close enough for matching). */
export function dilateMask(mask: GlyphMask, r: number): Uint8Array {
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

/** Ink bounding box of a mask in canvas units, or null when empty. */
export function maskBounds(mask: GlyphMask): [number, number, number, number] | null {
  const { data, width, height, scale } = mask;
  let x0 = width,
    y0 = height,
    x1 = -1,
    y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!data[y * width + x]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : [x0 / scale, y0 / scale, x1 / scale, y1 / scale];
}

/**
 * Find the canvas shift `(tx, ty)` that puts the largest share of `ink` onto `grown` (a dilated
 * copy of `mask`). Optional `preferShift` breaks ties toward an expected position (for repeated
 * identical parts like visarga dots or double flags).
 */
export function findBestInkShift(
  ink: readonly Pt[],
  mask: GlyphMask,
  grown: Uint8Array,
  preferShift?: Pt
): { tx: number; ty: number; score: number } | null {
  if (ink.length === 0) return null;
  const mb = maskBounds(mask);
  if (!mb) return null;
  const [mx0, my0, mx1, my1] = mb;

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
  const shiftDist = (tx: number, ty: number) =>
    preferShift ? Math.hypot(tx - preferShift[0], ty - preferShift[1]) : 0;
  const rank = (score: number, tx: number, ty: number) =>
    preferShift ? score - 1e-6 * shiftDist(tx, ty) : score;

  let x0 = Infinity,
    x1 = -Infinity,
    y0 = Infinity,
    y1 = -Infinity;
  for (const [x, y] of ink) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  const range = (lo: number, hi: number, step: number) => {
    const out: number[] = [];
    for (let v = lo; v <= hi; v += step) out.push(v);
    if (out.length === 0 && lo <= hi) out.push((lo + hi) / 2);
    return out;
  };
  const pad = 6;
  const txLo = Math.max(-x0, mx0 - x1 - pad);
  const txHi = Math.min(CANVAS_DIMS.width - x1, mx1 - x0 + pad);
  const tyLo = Math.max(-y0, my0 - y1 - pad);
  const tyHi = Math.min(CANVAS_DIMS.height - y1, my1 - y0 + pad);
  if (txLo > txHi || tyLo > tyHi) return null;
  const txs = range(txLo, txHi, 3);
  const tys = range(tyLo, tyHi, 3);

  // coarse grid on a small sample, then refine the best few on more points
  const coarse = sample(ink, 600);
  const candidates: { tx: number; ty: number; score: number; ranked: number }[] = [];
  for (const tx of txs) {
    for (const ty of tys) {
      const score = hitRate(coarse, tx, ty);
      candidates.push({ tx, ty, score, ranked: rank(score, tx, ty) });
    }
  }
  candidates.sort((a, b) => b.ranked - a.ranked);
  const seeds = candidates.slice(0, 6);
  // When a preferred shift is given (repeated identical marks like visarga dots), seed it too so
  // the nearest matching copy always enters refinement even if another copy scored marginally higher.
  if (preferShift) {
    const ptx = Math.min(txHi, Math.max(txLo, preferShift[0]));
    const pty = Math.min(tyHi, Math.max(tyLo, preferShift[1]));
    const score = hitRate(coarse, ptx, pty);
    seeds.push({ tx: ptx, ty: pty, score, ranked: rank(score, ptx, pty) });
  }
  const fine = sample(ink, 4000);
  const refine = (
    from: { tx: number; ty: number; score: number; ranked: number },
    step: number
  ) => {
    let local = from;
    for (const dx of range(-3 * step, 3 * step, step)) {
      for (const dy of range(-3 * step, 3 * step, step)) {
        const tx = from.tx + dx;
        const ty = from.ty + dy;
        const score = hitRate(fine, tx, ty);
        const ranked = rank(score, tx, ty);
        if (ranked > local.ranked) local = { tx, ty, score, ranked };
      }
    }
    return local;
  };
  const refined = seeds.map((c) => {
    const score = hitRate(fine, c.tx, c.ty);
    return refine(refine({ tx: c.tx, ty: c.ty, score, ranked: rank(score, c.tx, c.ty) }, 1), 0.25);
  });
  if (refined.length === 0) return null;
  if (!preferShift) {
    const best = refined.reduce((a, b) => (b.score > a.score ? b : a));
    return { tx: best.tx, ty: best.ty, score: best.score };
  }
  // Among near-tied refined candidates (within 0.01 of best score), prefer the one closest to `preferShift`.
  const topScore = Math.max(...refined.map((r) => r.score));
  const nearTop = refined.filter((r) => r.score >= topScore - 0.01);
  const best = nearTop.reduce((a, b) => (shiftDist(b.tx, b.ty) < shiftDist(a.tx, a.ty) ? b : a));
  return { tx: best.tx, ty: best.ty, score: best.score };
}

/**
 * Line the base glyph up inside the new one and move its strokes there. Null when the base
 * glyph has no ink. The base is scaled by `fontSize / baseFontSize`, which holds when both glyphs
 * are in one font; pass `scale` (`baseGlyphScale`) when they may not be.
 */
export function alignBaseStrokes(input: {
  baseMask: GlyphMask;
  baseFontSize: number;
  baseStrokes: Pt[][];
  mask: GlyphMask;
  fontSize: number;
  scale?: number;
}): BaseAlignment | null {
  const { mask } = input;
  const scale = input.scale ?? input.fontSize / input.baseFontSize;
  const ink = inkPoints(input.baseMask, 2).map(([x, y]): Pt => [x * scale, y * scale]);
  if (ink.length === 0) return null;
  // a point is "on ink" within one canvas unit, for antialiasing and rounding
  const grown = dilateMask(mask, mask.scale);
  const best = findBestInkShift(ink, mask, grown);
  if (!best) return null;

  const baseGrown = dilateMask(input.baseMask, input.baseMask.scale);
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
