import { lang_list_obj } from './lang_list';

/**
 * The curriculum of a language: its lesson categories (chapters) in order, written in the
 * language's base script.
 *
 * The database stays the source of truth at runtime (`lesson_categories`, `text_lessons`); this is
 * what the seed script (`src/db/scripts/seeds/seed_sanskrit_alphabet.ts`) writes into it, and the
 * layout (sections, labels, colours) the akshara index on /learn shows a chapter's lessons in.
 */
export type CurriculumCategory = {
  name: string;
  /**
   * `grid`: every lesson at once, a line per row, in labelled sections.
   * `series`: one row (a consonant's series) at a time, picked from a chart of its consonants.
   */
  layout: 'grid' | 'series';
  sections: CurriculumSection[];
};
/** Colour of a section, as in the Lipi Lekhika typing chart. */
export type Tone = 'sky' | 'rose' | 'emerald' | 'amber' | 'violet';
export type CurriculumSection = {
  title?: string;
  hint?: string;
  tone: Tone;
  rows: CurriculumRow[];
};
export type CurriculumRow = {
  letters: string[];
  /** primary label of the row, e.g. Kaṇṭhya */
  title?: string;
  /** secondary label beneath the title, e.g. Ka-varga */
  subtitle?: string;
  /** short English gloss, e.g. velar */
  hint?: string;
  /** the most lessons on a line on wide screens */
  columns?: number;
  /** `series` rows: the consonant the series is of, and its line in the consonant chart */
  base?: string;
  line?: number;
};

const split = (letters: string) => letters.trim().split(/\s+/);

/** ā … aḥ as vowel signs, the 12 of every consonant but क (no ॄ ॢ ॣ: ṝ ḷ ḹ). */
const VOWEL_SIGNS = split('ा ि ी ु ू ृ े ै ो ौ ं ः');
/** क alone also takes ॄ ॢ ॣ (ṝ ḷ ḹ), after ृ, to show the rare signs once. */
const FULL_VOWEL_SIGNS = split('ा ि ी ु ू ृ ॄ ॢ ॣ े ै ो ौ ं ः');
const signsOf = (base: string) => (base === 'क' ? FULL_VOWEL_SIGNS : VOWEL_SIGNS);
/**
 * Even lines of a series at every width: 12 signs make two lines of 6, क's 15 three lines of 5
 * (6 would leave a short last line of 3).
 */
const seriesColumns = (count: number) => (count % 6 === 0 ? 6 : 5);

/** The consonants and conjuncts, in sections: the vargas, antaḥstha, ūṣma, saṃyukta. */
const CONSONANT_SECTIONS: CurriculumSection[] = [
  {
    tone: 'rose',
    rows: [
      { title: 'Kaṇṭhya', subtitle: 'Ka-varga', hint: 'velar', letters: split('क ख ग घ ङ') },
      { title: 'Tālavya', subtitle: 'Ca-varga', hint: 'palatal', letters: split('च छ ज झ ञ') },
      { title: 'Mūrdhanya', subtitle: 'Ṭa-varga', hint: 'retroflex', letters: split('ट ठ ड ढ ण') },
      { title: 'Dantya', subtitle: 'Ta-varga', hint: 'dental', letters: split('त थ द ध न') },
      { title: 'Oṣṭhya', subtitle: 'Pa-varga', hint: 'labial', letters: split('प फ ब भ म') }
    ]
  },
  { title: 'Antaḥstha', hint: 'semivowels', tone: 'rose', rows: [{ letters: split('य र ल व') }] },
  { title: 'Ūṣma', hint: 'sibilants', tone: 'rose', rows: [{ letters: split('श ष स ह') }] },
  {
    title: 'Saṃyukta',
    hint: 'conjuncts',
    tone: 'emerald',
    rows: [{ letters: split('क्ष ज्ञ त्र श्र') }]
  }
];

/**
 * Every consonant and conjunct with each vowel sign, one series per row. The bare consonant is
 * left out: it is already a lesson of Vyañjana (a lesson is in one category).
 */
const EXPANSION_SECTIONS: CurriculumSection[] = CONSONANT_SECTIONS.map(({ rows, ...section }) => ({
  ...section,
  rows: rows.flatMap(({ letters, title, subtitle, hint }, line) =>
    letters.map((base) => {
      const signs = signsOf(base);
      return {
        base,
        line,
        title,
        subtitle,
        hint,
        columns: seriesColumns(signs.length),
        letters: signs.map((sign) => base + sign)
      };
    })
  )
}));

export const SANSKRIT_CURRICULUM: CurriculumCategory[] = [
  {
    name: 'Svara',
    layout: 'grid',
    sections: [
      { tone: 'sky', rows: [{ columns: 8, letters: split('अ आ इ ई उ ऊ ऋ ॠ ऌ ॡ ए ऐ ओ औ अं अः') }] }
    ]
  },
  {
    name: 'Vyañjana',
    layout: 'grid',
    sections: [
      ...CONSONANT_SECTIONS,
      {
        title: 'Symbols',
        hint: 'ḷa, oṃ, avagraha',
        tone: 'amber',
        rows: [{ letters: split('ळ ॐ ऽ') }]
      }
    ]
  },
  { name: 'Guṇitākṣara', layout: 'series', sections: EXPANSION_SECTIONS },
  {
    name: 'Saṅkhyā',
    layout: 'grid',
    sections: [{ tone: 'violet', rows: [{ columns: 10, letters: split('० १ २ ३ ४ ५ ६ ७ ८ ९') }] }]
  }
];

/** Every lesson text of a category, in order. */
export const curriculumLetters = (category: CurriculumCategory) =>
  category.sections.flatMap((section) => section.rows.flatMap((row) => row.letters));

/** Curricula by language id. */
const CURRICULA = new Map([[lang_list_obj.Sanskrit, SANSKRIT_CURRICULUM]]);

type Place = {
  category: CurriculumCategory;
  sectionKey: string;
  section: CurriculumSection;
  rowKey: string;
  row: CurriculumRow;
};
const placeCache = new Map<number, Map<string, Place>>();

/** Where each lesson text of a language sits in its curriculum. */
const placesOf = (lang_id: number): Map<string, Place> => {
  let places = placeCache.get(lang_id);
  if (!places) {
    places = new Map();
    for (const [c, category] of (CURRICULA.get(lang_id) ?? []).entries()) {
      for (const [s, section] of category.sections.entries()) {
        for (const [r, row] of section.rows.entries()) {
          for (const text of row.letters) {
            places.set(text, {
              category,
              sectionKey: `${c}:${s}`,
              section,
              rowKey: `${c}:${s}:${r}`,
              row
            });
          }
        }
      }
    }
    placeCache.set(lang_id, places);
  }
  return places;
};

export type LessonRow<T> = Omit<CurriculumRow, 'letters'> & { key: string; lessons: T[] };
export type LessonSection<T> = Omit<CurriculumSection, 'rows'> & {
  key: string;
  rows: LessonRow<T>[];
};
export type LessonLayout<T> = {
  layout: CurriculumCategory['layout'];
  sections: LessonSection<T>[];
};

/**
 * Lays a chapter's lessons (in order) out as its curriculum does: runs of the same row, in runs
 * of the same section. Lessons outside the curriculum keep their place, in a section of their
 * own.
 */
const OTHER_SECTION: CurriculumSection = { tone: 'violet', rows: [] };

/** The start of a section of the layout: the section's labels, without its lessons. */
const newSection = <T>(place: Place | undefined, index: number): LessonSection<T> => {
  const { rows: _, ...section } = place?.section ?? OTHER_SECTION;
  return { ...section, key: place?.sectionKey ?? `other:${index}`, rows: [] };
};

/** The start of a row of the layout: the row's labels, without its lessons. */
const newRow = <T>(place: Place | undefined, sectionKey: string): LessonRow<T> => {
  const { letters: _, ...row } = place?.row ?? { letters: [] };
  return { ...row, key: place?.rowKey ?? `${sectionKey}:row`, lessons: [] };
};

export const layoutLessons = <T>(
  lessons: readonly T[],
  textOf: (lesson: T) => string,
  lang_id: number
): LessonLayout<T> => {
  const places = placesOf(lang_id);
  const sections: LessonSection<T>[] = [];
  let layout: CurriculumCategory['layout'] | null = null;
  let prev: Place | undefined | null = null;
  for (const lesson of lessons) {
    const place = places.get(textOf(lesson));
    layout ??= place?.category.layout ?? null;
    const first = prev === null;
    if (first || place?.sectionKey !== prev?.sectionKey) {
      sections.push(newSection<T>(place, sections.length));
    }
    const section = sections.at(-1)!;
    if (first || place?.rowKey !== prev?.rowKey) section.rows.push(newRow<T>(place, section.key));
    section.rows.at(-1)!.lessons.push(lesson);
    prev = place;
  }
  return { layout: layout ?? 'grid', sections };
};
