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
      z.object({
        /** Missing in dumps written before attempts recorded their variant */
        id: z.number().optional(),
        revision: z.number().optional(),
        text_gesture_id: z.number(),
        is_current: z.boolean(),
        gestures: StrokesSchema
      })
    )
    .optional(),
  /** Every saved version of each variant; only in dumps written since attempts record theirs */
  text_gesture_revisions: z
    .array(
      z.object({
        text_gesture_variant_id: z.number(),
        revision_no: z.number(),
        gestures: StrokesSchema
      })
    )
    .optional()
};
const DumpGlyphsSchema = z.object(DUMP_GLYPH_TABLES);
type DumpGlyphs = z.infer<typeof DumpGlyphsSchema>;

export type DumpGlyph = { id: number; text: string; script_id: number; strokes: GesturePoints[][] };

const toPoints = (strokes: z.infer<typeof StrokesSchema>) => strokes.map((s) => s.points);

/** What learners practice: every gesture with the strokes of its current font (drafts left out). */
export function currentDumpGlyphs(dump: DumpGlyphs): DumpGlyph[] {
  const current = new Map(
    dump.text_gesture_variants?.flatMap((variant) =>
      variant.is_current ? [[variant.text_gesture_id, variant.gestures] as const] : []
    )
  );
  return dump.text_gestures.flatMap(({ id, text, script_id, gestures }) => {
    const strokes = dump.text_gesture_variants ? current.get(id) : gestures;
    return strokes ? [{ id, text, script_id, strokes: toPoints(strokes) }] : [];
  });
}

/** A practice attempt as the dump holds it; the variant columns are missing in older dumps. */
type DumpRecording = {
  text: string;
  script_id: number;
  text_gesture_variant_id?: number | null;
  gesture_revision?: number | null;
};

/**
 * The glyph strokes an attempt was practised against: the variant and revision it recorded
 * (the variant itself while unchanged since, else that revision from the history), falling back to
 * the gesture's current font for attempts recorded before that was kept, or whose version the dump
 * no longer holds.
 */
export function practicedDumpGlyphs(
  dump: DumpGlyphs
): (recording: DumpRecording) => GesturePoints[][] | undefined {
  const key = (variantId: number, revision: number) => `${variantId}|${revision}`;
  const versions = new Map<string, GesturePoints[][]>();
  for (const r of dump.text_gesture_revisions ?? []) {
    versions.set(key(r.text_gesture_variant_id, r.revision_no), toPoints(r.gestures));
  }
  // the variant's own strokes are its latest revision (and the only copy in dumps without history)
  for (const v of dump.text_gesture_variants ?? []) {
    if (v.id !== undefined && v.revision !== undefined) {
      versions.set(key(v.id, v.revision), toPoints(v.gestures));
    }
  }
  const current = new Map(
    currentDumpGlyphs(dump).map((g) => [`${g.text}|${g.script_id}`, g.strokes])
  );

  return (recording) => {
    const { text_gesture_variant_id: variantId, gesture_revision: revision } = recording;
    const practiced =
      variantId != null && revision != null ? versions.get(key(variantId, revision)) : undefined;
    return practiced ?? current.get(`${recording.text}|${recording.script_id}`);
  };
}
