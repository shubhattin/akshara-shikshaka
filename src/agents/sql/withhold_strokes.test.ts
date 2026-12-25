import { describe, expect, it } from 'vitest';
import type { SqlQueryOutput } from '~/agents/ui_message';
import { WITHHELD_STROKES, withholdStrokes } from './withhold_strokes';

const output = (...rows: SqlQueryOutput['rows']): SqlQueryOutput => ({
  columns: rows[0]?.map((_, index) => `c${index}`) ?? [],
  rows,
  row_count: rows.length,
  truncated: false,
  duration_ms: 1
});

describe('withholdStrokes', () => {
  it('withholds whole gestures, single strokes and bare point lists', () => {
    const stroke = '{"index":0,"points":[[10,20],[30,40]],"width":6,"duration":400}';
    expect(
      withholdStrokes(output([`[${stroke}]`, stroke, '[[10.5, 20], [30, -4]]', '[12, -4]'])).rows
    ).toEqual([[WITHHELD_STROKES, WITHHELD_STROKES, WITHHELD_STROKES, WITHHELD_STROKES]]);
  });

  it('keeps counts, text and other values', () => {
    const row = [3, 'का', 'Traced the loop first.', null, true, '{"a":[1,2,3]}', '2026-12-25'];
    expect(withholdStrokes(output(row)).rows).toEqual([row]);
  });

  it('keeps the rest of the output', () => {
    const result = output(['x']);
    expect(withholdStrokes({ ...result, truncated: true })).toEqual({ ...result, truncated: true });
  });
});
