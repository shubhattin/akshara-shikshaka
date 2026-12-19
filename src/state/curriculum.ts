import { lang_list_obj } from './lang_list';

/**
 * The curriculum of a language: its lesson categories (chapters) in order, each a list of rows of
 * lessons, written in the language's base script.
 *
 * The database stays the source of truth at runtime (`lesson_categories`, `text_lessons`); this is
 * what the seed script (`src/db/scripts/seeds/seed_sanskrit_alphabet.ts`) writes into it, and the
 * rows the akshara index on /learn groups a chapter's lessons into (e.g. one varga per row).
 */
export type CurriculumCategory = { name: string; rows: string[][] };

const row = (letters: string) => letters.trim().split(/\s+/);

/** ā … aḥ as vowel signs; ॄ ॢ ॣ (ṝ ḷ ḹ) are only taught with क. */
const VOWEL_SIGNS_FULL = row('ा ि ी ु ू ृ ॄ ॢ ॣ े ै ो ौ ं ः');
const VOWEL_SIGNS = VOWEL_SIGNS_FULL.filter((sign) => !['ॄ', 'ॢ', 'ॣ'].includes(sign));

const VYANJANA_ROWS = [
  row('क ख ग घ ङ'),
  row('च छ ज झ ञ'),
  row('ट ठ ड ढ ण'),
  row('त थ द ध न'),
  row('प फ ब भ म'),
  row('य र ल व'),
  row('श ष स ह'),
  row('क्ष ज्ञ त्र श्र')
];
const SPECIAL_SYMBOLS = row('ळ ॐ ऽ');

/**
 * Every consonant and conjunct of Vyanjana with each vowel sign, one series per row. The bare
 * consonant is left out: it is already a lesson of Vyanjana (a lesson is in one category).
 */
const EXPANSION_ROWS = VYANJANA_ROWS.flat().map((base) =>
  (base === 'क' ? VOWEL_SIGNS_FULL : VOWEL_SIGNS).map((sign) => base + sign)
);

export const SANSKRIT_CURRICULUM: CurriculumCategory[] = [
  { name: 'Svara', rows: [row('अ आ इ ई उ ऊ ऋ ॠ ऌ ॡ ए ऐ ओ औ अं अः')] },
  { name: 'Vyanjana', rows: [...VYANJANA_ROWS, SPECIAL_SYMBOLS] },
  { name: 'Expansions', rows: EXPANSION_ROWS },
  { name: 'Sankhya', rows: [row('० १ २ ३ ४ ५ ६ ७ ८ ९')] }
];

/** Curricula by language id. */
const CURRICULA = new Map([[lang_list_obj.Sanskrit, SANSKRIT_CURRICULUM]]);

const rowCache = new Map<number, Map<string, string>>();

/**
 * The curriculum row of each lesson text of a language (`"<category>:<row>"`), to group a
 * chapter's lessons by. Texts outside the curriculum have no row.
 */
export const lessonRowsOf = (lang_id: number): Map<string, string> => {
  let rows = rowCache.get(lang_id);
  if (!rows) {
    rows = new Map(
      (CURRICULA.get(lang_id) ?? []).flatMap((category, c) =>
        category.rows.flatMap((texts, r) => texts.map((text) => [text, `${c}:${r}`] as const))
      )
    );
    rowCache.set(lang_id, rows);
  }
  return rows;
};

/**
 * Splits a chapter's lessons (in order) into runs of the same curriculum row. Lessons outside
 * the curriculum keep their place, in a run of their own.
 */
export const groupLessonsByRow = <T>(
  lessons: readonly T[],
  textOf: (lesson: T) => string,
  lang_id: number
): T[][] => {
  const rows = lessonRowsOf(lang_id);
  const groups: T[][] = [];
  let prevRow: string | undefined | null = null;
  for (const lesson of lessons) {
    const rowKey = rows.get(textOf(lesson));
    if (groups.length === 0 || rowKey !== prevRow) groups.push([]);
    groups.at(-1)!.push(lesson);
    prevRow = rowKey;
  }
  return groups;
};
