import { describe, expect, it } from 'vitest';
import { draftFromStrokes, parseStrokesBaseId, strokesBaseId } from './draft_source';

describe('strokes base ids', () => {
  it('round-trips every kind', () => {
    for (const base of [
      { kind: 'saved', revision: 4 },
      { kind: 'transfer', itemId: 248 },
      { kind: 'proposal', itemId: 12 }
    ] as const) {
      expect(parseStrokesBaseId(strokesBaseId(base))).toEqual(base);
    }
  });

  it('leaves trace ids alone', () => {
    expect(parseStrokesBaseId('call_abc123')).toBeNull();
    expect(parseStrokesBaseId('edit-6f1e')).toBeNull();
    expect(parseStrokesBaseId('proposal:')).toBeNull();
  });
});

describe('draftFromStrokes', () => {
  it('keeps the strokes in order, drops empty ones and turns specks into dots', () => {
    const draft = draftFromStrokes({
      base: { kind: 'proposal', itemId: 3 },
      gesture_id: 7,
      glyph: { font_family: 'Noto_Sans_Devanagari', font_size: 200, text_center_offset: [0, 0] },
      strokes: [
        {
          points: [
            [10, 10],
            [60, 10]
          ]
        },
        { points: [] },
        {
          points: [
            [100, 100],
            [101, 101]
          ]
        }
      ]
    });
    expect(draft.id).toBe('proposal:3');
    expect(draft.strokes).toHaveLength(2);
    expect('waypoints' in draft.strokes[0]!.spec).toBe(true);
    expect(draft.strokes[1]!.spec).toEqual({ dot: [100.5, 100.5] });
  });
});
