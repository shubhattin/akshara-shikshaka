import { waypointsSpec } from './draft_plan';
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

/**
 * A draft that starts from strokes rather than an agent's trace: the gesture's saved strokes
 * (`saved:v<revision>`), a zero-LLM transferred proposal (`transfer:<batch item id>`), or a
 * batch proposal whose stroke order the admin already changed (`proposal:<batch item id>`). Such
 * an edit can open a new chat: there is no trace of it to find there.
 */
/** Added to a batch proposal's summary once its stroke order was saved in review (no agent). */
export const REORDERED_NOTE = '(Stroke order edited in review.)';

export type StrokesBase =
  | { kind: 'saved'; revision: number }
  | { kind: 'transfer'; itemId: number }
  | { kind: 'proposal'; itemId: number };

export const strokesBaseId = (base: StrokesBase) =>
  base.kind === 'saved' ? `saved:v${base.revision}` : `${base.kind}:${base.itemId}`;

export function parseStrokesBaseId(id: string): StrokesBase | null {
  const saved = /^saved:v(\d+)$/.exec(id);
  if (saved) return { kind: 'saved', revision: Number(saved[1]) };
  const item = /^(transfer|proposal):(\d+)$/.exec(id);
  if (item) {
    const itemId = Number(item[2]);
    return item[1] === 'transfer' ? { kind: 'transfer', itemId } : { kind: 'proposal', itemId };
  }
  return null;
}

/** Strokes this short are drawn as a dot (a bindu, a nukta…). */
const DOT_SPAN = 6;

function strokeSpecOf(points: readonly Pt[]): StrokeSpec {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  if (points.length < 2 || span < DOT_SPAN) {
    const cx = xs.reduce((a, b) => a + b, 0) / xs.length;
    const cy = ys.reduce((a, b) => a + b, 0) / ys.length;
    return { dot: [Math.round(cx * 10) / 10, Math.round(cy * 10) / 10] };
  }
  return waypointsSpec(points);
}

/** Strokes (saved, or a proposal's) as an editable draft; empty strokes are left out. */
export function draftFromStrokes(input: {
  base: StrokesBase;
  gesture_id: number;
  glyph: TracedGlyph;
  strokes: readonly { points: readonly Pt[] }[];
}): DraftSource {
  return {
    id: strokesBaseId(input.base),
    gesture_id: input.gesture_id,
    glyph: input.glyph,
    strokes: input.strokes
      .filter((stroke) => stroke.points.length > 0)
      .map((stroke) => ({
        spec: strokeSpecOf(stroke.points),
        points: stroke.points.map(([x, y]): Pt => [x, y])
      })),
    issues: []
  };
}
