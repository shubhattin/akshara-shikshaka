import type { SqlQueryOutput } from '~/agents/ui_message';

/** What the Gesture Creator sees in place of a cell that holds stroke data. */
export const WITHHELD_STROKES = '[strokes withheld: trace from the glyph]';

/**
 * A stroke object (`"points": …`) or any `[x, y]` pair: saved or proposed strokes, down to one
 * point per row (`jsonb_array_elements(points)`). The glyph's offset pair goes with them.
 */
const STROKE_DATA = [/"points"\s*:/, /\[\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*\]/];

/**
 * The Gesture Creator draws from the glyph alone: the strokes saved for a gesture are never shown
 * to it (see `withoutSavedStrokes`). Its `sql_query` results get every cell holding stroke data
 * replaced, however it was selected (`gestures`, `proposal`, `SELECT *`, `to_jsonb(row)`,
 * `jsonb_array_elements`, …). Counts, summaries and other values stay.
 */
export function withholdStrokes(output: SqlQueryOutput): SqlQueryOutput {
  return {
    ...output,
    rows: output.rows.map((row) =>
      row.map((cell) =>
        typeof cell === 'string' && STROKE_DATA.some((pattern) => pattern.test(cell))
          ? WITHHELD_STROKES
          : cell
      )
    )
  };
}
