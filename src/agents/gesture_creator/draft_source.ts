import type {
  DraftEditData,
  StrokeSpec,
  TracedGlyph,
  TraceStrokesInput,
  TraceStrokesOutput
} from './schemas';

/**
 * A draft the admin can edit (reorder, reverse, split, join, delete, ring areas): an agent's
 * trace or an earlier edit by the admin. Built from stored tool parts on the client (the chat)
 * and on the server (the review dialog's Fix tab).
 */

type Pt = [number, number];

/** A draft the editor can open: an agent's trace or an earlier edit by the admin. */
export type DraftSource = {
  /** trace_strokes call id or edit id: what the edit is based on */
  id: string;
  gesture_id: number;
  glyph?: TracedGlyph;
  strokes: { spec: StrokeSpec; points: Pt[] }[];
  ok?: boolean;
  coverage?: number;
  issues: string[];
};

export function draftFromTrace(
  id: string,
  input: TraceStrokesInput,
  output: TraceStrokesOutput
): DraftSource {
  return {
    id,
    gesture_id: output.gesture_id,
    glyph: output.glyph,
    strokes: output.strokes.map((stroke, index) => ({
      spec: input.strokes[index] ?? { waypoints: stroke.points },
      points: stroke.points
    })),
    ok: output.ok,
    coverage: output.coverage,
    issues: output.issues
  };
}

export function draftFromEdit(edit: DraftEditData): DraftSource {
  const traced = edit.trace?.strokes;
  return {
    id: edit.edit_id,
    gesture_id: edit.gesture_id,
    glyph: edit.trace?.glyph,
    strokes: edit.strokes.map((spec, index) => ({
      spec,
      points: traced?.[index]?.points ?? edit.preview[index] ?? []
    })),
    ok: edit.trace?.ok,
    coverage: edit.trace?.coverage,
    issues: edit.error ? [edit.error] : (edit.trace?.issues ?? [])
  };
}
