import { z } from 'zod';
import type { GesturePoints } from '~/tools/stroke_data/types';

const StrokesSchema = z.array(z.object({ points: z.array(z.tuple([z.number(), z.number()])) }));

/** The gestures of a dump written by `import_data.ts`, as the scoring scripts read them. */
export const DUMP_GLYPH_TABLES = {
  text_gestures: z.array(
    z.object({
      id: z.number(),
      text: z.string(),
      script_id: z.number(),
      /** Only in dumps written before gestures had font variants */
      gestures: StrokesSchema.nullish()
    })
  ),
  text_gesture_variants: z
    .array(
      z.object({ text_gesture_id: z.number(), is_current: z.boolean(), gestures: StrokesSchema })
    )
    .optional()
};
const DumpGlyphsSchema = z.object(DUMP_GLYPH_TABLES);

export type DumpGlyph = { id: number; text: string; script_id: number; strokes: GesturePoints[][] };

/** What learners practice: every gesture with the strokes of its current font (drafts left out). */
export function currentDumpGlyphs(dump: z.infer<typeof DumpGlyphsSchema>): DumpGlyph[] {
  const current = new Map(
    dump.text_gesture_variants?.flatMap((variant) =>
      variant.is_current ? [[variant.text_gesture_id, variant.gestures] as const] : []
    )
  );
  return dump.text_gestures.flatMap(({ id, text, script_id, gestures }) => {
    const strokes = dump.text_gesture_variants ? current.get(id) : gestures;
    return strokes ? [{ id, text, script_id, strokes: strokes.map((s) => s.points) }] : [];
  });
}
