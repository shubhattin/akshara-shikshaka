import { describe, expect, it } from 'vitest';
import type { FontFamily } from './font_families';
import {
  commonFontsForScripts,
  fontForScript,
  fontsForScript,
  pickDisplayVariant,
  sortGestureVariants
} from './font_scripts';
import { script_list_obj } from './lang_list';

const { Devanagari, Telugu, Kannada, Sinhala } = script_list_obj;

const variant = (id: number, font_family: FontFamily, is_current = false) => ({
  id,
  font_family,
  is_current
});

describe('commonFontsForScripts', () => {
  it('is empty without scripts', () => {
    expect(commonFontsForScripts([])).toEqual([]);
  });

  it('lists all fonts of a single script, its default first', () => {
    const fonts = commonFontsForScripts([Telugu]);
    expect(fonts).toEqual(fontsForScript(Telugu));
    expect(fonts[0]).toBe(fontForScript(Telugu));
  });

  it('treats a repeated script as one', () => {
    expect(commonFontsForScripts([Telugu, Telugu])).toEqual(fontsForScript(Telugu));
  });

  it('keeps only the fonts every script has', () => {
    expect(commonFontsForScripts([Devanagari, Telugu, Kannada])).toEqual(['Nirmala_UI']);
  });

  it('is empty when one of the scripts has no fonts', () => {
    expect(fontsForScript(Sinhala)).toEqual([]);
    expect(commonFontsForScripts([Devanagari, Sinhala])).toEqual([]);
    expect(commonFontsForScripts([Sinhala, Devanagari])).toEqual([]);
  });
});

describe('pickDisplayVariant', () => {
  const sans = variant(3, 'Noto_Sans_Devanagari');
  const serif = variant(2, 'Noto_Serif_Devanagari');
  const adobe = variant(5, 'Adobe_Devanagari', true);

  it('is null without variants', () => {
    expect(pickDisplayVariant([], Devanagari)).toBeNull();
    expect(pickDisplayVariant([], Devanagari, 'Nirmala_UI')).toBeNull();
  });

  it('prefers the asked font over the current one', () => {
    expect(pickDisplayVariant([sans, serif, adobe], Devanagari, 'Noto_Serif_Devanagari')).toBe(
      serif
    );
  });

  it('falls back to the current variant when the asked font is missing or not given', () => {
    const variants = [sans, serif, adobe];
    expect(pickDisplayVariant(variants, Devanagari, 'Nirmala_UI')).toBe(adobe);
    expect(pickDisplayVariant(variants, Devanagari, null)).toBe(adobe);
    expect(pickDisplayVariant(variants, Devanagari)).toBe(adobe);
  });

  it("shows a draft in the script's default font", () => {
    expect(pickDisplayVariant([serif, sans], Devanagari)).toBe(sans);
  });

  it('else shows the oldest variant, whatever the order given', () => {
    const nirmala = variant(9, 'Nirmala_UI');
    expect(pickDisplayVariant([nirmala, serif], Devanagari)).toBe(serif);
    expect(pickDisplayVariant([nirmala, serif], Sinhala)).toBe(serif);
  });
});

describe('sortGestureVariants', () => {
  it("follows the script's font order", () => {
    const variants = [
      variant(1, 'Nirmala_UI'),
      variant(2, 'Noto_Serif_Devanagari'),
      variant(3, 'Adobe_Devanagari'),
      variant(4, 'Noto_Sans_Devanagari')
    ];
    const sorted = sortGestureVariants(variants, Devanagari);
    expect(sorted.map((v) => v.font_family)).toEqual(fontsForScript(Devanagari));
    // the input is left as it was
    expect(variants.map((v) => v.id)).toEqual([1, 2, 3, 4]);
  });

  it('does not move variants when another one becomes current', () => {
    const order = (current: number) =>
      sortGestureVariants(
        [
          variant(1, 'Nirmala_UI', current === 1),
          variant(2, 'Noto_Sans_Devanagari', current === 2),
          variant(3, 'Adobe_Devanagari', current === 3)
        ],
        Devanagari
      ).map((v) => v.id);
    expect(order(1)).toEqual([2, 3, 1]);
    expect(order(2)).toEqual(order(1));
    expect(order(3)).toEqual(order(1));
  });

  it('puts fonts the script does not list last, oldest first', () => {
    const sorted = sortGestureVariants(
      [
        variant(8, 'Adobe_Telugu'),
        variant(4, 'Noto_Sans_Telugu'),
        variant(9, 'Nirmala_UI'),
        variant(7, 'Noto_Sans_Kannada')
      ],
      Kannada
    );
    expect(sorted.map((v) => v.id)).toEqual([7, 9, 4, 8]);
  });

  it('keeps every variant for a script without fonts', () => {
    const sorted = sortGestureVariants(
      [variant(2, 'Nirmala_UI'), variant(1, 'Adobe_Telugu')],
      Sinhala
    );
    expect(sorted.map((v) => v.id)).toEqual([1, 2]);
  });
});
