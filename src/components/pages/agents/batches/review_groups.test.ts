import { describe, expect, it } from 'vitest';
import { baseTexts } from '~/agents/gesture_creator/base_strokes';
import {
  compareSigns,
  defaultReviewView,
  groupByBase,
  groupBySign,
  groupProposals,
  signLabel,
  splitAkshara,
  type GroupableItem
} from './review_groups';

const DEVANAGARI = 1;
const TELUGU = 2;
const KANNADA = 3;
const MALAYALAM = 4;
const BENGALI = 5;
const GUJARATI = 6;
const ODIA = 7;

const DEVANAGARI_SIGNS = ['ा', 'ि', 'ी', 'ु', 'ू', 'ृ', 'े', 'ै', 'ो', 'ौ', 'ं', 'ः'];

/** Items with ids in the order given (the order the server sends them). */
function items(
  script_id: number,
  texts: string[],
  extra: (text: string, i: number) => Partial<GroupableItem> = () => ({})
): GroupableItem[] {
  return texts.map((text, i) => ({ id: script_id * 1000 + i, text, script_id, ...extra(text, i) }));
}

const texts = (list: readonly GroupableItem[]) => list.map((item) => item.text);
const shuffle = <T>(list: readonly T[]): T[] =>
  // a fixed "shuffle": odd indices reversed after the even ones
  [...list.filter((_, i) => i % 2 === 0), ...list.filter((_, i) => i % 2 === 1).reverse()];

describe('splitAkshara', () => {
  it('splits a consonant and its vowel sign', () => {
    expect(splitAkshara('कि')).toEqual({ base: 'क', sign: 'ि' });
    expect(splitAkshara('कः')).toEqual({ base: 'क', sign: 'ः' });
    expect(splitAkshara('क्षा')).toEqual({ base: 'क्ष', sign: 'ा' });
    expect(splitAkshara('श्रृ')).toEqual({ base: 'श्र', sign: 'ृ' });
  });

  it('agrees with baseTexts on the shortest base', () => {
    for (const text of ['का', 'क्षौ', 'కి', 'ಕೀ', 'കൊ', 'কো', 'કૈ', 'କୌ', 'कों']) {
      expect(splitAkshara(text)?.base).toBe(baseTexts(text.normalize('NFC')).at(-1));
    }
  });

  it('takes every trailing mark as the sign', () => {
    expect(splitAkshara('कों')).toEqual({ base: 'क', sign: 'ों' });
    expect(splitAkshara('कँ')).toEqual({ base: 'क', sign: 'ँ' });
    expect(splitAkshara('क्')).toEqual({ base: 'क', sign: '्' });
  });

  it('keeps a nukta with its consonant', () => {
    expect(splitAkshara('क\u093C')).toBeNull();
    expect(splitAkshara('क\u093Cा')).toEqual({ base: 'क\u093C', sign: 'ा' });
    // precomposed क़ (U+0958) normalizes to क + nukta
    expect(splitAkshara('\u0958ि')).toEqual({ base: 'क\u093C', sign: 'ि' });
    expect(splitAkshara('ড\u09BCা')).toEqual({ base: 'ড\u09BC', sign: 'া' });
  });

  it('has no sign for bare letters, conjuncts, vowels, digits and lone signs', () => {
    for (const text of ['क', 'क्ष', 'ज्ञ', 'अ', 'ॐ', '१', 'ा', 'ाा', '', 'ക്‍']) {
      expect(splitAkshara(text)).toBeNull();
    }
  });

  it('splits the e/o signs of Dravidian and eastern scripts as one sign', () => {
    // two-part (circumfix) signs are one code point in NFC
    expect(splitAkshara('കൊ')).toEqual({ base: 'ക', sign: 'ൊ' });
    expect(splitAkshara('കൌ')).toEqual({ base: 'ക', sign: 'ൌ' });
    expect(splitAkshara('কো')).toEqual({ base: 'ক', sign: 'ো' });
    expect(splitAkshara('কৌ')).toEqual({ base: 'ক', sign: 'ৌ' });
    expect(splitAkshara('କୌ')).toEqual({ base: 'କ', sign: 'ୌ' });
    expect(splitAkshara('କୈ')).toEqual({ base: 'କ', sign: 'ୈ' });
    expect(splitAkshara('ಕೀ')).toEqual({ base: 'ಕ', sign: 'ೀ' });
    expect(splitAkshara('ಕೋ')).toEqual({ base: 'ಕ', sign: 'ೋ' });
    expect(splitAkshara('కై')).toEqual({ base: 'క', sign: 'ై' });
  });

  it('treats decomposed and composed two-part signs alike', () => {
    // ো typed as ে + া, ൊ as െ + ാ
    expect(splitAkshara('ক\u09C7\u09BE')).toEqual(splitAkshara('ক\u09CB'));
    expect(splitAkshara('ക\u0D46\u0D3E')).toEqual(splitAkshara('ക\u0D4A'));
    expect(splitAkshara('ಕ\u0CBF\u0CD5')).toEqual(splitAkshara('ಕ\u0CC0'));
  });
});

describe('compareSigns', () => {
  it('orders the Devanagari signs as a series is taught', () => {
    expect([...DEVANAGARI_SIGNS].reverse().sort(compareSigns)).toEqual(DEVANAGARI_SIGNS);
  });

  it('puts the bare base first and a longer sign after its first mark', () => {
    expect(['ो', 'ों', '', 'ा'].sort(compareSigns)).toEqual(['', 'ा', 'ो', 'ों']);
  });

  it('orders the signs of every Indic block the same way', () => {
    const telugu = ['ా', 'ి', 'ీ', 'ు', 'ూ', 'ృ', 'ె', 'ే', 'ై', 'ొ', 'ో', 'ౌ', 'ం', 'ః'];
    expect(shuffle(telugu).sort(compareSigns)).toEqual(telugu);
    const malayalam = ['ാ', 'ി', 'ീ', 'ു', 'ൂ', 'ൃ', 'െ', 'േ', 'ൈ', 'ൊ', 'ോ', 'ൌ', 'ൗ', 'ം', 'ഃ'];
    expect(shuffle(malayalam).sort(compareSigns)).toEqual(malayalam);
    const odia = ['ା', 'ି', 'ୀ', 'ୁ', 'ୂ', 'ୃ', 'େ', 'ୈ', 'ୋ', 'ୌ', 'ଂ', 'ଃ'];
    expect(shuffle(odia).sort(compareSigns)).toEqual(odia);
  });

  it('places signs outside the Indic blocks after them', () => {
    expect(['\u0DCF', 'ा'].sort(compareSigns)).toEqual(['ा', '\u0DCF']);
  });
});

describe('groupByBase', () => {
  it('gathers a Devanagari series under its consonant, in series order', () => {
    const series = ['क', 'ख'].flatMap((c) => DEVANAGARI_SIGNS.map((s) => c + s));
    const groups = groupByBase(items(DEVANAGARI, shuffle(series)));
    expect(groups.map((g) => [g.kind, g.label, g.items.length])).toEqual([
      ['base', 'क', 12],
      ['base', 'ख', 12]
    ]);
    expect(texts(groups[0]!.items)).toEqual(DEVANAGARI_SIGNS.map((s) => 'क' + s));
    expect(texts(groups[1]!.items)).toEqual(DEVANAGARI_SIGNS.map((s) => 'ख' + s));
  });

  it('orders series by lesson order when known, else as the items came', () => {
    const list = items(DEVANAGARI, ['खा', 'का', 'गा', 'कि', 'खि'], (text) => ({
      category_order: 3,
      lesson_order: { का: 1, कि: 2, खा: 13, खि: 14 }[text] ?? null
    }));
    expect(groupByBase(list).map((g) => g.label)).toEqual(['क', 'ख', 'ग']);
    // no lesson order at all: first appearance
    expect(groupByBase(items(DEVANAGARI, ['खा', 'का', 'खि'])).map((g) => g.label)).toEqual([
      'ख',
      'क'
    ]);
  });

  it('puts a chapter before a later one whatever the lesson numbers', () => {
    const list = items(DEVANAGARI, ['गा', 'का'], (text) =>
      text === 'का'
        ? { category_order: 1, lesson_order: 99 }
        : { category_order: 2, lesson_order: 1 }
    );
    expect(groupByBase(list).map((g) => g.label)).toEqual(['क', 'ग']);
  });

  it('keeps conjunct series apart from their first consonant', () => {
    const groups = groupByBase(items(DEVANAGARI, ['का', 'क्षा', 'कि', 'क्षि', 'क्ष']));
    expect(groups.map((g) => [g.label, texts(g.items)])).toEqual([
      ['क', ['का', 'कि']],
      ['क्ष', ['क्ष', 'क्षा', 'क्षि']]
    ]);
  });

  it('heads a series with its bare base, and puts other bare letters last', () => {
    const groups = groupByBase(items(DEVANAGARI, ['अ', 'कि', 'क', 'का', 'ज्ञ', '१']));
    expect(groups.map((g) => [g.kind, g.label, texts(g.items)])).toEqual([
      ['base', 'क', ['क', 'का', 'कि']],
      ['standalone', '', ['अ', 'ज्ञ', '१']]
    ]);
  });

  it('keeps scripts apart, in the order they came', () => {
    const list = [
      ...items(TELUGU, ['కా', 'కి', 'ఖా']),
      ...items(DEVANAGARI, ['का', 'कि']),
      ...items(KANNADA, ['ಕಾ', 'ಕಿ', 'ಕ'])
    ];
    expect(groupByBase(list).map((g) => [g.script_id, g.label, texts(g.items)])).toEqual([
      [TELUGU, 'క', ['కా', 'కి']],
      [TELUGU, 'ఖ', ['ఖా']],
      [DEVANAGARI, 'क', ['का', 'कि']],
      [KANNADA, 'ಕ', ['ಕ', 'ಕಾ', 'ಕಿ']]
    ]);
  });

  it('groups Malayalam, Bengali, Gujarati and Odia series with their two-part signs', () => {
    const cases: [number, string, string[]][] = [
      [MALAYALAM, 'ക', ['ാ', 'ി', 'െ', 'േ', 'ൈ', 'ൊ', 'ോ', 'ൌ', 'ം', 'ഃ']],
      [BENGALI, 'ক', ['া', 'ি', 'ী', 'ে', 'ৈ', 'ো', 'ৌ', 'ং', 'ঃ']],
      [GUJARATI, 'ક', ['ા', 'િ', 'ી', 'ુ', 'ૂ', 'ૃ', 'ે', 'ૈ', 'ો', 'ૌ', 'ં', 'ઃ']],
      [ODIA, 'କ', ['ା', 'ି', 'ୀ', 'ୁ', 'ୂ', 'ୃ', 'େ', 'ୈ', 'ୋ', 'ୌ', 'ଂ', 'ଃ']]
    ];
    for (const [script, base, signs] of cases) {
      const series = signs.map((s) => base + s);
      const groups = groupByBase(items(script, shuffle(series)));
      expect(groups).toHaveLength(1);
      expect(groups[0]!.label).toBe(base);
      expect(texts(groups[0]!.items)).toEqual(series);
    }
  });

  it('keeps nukta consonants as their own series', () => {
    const groups = groupByBase(items(DEVANAGARI, ['का', 'क\u093Cा', 'कि', 'क\u093Cि']));
    expect(groups.map((g) => [g.label, g.items.length])).toEqual([
      ['क', 2],
      ['क\u093C', 2]
    ]);
  });

  it('sorts standalone items in lesson order and keeps base series order when a bare base is present', () => {
    const order = new Map<string, { category_order: number; lesson_order: number }>([
      ['अ', { category_order: 1, lesson_order: 1 }],
      ['क', { category_order: 2, lesson_order: 1 }],
      ['ख', { category_order: 2, lesson_order: 2 }],
      ['ग', { category_order: 2, lesson_order: 3 }],
      ['का', { category_order: 3, lesson_order: 1 }],
      ['खा', { category_order: 3, lesson_order: 13 }]
    ]);
    const list = items(
      DEVANAGARI,
      ['ख', 'खा', 'ग', 'अ', 'का', 'क'],
      (text) => order.get(text) ?? {}
    );
    const groups = groupByBase(list);
    expect(groups.map((g) => [g.kind, g.label, texts(g.items)])).toEqual([
      ['base', 'क', ['क', 'का']],
      ['base', 'ख', ['ख', 'खा']],
      ['standalone', '', ['अ', 'ग']]
    ]);
  });

  it('does not let a bare base from Vyanjana pull a later series ahead of an earlier one', () => {
    const order = new Map<string, { category_order: number; lesson_order: number }>([
      ['ख', { category_order: 2, lesson_order: 2 }],
      ['का', { category_order: 3, lesson_order: 1 }],
      ['खा', { category_order: 3, lesson_order: 13 }]
    ]);
    const list = items(DEVANAGARI, ['ख', 'खा', 'का'], (text) => order.get(text) ?? {});
    expect(groupByBase(list).map((g) => g.label)).toEqual(['क', 'ख']);
  });
});

describe('groupBySign', () => {
  it('lines up one sign across consonants, signs in series order', () => {
    const series = ['क', 'ख', 'ग'].flatMap((c) => DEVANAGARI_SIGNS.map((s) => c + s));
    const groups = groupBySign(items(DEVANAGARI, series));
    expect(groups.map((g) => g.label)).toEqual(DEVANAGARI_SIGNS.map(signLabel));
    expect(texts(groups[1]!.items)).toEqual(['कि', 'खि', 'गि']);
    expect(groups.every((g) => g.kind === 'sign' && g.items.length === 3)).toBe(true);
  });

  it('orders a sign’s akṣaras as their series come', () => {
    const list = items(DEVANAGARI, ['गा', 'खि', 'का', 'खा', 'कि'], (text) => ({
      lesson_order: { का: 1, कि: 2, खा: 10, खि: 11, गा: 20 }[text] ?? null
    }));
    expect(groupBySign(list).map((g) => [g.label, texts(g.items)])).toEqual([
      ['◌ा', ['का', 'खा', 'गा']],
      ['◌ि', ['कि', 'खि']]
    ]);
  });

  it('keeps scripts apart and puts letters without a sign last', () => {
    const list = [
      ...items(DEVANAGARI, ['क', 'कि', 'खा', 'का']),
      ...items(BENGALI, ['কো', 'খো', 'ক'])
    ];
    expect(groupBySign(list).map((g) => [g.script_id, g.kind, g.label, texts(g.items)])).toEqual([
      [DEVANAGARI, 'sign', '◌ा', ['का', 'खा']],
      [DEVANAGARI, 'sign', '◌ि', ['कि']],
      [DEVANAGARI, 'standalone', '', ['क']],
      [BENGALI, 'sign', '◌ো', ['কো', 'খো']],
      [BENGALI, 'standalone', '', ['ক']]
    ]);
  });

  it('groups decomposed and composed two-part signs together', () => {
    const groups = groupBySign(items(BENGALI, ['ক\u09CB', 'খ\u09C7\u09BE']));
    expect(groups).toHaveLength(1);
    expect(groups[0]!.items).toHaveLength(2);
  });

  it('keeps multi-mark signs as their own group', () => {
    const groups = groupBySign(items(DEVANAGARI, ['को', 'कों', 'खों']));
    expect(groups.map((g) => [g.label, texts(g.items)])).toEqual([
      ['◌ो', ['को']],
      ['◌ों', ['कों', 'खों']]
    ]);
  });
});

describe('groupProposals', () => {
  it('keeps the flat view as one group in the order given when unordered, and in lesson order when known', () => {
    const list = items(DEVANAGARI, ['कि', 'अ', 'का']);
    expect(groupProposals(list, 'flat').map((g) => texts(g.items))).toEqual([['कि', 'अ', 'का']]);

    const meta = new Map<string, { category_order: number; lesson_order: number }>([
      ['अ', { category_order: 1, lesson_order: 1 }],
      ['क', { category_order: 2, lesson_order: 1 }],
      ['का', { category_order: 3, lesson_order: 1 }],
      ['खा', { category_order: 3, lesson_order: 13 }],
      ['०', { category_order: 4, lesson_order: 1 }]
    ]);
    const ordered = items(DEVANAGARI, ['खा', 'क', 'अ', 'का', '०'], (text) => meta.get(text) ?? {});
    expect(groupProposals(ordered, 'flat').map((g) => texts(g.items))).toEqual([
      ['अ', 'क', 'का', 'खा', '०']
    ]);

    expect(groupProposals([], 'flat')).toEqual([]);
    expect(groupProposals([], 'base')).toEqual([]);
    expect(groupProposals([], 'sign')).toEqual([]);
  });

  it('never loses or repeats an item', () => {
    const list = [
      ...items(DEVANAGARI, ['क', 'का', 'कि', 'क्ष', 'क्षा', 'अ', 'कों', 'क\u093Cा']),
      ...items(TELUGU, ['క', 'కా', 'అ']),
      ...items(MALAYALAM, ['കൊ', 'ക്‍'])
    ];
    for (const view of ['flat', 'base', 'sign'] as const) {
      const ids = groupProposals(list, view).flatMap((g) => g.items.map((item) => item.id));
      expect([...ids].sort((a, b) => a - b)).toEqual(list.map((item) => item.id));
    }
  });

  it('gives every group a unique key', () => {
    const list = [...items(DEVANAGARI, ['का', 'कि', 'अ']), ...items(TELUGU, ['కా', 'అ'])];
    for (const view of ['base', 'sign'] as const) {
      const keys = groupProposals(list, view).map((g) => g.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
});

describe('defaultReviewView', () => {
  it('opens by base when a series has two signed akṣaras', () => {
    expect(defaultReviewView(items(DEVANAGARI, ['का', 'कि']))).toBe('base');
    expect(defaultReviewView(items(TELUGU, ['అ', 'కా', 'ఖా', 'కీ']))).toBe('base');
  });

  it('stays flat without a series to compare', () => {
    expect(defaultReviewView([])).toBe('flat');
    expect(defaultReviewView(items(DEVANAGARI, ['क', 'ख', 'अ']))).toBe('flat');
    expect(defaultReviewView(items(DEVANAGARI, ['का', 'खि', 'क']))).toBe('flat');
  });

  it('does not join the same base across scripts', () => {
    // one Devanagari का and one का said to be of another script: no series of two
    const list = [...items(DEVANAGARI, ['का']), ...items(GUJARATI, ['का'])];
    expect(defaultReviewView(list)).toBe('flat');
  });
});
