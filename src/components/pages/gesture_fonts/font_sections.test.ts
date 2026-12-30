import { describe, expect, it } from 'vitest';
import type { FontFamily } from '~/state/font_families';
import { script_list_obj } from '~/state/lang_list';
import { canGroup, defaultGrouping, filterFontItems, fontSections } from './font_sections';
import { NO_STAGED_FONTS, stageFont, type FontItem } from './font_staging';

const SANS: FontFamily = 'Noto_Sans_Devanagari';
const ADOBE: FontFamily = 'Adobe_Devanagari';

const item = (
  id: number,
  text: string,
  order: number | null,
  fonts: readonly FontFamily[] = [SANS]
): FontItem => ({
  id,
  uuid: `uuid-${id}`,
  text,
  text_key: `key-${id}`,
  script_id: script_list_obj.Devanagari,
  lesson_order: order,
  variants: fonts.map((font_family, i) => ({
    id: id * 10 + i,
    font_family,
    stroke_count: 3,
    is_current: i === 0,
    is_copied: false
  }))
});
const ordered = (texts: string[], from = 1) => texts.map((t, i) => item(from + i, t, from + i));

const SVARA = ordered(['अ', 'आ', 'इ', 'ई', 'उ', 'ऊ', 'ए', 'ऐ', 'ओ', 'औ', 'अं', 'अः']);
const VYANJANA = ordered(['क', 'ख', 'ग', 'घ']);
const GUNITA = ordered(['का', 'कि', 'की', 'खा', 'खि', 'खी']);

const labels = (items: FontItem[], view: 'flat' | 'base' | 'sign') =>
  fontSections(items, view).map((section) => [
    section.title,
    section.groups.map((group) => [group.label, group.items.map((it) => it.text)])
  ]);

describe('grouping', () => {
  it('starts by base for expansions and flat for letters', () => {
    expect(defaultGrouping(GUNITA)).toBe('base');
    expect(defaultGrouping(VYANJANA)).toBe('flat');
    // अं and अः share a base, but Svara is a list of letters
    expect(defaultGrouping(SVARA)).toBe('flat');
    expect(defaultGrouping([])).toBe('flat');
  });

  it('is offered only where there are real series, not for Svara’s अं/अः', () => {
    expect(canGroup(GUNITA)).toBe(true);
    expect(canGroup(VYANJANA)).toBe(false);
    expect(canGroup(SVARA)).toBe(false);
  });

  it('puts series or signs side by side', () => {
    expect(labels(GUNITA, 'base')).toEqual([
      [
        null,
        [
          ['क', ['का', 'कि', 'की']],
          ['ख', ['खा', 'खि', 'खी']]
        ]
      ]
    ]);
    expect(labels(GUNITA, 'sign')[0]?.[1]).toEqual([
      ['◌ा', ['का', 'खा']],
      ['◌ि', ['कि', 'खि']],
      ['◌ी', ['की', 'खी']]
    ]);
  });
});

describe('sections', () => {
  const mixed = [item(3, 'घ', null), item(2, 'ख', 2), item(1, 'क', 1), item(4, 'ङ', null)];

  it('lists ordered gestures in lesson order, then the unordered ones', () => {
    expect(labels(mixed, 'flat')).toEqual([
      ['Ordered', [['', ['क', 'ख']]]],
      ['Unordered', [['', ['घ', 'ङ']]]]
    ]);
  });

  it('needs no heading for a single section', () => {
    expect(labels(VYANJANA, 'flat')[0]?.[0]).toBeNull();
    expect(labels([item(1, 'क', null)], 'flat')[0]?.[0]).toBeNull();
    expect(fontSections([], 'flat')).toEqual([{ key: 'all', title: null, groups: [] }]);
  });

  it('gives a series in both sections two keys', () => {
    const series = [item(1, 'का', 1), item(2, 'कि', null)];
    const keys = fontSections(series, 'base').flatMap((s) => s.groups.map((g) => g.key));
    expect(new Set(keys).size).toBe(2);
  });
});

describe('quick filters', () => {
  const items = [item(1, 'क', 1, [SANS, ADOBE]), item(2, 'का', 2), item(3, 'ख', 3)];
  const staged = stageFont(NO_STAGED_FONTS, items[1]!, null, { id: 1, name: 'x' });
  const ids = (filter: 'all' | 'multi' | 'staged', search = '') =>
    filterFontItems(items, { filter, search, staged }).map((it) => it.id);

  it('keeps gestures with several fonts, or staged ones', () => {
    expect(ids('all')).toEqual([1, 2, 3]);
    expect(ids('multi')).toEqual([1]);
    expect(ids('staged')).toEqual([2]);
  });

  it('searches the text and its key', () => {
    expect(ids('all', ' क ')).toEqual([1, 2]);
    expect(ids('all', 'KEY-3')).toEqual([3]);
    expect(ids('multi', 'ख')).toEqual([]);
  });
});
