import { describe, expect, it } from 'vitest';
import { practicedDumpGlyphs } from './dump_glyphs';

const strokes = (x: number): { points: [number, number][] }[] => [{ points: [[x, x]] }];

const dump = {
  text_gestures: [{ id: 1, text: 'क', script_id: 1 }],
  text_gesture_variants: [
    // the font learners practise now, edited once since
    { id: 10, revision: 2, text_gesture_id: 1, is_current: true, gestures: strokes(2) },
    // another font, current before the switch
    { id: 11, revision: 1, text_gesture_id: 1, is_current: false, gestures: strokes(5) }
  ],
  text_gesture_revisions: [
    { text_gesture_variant_id: 10, revision_no: 1, gestures: strokes(1) },
    { text_gesture_variant_id: 10, revision_no: 2, gestures: strokes(2) },
    { text_gesture_variant_id: 11, revision_no: 1, gestures: strokes(5) }
  ]
};
const glyphOf = practicedDumpGlyphs(dump);
const attempt = { text: 'क', script_id: 1 };

describe('practicedDumpGlyphs', () => {
  it('uses the revision an attempt recorded, even once saved over', () => {
    expect(glyphOf({ ...attempt, text_gesture_variant_id: 10, gesture_revision: 1 })).toEqual([
      [[1, 1]]
    ]);
  });

  it('uses the font an attempt recorded, even once no longer current', () => {
    expect(glyphOf({ ...attempt, text_gesture_variant_id: 11, gesture_revision: 1 })).toEqual([
      [[5, 5]]
    ]);
  });

  it('falls back to the current font for older attempts', () => {
    expect(glyphOf(attempt)).toEqual([[[2, 2]]]);
    expect(glyphOf({ ...attempt, text_gesture_variant_id: null, gesture_revision: null })).toEqual([
      [[2, 2]]
    ]);
  });

  it('falls back to the current font when the dump lacks the recorded version', () => {
    const { text_gesture_revisions: _, ...withoutHistory } = dump;
    expect(
      practicedDumpGlyphs(withoutHistory)({
        ...attempt,
        text_gesture_variant_id: 10,
        gesture_revision: 1
      })
    ).toEqual([[[2, 2]]]);
  });
});
