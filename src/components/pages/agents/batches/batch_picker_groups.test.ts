import { describe, expect, it } from 'vitest';
import { buildPickerLayout, type PickerCategory, type PickerGesture } from './batch_picker_groups';

const CATEGORIES: PickerCategory[] = [
  { id: 1, name: 'Svara', order: 1 },
  { id: 2, name: 'Vyañjana', order: 2 },
  { id: 3, name: 'Guṇitākṣara', order: 3 },
  { id: 4, name: 'Saṅkhyā', order: 4 }
];

let nextId = 1;
const g = (
  text: string,
  category_id: number | null,
  lesson_order: number | null,
  script_id = 1
): PickerGesture => {
  const cat = CATEGORIES.find((c) => c.id === category_id);
  return {
    id: nextId++,
    text,
    script_id,
    category_id,
    category_order: cat?.order ?? null,
    lesson_order
  };
};

describe('buildPickerLayout', () => {
  it('orders categories and lessons in /learn order instead of interleaving by lesson_order', () => {
    const input = [
      g('०', 4, 1),
      g('क', 2, 1),
      g('अ', 1, 1),
      g('ख', 2, 2),
      g('आ', 1, 2),
      g('१', 4, 2),
      g('अं', 1, 15),
      g('अः', 1, 16)
    ];
    const layout = buildPickerLayout(input, CATEGORIES);
    expect(layout.sections.map((s) => [s.title, s.kind])).toEqual([
      ['Svara', 'grid'],
      ['Vyañjana', 'grid'],
      ['Saṅkhyā', 'grid']
    ]);
    // Svara keeps अं/अः in the grid instead of splitting them as expansions
    expect(
      layout.sections[0]!.kind === 'grid' && layout.sections[0]!.items.map((x) => x.text)
    ).toEqual(['अ', 'आ', 'अं', 'अः']);
    expect(
      layout.sections[1]!.kind === 'grid' && layout.sections[1]!.items.map((x) => x.text)
    ).toEqual(['क', 'ख']);
    expect(
      layout.sections[2]!.kind === 'grid' && layout.sections[2]!.items.map((x) => x.text)
    ).toEqual(['०', '१']);
  });

  it('groups Guṇitākṣara by base in natural series and sign order', () => {
    const input = [
      g('खि', 3, 14),
      g('कः', 3, 12),
      g('खा', 3, 13),
      g('कि', 3, 2),
      g('का', 3, 1),
      g('क्षा', 3, 409)
    ];
    const layout = buildPickerLayout(input, CATEGORIES);
    expect(layout.sections).toHaveLength(1);
    const section = layout.sections[0]!;
    expect(section.kind).toBe('series');
    if (section.kind === 'series') {
      expect(section.groups.map((grp) => [grp.base, grp.items.map((i) => i.text)])).toEqual([
        ['क', ['का', 'कि', 'कः']],
        ['ख', ['खा', 'खि']],
        ['क्ष', ['क्षा']]
      ]);
    }
  });

  it('never splits a base group in half when applying a display limit', () => {
    const input = [
      g('का', 3, 1),
      g('कि', 3, 2),
      g('की', 3, 3),
      g('खा', 3, 13),
      g('खि', 3, 14),
      g('गा', 3, 25)
    ];
    const layout = buildPickerLayout(input, CATEGORIES, 2);
    expect(layout.truncated).toBe(true);
    expect(layout.shownCount).toBe(3);
    expect(layout.totalCount).toBe(6);
    const section = layout.sections[0]!;
    if (section.kind === 'series') {
      expect(section.groups).toHaveLength(1);
      expect(section.groups[0]!.base).toBe('क');
      expect(section.groups[0]!.items.map((i) => i.text)).toEqual(['का', 'कि', 'की']);
    }
  });

  it('places uncategorized gestures last', () => {
    const input = [g('?', null, null), g('अ', 1, 1)];
    const layout = buildPickerLayout(input, CATEGORIES);
    expect(layout.sections.map((s) => s.title)).toEqual(['Svara', 'Uncategorized']);
  });
});
