import { describe, expect, it } from 'vitest';
import { groupLessonsByRow, SANSKRIT_CURRICULUM } from './curriculum';
import { lang_list_obj } from './lang_list';

const SANSKRIT = lang_list_obj.Sanskrit;
const chapter = (name: string) => SANSKRIT_CURRICULUM.find((c) => c.name === name)!;

describe('SANSKRIT_CURRICULUM', () => {
  it('has the four chapters in order', () => {
    expect(SANSKRIT_CURRICULUM.map((c) => c.name)).toEqual([
      'Svara',
      'Vyanjana',
      'Expansions',
      'Sankhya'
    ]);
  });

  it('teaches 16 svaras, 40 vyanjanas and 10 numbers', () => {
    expect(chapter('Svara').rows.flat()).toHaveLength(16);
    expect(chapter('Vyanjana').rows.flat()).toHaveLength(40);
    expect(chapter('Sankhya').rows.flat()).toHaveLength(10);
  });

  it('expands every consonant and conjunct but not the special symbols', () => {
    const rows = chapter('Expansions').rows;
    expect(rows).toHaveLength(37);
    expect(rows[0]).toEqual('का कि की कु कू कृ कॄ कॢ कॣ के कै को कौ कं कः'.split(' '));
    expect(rows[1]).toEqual('खा खि खी खु खू खृ खे खै खो खौ खं खः'.split(' '));
    expect(rows.at(-1)).toEqual('श्रा श्रि श्री श्रु श्रू श्रृ श्रे श्रै श्रो श्रौ श्रं श्रः'.split(' '));
    expect(rows.flat()).toHaveLength(15 + 36 * 12);
  });

  it('has no lesson twice', () => {
    const all = SANSKRIT_CURRICULUM.flatMap((c) => c.rows.flat());
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('groupLessonsByRow', () => {
  it('splits a chapter into its rows, keeping unknown lessons in place', () => {
    const texts = ['क', 'ख', 'च', 'छ', 'X', 'Y', 'ळ', 'ॐ'];
    expect(groupLessonsByRow(texts, (t) => t, SANSKRIT)).toEqual([
      ['क', 'ख'],
      ['च', 'छ'],
      ['X', 'Y'],
      ['ळ', 'ॐ']
    ]);
  });

  it('keeps a language without a curriculum in one row', () => {
    expect(groupLessonsByRow(['a', 'b'], (t) => t, lang_list_obj.Hindi)).toEqual([['a', 'b']]);
  });
});
