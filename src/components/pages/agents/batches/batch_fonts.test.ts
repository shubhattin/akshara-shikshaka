import { describe, expect, it } from 'vitest';
import { script_list_obj } from '~/state/lang_list';
import { batchFontChoice, batchFontHint, strokesInFont } from './batch_fonts';

const { Devanagari, Telugu } = script_list_obj;

describe('batchFontChoice', () => {
  it('starts at the default font of a single script', () => {
    const { fonts, font } = batchFontChoice([Devanagari], null);
    expect(font).toBe('Noto_Sans_Devanagari');
    expect(fonts).toContain('Adobe_Devanagari');
  });

  it('narrows mixed scripts to the fonts they share', () => {
    expect(batchFontChoice([Devanagari, Telugu], null)).toEqual({
      fonts: ['Nirmala_UI'],
      font: 'Nirmala_UI'
    });
  });

  it('keeps the pick only while every script can use it', () => {
    expect(batchFontChoice([Devanagari], 'Adobe_Devanagari').font).toBe('Adobe_Devanagari');
    expect(batchFontChoice([Devanagari, Telugu], 'Adobe_Devanagari').font).toBe('Nirmala_UI');
    expect(batchFontChoice([Telugu], 'Adobe_Devanagari').font).toBe('Noto_Sans_Telugu');
    expect(batchFontChoice([Devanagari, Telugu], 'Nirmala_UI').font).toBe('Nirmala_UI');
  });

  it('has no font without scripts', () => {
    expect(batchFontChoice([], 'Nirmala_UI')).toEqual({ fonts: [], font: null });
  });
});

describe('batchFontHint', () => {
  const hint = (scriptIds: number[], browsing: number | 'all') =>
    batchFontHint({
      scriptIds,
      ...batchFontChoice(scriptIds, null),
      browsing,
      scriptName: (id) => (id === Telugu ? 'Telugu' : 'Devanagari')
    });

  it('stays quiet for one script', () => {
    expect(hint([Devanagari], Devanagari)).toBeNull();
    expect(hint([Devanagari], 'all')).toBeNull();
  });

  it('explains the shared font of mixed scripts', () => {
    expect(hint([Devanagari, Telugu], 'all')).toContain('only Nirmala UI covers them all');
  });

  it('warns before gestures of another script switch the font', () => {
    expect(hint([Devanagari], Telugu)).toBe('Adding Telugu switches the batch to Nirmala UI.');
  });
});

it('strokesInFont tells an empty variant from a font the gesture does not have', () => {
  const gesture = { strokes_by_font: { Noto_Sans_Devanagari: 4, Nirmala_UI: 0 } };
  expect(strokesInFont(gesture, 'Noto_Sans_Devanagari')).toEqual({ strokes: 4, exists: true });
  expect(strokesInFont(gesture, 'Nirmala_UI')).toEqual({ strokes: 0, exists: true });
  expect(strokesInFont(gesture, 'Adobe_Devanagari')).toEqual({ strokes: 0, exists: false });
  expect(strokesInFont(gesture, null)).toEqual({ strokes: 0, exists: false });
});
