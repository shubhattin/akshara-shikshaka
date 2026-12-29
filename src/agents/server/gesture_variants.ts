import { Effect } from 'effect';
import { inArray } from 'drizzle-orm';
import { text_gesture_variants } from '~/db/schema';
import { dbRun } from '~/effect/database';
import {
  fitGlyphFontSize,
  matchGlyphInFont,
  type GlyphSource
} from '~/agents/gesture_creator/glyph_raster';
import { serverCanvasEnv } from '~/agents/gesture_creator/server_canvas.server';
import { DEFAULT_FONT_SIZE, type FontFamily } from '~/state/font_families';
import { newGlyphForScript, pickDisplayVariant } from '~/state/font_scripts';
import { savedStrokeCount } from './stroke_count';

/** A gesture's font variant as lists show it: its strokes only counted. */
export type VariantSummary = {
  id: number;
  font_family: FontFamily;
  is_current: boolean;
  /** Drawn strokes saved in it */
  strokes: number;
  revision: number;
};

/**
 * The font variants of these gestures (of every gesture when no ids are given), by gesture id.
 * Read apart from the gestures, so a list never repeats a gesture that has several fonts.
 */
export const loadVariantSummaries = Effect.fn('agents.variant_summaries')(function* (
  gestureIds?: readonly number[]
) {
  const byGesture = new Map<number, VariantSummary[]>();
  if (gestureIds?.length === 0) return byGesture;
  const rows = yield* dbRun('agents.variant_summaries', (client) =>
    client
      .select({
        text_gesture_id: text_gesture_variants.text_gesture_id,
        id: text_gesture_variants.id,
        font_family: text_gesture_variants.font_family,
        is_current: text_gesture_variants.is_current,
        strokes: savedStrokeCount,
        revision: text_gesture_variants.revision
      })
      .from(text_gesture_variants)
      .where(
        gestureIds ? inArray(text_gesture_variants.text_gesture_id, [...gestureIds]) : undefined
      )
  );
  for (const { text_gesture_id, ...variant } of rows) {
    const list = byGesture.get(text_gesture_id);
    if (list) list.push(variant);
    else byGesture.set(text_gesture_id, [variant]);
  }
  return byGesture;
});

/** What a list row shows of a gesture's fonts; `strokes` are the ones of its display variant. */
export function summarizeVariants(variants: readonly VariantSummary[], scriptId: number) {
  const display = pickDisplayVariant(variants, scriptId);
  const current = variants.find((variant) => variant.is_current);
  const strokes_by_font: Partial<Record<FontFamily, number>> = {};
  for (const variant of variants) strokes_by_font[variant.font_family] = variant.strokes;
  return {
    strokes: display?.strokes ?? 0,
    revision: display?.revision ?? 0,
    current_font: current?.font_family ?? null,
    /** No current font: learners do not see the gesture */
    is_draft: !current,
    variant_count: variants.length,
    strokes_by_font
  };
}

export type VariantGlyph = {
  font_family: FontFamily;
  font_size: number;
  text_center_offset: [number, number];
};

/** A glyph moved to another font at the size and place it has; null when it cannot be measured. */
export const glyphInFont = Effect.fn('agents.glyph_in_font')(function* (
  source: GlyphSource,
  font_family: FontFamily
) {
  return yield* Effect.tryPromise(() =>
    matchGlyphInFont(source, font_family, serverCanvasEnv)
  ).pipe(
    Effect.map(({ font_size, text_center_offset }): VariantGlyph => ({
      font_family,
      font_size,
      text_center_offset
    })),
    Effect.catch((error) =>
      Effect.logWarning('Could not move a glyph to another font', {
        text: source.text,
        font_family,
        error
      }).pipe(Effect.as(null))
    )
  );
});

/** Bounded LRU cache so polling `gesture_review` does not re-rasterise the same virtual glyph. */
const MAX_VIRTUAL_GLYPH_CACHE = 256;
const virtualGlyphCache = new Map<string, VariantGlyph>();

function readVirtualGlyphCache(key: string): VariantGlyph | undefined {
  const hit = virtualGlyphCache.get(key);
  if (!hit) return undefined;
  virtualGlyphCache.delete(key);
  virtualGlyphCache.set(key, hit);
  return { ...hit, text_center_offset: [hit.text_center_offset[0], hit.text_center_offset[1]] };
}

function writeVirtualGlyphCache(key: string, value: VariantGlyph) {
  if (virtualGlyphCache.has(key)) virtualGlyphCache.delete(key);
  else if (virtualGlyphCache.size >= MAX_VIRTUAL_GLYPH_CACHE) {
    const oldest = virtualGlyphCache.keys().next().value;
    if (oldest !== undefined) virtualGlyphCache.delete(oldest);
  }
  virtualGlyphCache.set(key, {
    ...value,
    text_center_offset: [value.text_center_offset[0], value.text_center_offset[1]]
  });
}

/**
 * How a gesture's glyph is drawn in a font it has no variant in yet: as large and in the same
 * place as in the font it is shown in, else as a new gesture of its script starts.
 */
export const glyphForNewVariant = Effect.fn('agents.glyph_for_new_variant')(function* (input: {
  text: string;
  script_id: number;
  font_family: FontFamily;
  /** The gesture's display variant */
  shown: Omit<VariantGlyph, 'font_family'> & { font_family: string };
}) {
  const { text, font_family, shown } = input;
  const cacheKey = `${text}|${input.script_id}|${shown.font_family}|${shown.font_size}|${shown.text_center_offset[0]},${shown.text_center_offset[1]}|${font_family}`;
  const cached = readVirtualGlyphCache(cacheKey);
  if (cached) return cached;

  const matched = yield* glyphInFont(
    {
      text,
      font_family: shown.font_family,
      font_size: shown.font_size,
      text_center_offset: shown.text_center_offset
    },
    font_family
  );
  if (matched) {
    writeVirtualGlyphCache(cacheKey, matched);
    return matched;
  }
  const start: VariantGlyph = {
    font_family,
    font_size: newGlyphForScript(input.script_id)?.font_size ?? DEFAULT_FONT_SIZE,
    text_center_offset: [0, 0]
  };
  const font_size = yield* Effect.tryPromise(() =>
    fitGlyphFontSize({ text, ...start }, serverCanvasEnv)
  ).pipe(Effect.orElseSucceed(() => start.font_size));
  const result = { ...start, font_size };
  writeVirtualGlyphCache(cacheKey, result);
  return result;
});
