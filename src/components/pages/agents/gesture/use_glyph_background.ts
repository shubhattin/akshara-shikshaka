import { queryOptions, useQuery } from '@tanstack/react-query';
import { browserCanvasEnv } from '~/agents/gesture_creator/browser_canvas';
import { rasterizeGlyph, type GlyphSource } from '~/agents/gesture_creator/glyph_raster';
import { renderGlyphBackground, type GlyphTone } from '~/agents/gesture_creator/render_images';

/**
 * A glyph (a proposal's, a draft's), rendered like the editor, as a background image: a light
 * grey guide by default, or dark `ink` as the editor shows it.
 */
export function useGlyphBackground(glyph: GlyphSource | null, tone: GlyphTone = 'guide') {
  return useGlyphBackgroundQuery(glyph, tone).data;
}

/** `useGlyphBackground` as a query, for callers that show its loading and error states. */
export function useGlyphBackgroundQuery(glyph: GlyphSource | null, tone: GlyphTone = 'guide') {
  return useQuery(glyphBackgroundQueryOptions(glyph, tone));
}

export function glyphBackgroundQueryOptions(glyph: GlyphSource | null, tone: GlyphTone = 'guide') {
  const source: GlyphSource | null = glyph && {
    text: glyph.text,
    font_family: glyph.font_family,
    font_size: glyph.font_size,
    text_center_offset: glyph.text_center_offset
  };
  return queryOptions({
    queryKey: ['agent_glyph_background', source, tone],
    queryFn: async () =>
      renderGlyphBackground(
        browserCanvasEnv,
        await rasterizeGlyph(source!, browserCanvasEnv),
        tone
      ),
    enabled: !!source,
    staleTime: Infinity,
    retry: false
  });
}
