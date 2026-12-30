import { countSyllables, segmentAksharas } from '~/util/akshara_matcher';
import type { ProposeLessonWordsOutput, ValidatedWordProposalItem } from './schemas';
import { letterPlaqueWord } from './validate';

/**
 * Word proposals that need no agent: the number words of the Saṅkhyā lessons (०–९), and the letter
 * plaque of an akṣara no Sanskrit word shows. Pure: runs in the browser and on the server.
 */

export type SankhyaWord = {
  readonly word: string;
  readonly text_en: string;
  /** The form used for counting; the other genders are there for the admin to add */
  readonly recommended: boolean;
};

export const SANKHYA_CATALOG = {
  '०': [{ word: 'शून्यम्', text_en: 'zero', recommended: true }],
  '१': [
    { word: 'एकम्', text_en: 'one', recommended: true },
    { word: 'एकः', text_en: 'one (masculine)', recommended: false },
    { word: 'एका', text_en: 'one (feminine)', recommended: false }
  ],
  '२': [
    { word: 'द्वे', text_en: 'two', recommended: true },
    { word: 'द्वौ', text_en: 'two (masculine)', recommended: false }
  ],
  '३': [
    { word: 'त्रीणि', text_en: 'three', recommended: true },
    { word: 'त्रयः', text_en: 'three (masculine)', recommended: false },
    { word: 'तिस्रः', text_en: 'three (feminine)', recommended: false }
  ],
  '४': [
    { word: 'चत्वारि', text_en: 'four', recommended: true },
    { word: 'चत्वारः', text_en: 'four (masculine)', recommended: false },
    { word: 'चतस्रः', text_en: 'four (feminine)', recommended: false }
  ],
  '५': [{ word: 'पञ्च', text_en: 'five', recommended: true }],
  '६': [{ word: 'षट्', text_en: 'six', recommended: true }],
  '७': [{ word: 'सप्त', text_en: 'seven', recommended: true }],
  '८': [{ word: 'अष्ट', text_en: 'eight', recommended: true }],
  '९': [{ word: 'नव', text_en: 'nine', recommended: true }]
} as const satisfies Record<string, readonly SankhyaWord[]>;

export type SankhyaDigit = keyof typeof SANKHYA_CATALOG;

const isSankhyaDigit = (text: string): text is SankhyaDigit => Object.hasOwn(SANKHYA_CATALOG, text);

/** The lesson a proposal is built for. */
export type ProposalLesson = {
  id: number;
  text: string;
  base_word_script_id: number;
  lang_id: number;
};

const nfc = (text: string) => text.trim().normalize('NFC');

const proposalOf = (
  lesson: ProposalLesson,
  summary: string,
  words: ValidatedWordProposalItem[]
): ProposeLessonWordsOutput => ({
  ok: true,
  lesson_id: lesson.id,
  lesson_text: lesson.text,
  base_word_script_id: lesson.base_word_script_id,
  lang_id: lesson.lang_id,
  summary,
  words,
  errors: [],
  warnings: []
});

/** The number words of a digit lesson; null for any other lesson. */
export function buildSankhyaProposal(
  lesson: ProposalLesson,
  existingWords: readonly string[] = []
): ProposeLessonWordsOutput | null {
  const digit = lesson.text.trim();
  if (!isSankhyaDigit(digit)) return null;
  const existing = new Set(existingWords.map(nfc));
  const catalog: readonly SankhyaWord[] = SANKHYA_CATALOG[digit];
  const words = catalog.map((entry): ValidatedWordProposalItem => {
    const word = nfc(entry.word);
    return {
      word,
      text_en: entry.text_en,
      recommended: entry.recommended,
      syllable_count: countSyllables(word),
      // a numeral is not in its word
      match_position: null,
      matched_indices: [],
      already_in_lesson: existing.has(word),
      in_dict: false,
      cross_lesson_match: null,
      warnings: []
    };
  });
  return proposalOf(lesson, `Sanskrit number words for ${digit}.`, words);
}

/** The one-entry proposal of an akṣara no real word shows: `कॣ-कारः`, "the letter kḹ". */
export async function buildPlaqueFallbackProposal(
  lesson: ProposalLesson,
  options: { iast?: string; existingWords?: readonly string[] } = {}
): Promise<ProposeLessonWordsOutput> {
  const akshara = nfc(lesson.text);
  const word = letterPlaqueWord(akshara);
  const iast = options.iast?.trim() || (await toIast(akshara));
  const existing = new Set((options.existingWords ?? []).map(nfc));
  return proposalOf(
    lesson,
    'No common Sanskrit words found; deterministic letter plaque proposed.',
    [
      {
        word,
        text_en: `the letter ${iast}`,
        recommended: true,
        is_letter_plaque: true,
        syllable_count: countSyllables(word),
        match_position: 'plaque',
        matched_indices: segmentAksharas(akshara).map((_, index) => index),
        already_in_lesson: existing.has(word),
        in_dict: false,
        cross_lesson_match: null,
        warnings: []
      }
    ]
  );
}

async function toIast(akshara: string): Promise<string> {
  // loaded on first use: digit lessons and the plaque renderer never transliterate
  const { transliterate } = await import('lipilekhika');
  return (await transliterate(akshara, 'Devanagari', 'IAST')).trim();
}

const PLAQUE_WORD = /^(.+)-कारः$/u;

/** The akṣara to draw on a plaque: what its word names (`कॣ-कारः` → `कॣ`), else the lesson's. */
export function plaqueAksharaFromWord(word: string, lessonText: string): string {
  return PLAQUE_WORD.exec(nfc(word))?.[1]?.trim() || nfc(lessonText);
}
