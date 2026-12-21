import { describe, expect, it } from 'vitest';
import { curriculumLetters, layoutLessons, SANSKRIT_CURRICULUM } from './curriculum';
import { lang_list_obj } from './lang_list';

const SANSKRIT = lang_list_obj.Sanskrit;
const chapter = (name: string) => SANSKRIT_CURRICULUM.find((c) => c.name === name)!;
const series = () => chapter('Guṇitākṣara').sections.flatMap((s) => s.rows);
const words = (letters: string) => letters.split(' ');

describe('SANSKRIT_CURRICULUM', () => {
  it('has the four chapters in order', () => {
    expect(SANSKRIT_CURRICULUM.map((c) => c.name)).toEqual([
      'Svara',
      'Vyañjana',
      'Guṇitākṣara',
      'Saṅkhyā'
    ]);
  });

  it('teaches 16 svaras, 40 vyañjanas and 10 numbers', () => {
    expect(curriculumLetters(chapter('Svara'))).toHaveLength(16);
    expect(curriculumLetters(chapter('Vyañjana'))).toHaveLength(40);
    expect(curriculumLetters(chapter('Saṅkhyā'))).toHaveLength(10);
  });

  it('keeps the vyañjana sections apart: vargas, antaḥstha, ūṣma, saṃyukta, symbols', () => {
    expect(
      chapter('Vyañjana').sections.map((s) => s.rows.flatMap((r) => r.letters).length)
    ).toEqual([25, 4, 4, 4, 3]);
    expect(chapter('Vyañjana').sections[3]).toMatchObject({
      title: 'Saṃyukta',
      hint: 'conjuncts'
    });
  });

  it('expands every consonant and conjunct but not the symbols', () => {
    const rows = series();
    expect(rows).toHaveLength(37);
    expect(rows[0]).toMatchObject({
      base: 'क',
      title: 'Kaṇṭhya',
      subtitle: 'Ka-varga',
      hint: 'velar',
      columns: 5,
      letters: words('का कि की कु कू कृ कॄ कॢ कॣ के कै को कौ कं कः')
    });
    expect(rows[1]).toMatchObject({
      columns: 6,
      letters: words('खा खि खी खु खू खृ खे खै खो खौ खं खः')
    });
    expect(rows.at(-1)!.letters).toEqual(words('श्रा श्रि श्री श्रु श्रू श्रृ श्रे श्रै श्रो श्रौ श्रं श्रः'));
    expect(curriculumLetters(chapter('Guṇitākṣara'))).toHaveLength(37 * 12 + 3);
  });

  it('has no lesson twice', () => {
    const all = SANSKRIT_CURRICULUM.flatMap(curriculumLetters);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('layoutLessons', () => {
  const text = (t: string) => t;

  it('splits a chapter into its sections and rows, keeping unknown lessons in place', () => {
    const { layout, sections } = layoutLessons(words('क ख च छ य र X Y ळ ॐ'), text, SANSKRIT);
    expect(layout).toBe('grid');
    expect(sections.map((s) => s.rows.map((r) => r.lessons))).toEqual([
      [words('क ख'), words('च छ')],
      [words('य र')],
      [words('X Y')],
      [words('ळ ॐ')]
    ]);
    expect(sections[0]!.rows[0]).toMatchObject({
      title: 'Kaṇṭhya',
      subtitle: 'Ka-varga',
      hint: 'velar'
    });
    expect(sections[1]).toMatchObject({ title: 'Antaḥstha', tone: 'rose' });
  });

  it('lays Guṇitākṣara out as series', () => {
    const { layout, sections } = layoutLessons(words('का कि खा'), text, SANSKRIT);
    expect(layout).toBe('series');
    expect(sections[0]!.rows.map((r) => [r.base, r.lessons])).toEqual([
      ['क', words('का कि')],
      ['ख', words('खा')]
    ]);
  });

  it('keeps a language without a curriculum in one row', () => {
    const { sections } = layoutLessons(['a', 'b'], text, lang_list_obj.Hindi);
    expect(sections.map((s) => s.rows.map((r) => r.lessons))).toEqual([[['a', 'b']]]);
  });
});
