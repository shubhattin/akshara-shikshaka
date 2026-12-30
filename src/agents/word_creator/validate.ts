import { get_script_from_id, lang_list_obj, type script_list_type } from '~/state/lang_list';
import {
  countSyllables,
  matchLessonAkshara,
  segmentAksharas,
  type AksharaMatch
} from '~/util/akshara_matcher';
import { LESSON_WORD_MEANING_MAX_LENGTH } from '~/util/lesson_word_limits';
import type { DictEvidence } from './dict_evidence';
import {
  MAX_RECOMMENDED_WORDS,
  type ProposeLessonWordsInput,
  type ProposeLessonWordsOutput,
  type ValidatedWordProposalItem,
  type WordCrossLessonMatch,
  type WordProposalItem
} from './schemas';

/** Digits of any script: the Saṅkhyā lessons (०–९) teach a numeral, not an akṣara. */
export const isNumeralLesson = (lessonText: string) => /^\p{Nd}+$/u.test(lessonText.trim());

export const isSanskritLesson = (lesson: { lang_id: number }) =>
  lesson.lang_id === lang_list_obj.Sanskrit;

/** The name of the letter itself, for an akṣara no real word shows: कॣ-कारः */
export const letterPlaqueWord = (lessonText: string) =>
  `${lessonText.trim()}-कारः`.normalize('NFC');

const SCRIPT_CHARS = {
  Devanagari: /\p{scx=Devanagari}/u,
  Telugu: /\p{scx=Telugu}/u,
  Tamil: /\p{scx=Tamil}/u,
  'Tamil-Extended': /\p{scx=Tamil}/u,
  Bengali: /\p{scx=Bengali}/u,
  Kannada: /\p{scx=Kannada}/u,
  Gujarati: /\p{scx=Gujarati}/u,
  Malayalam: /\p{scx=Malayalam}/u,
  Odia: /\p{scx=Oriya}/u,
  Sinhala: /\p{scx=Sinhala}/u,
  Normal: /\p{scx=Latin}/u,
  Romanized: /\p{scx=Latin}/u,
  Gurumukhi: /\p{scx=Gurmukhi}/u
} as const satisfies Record<script_list_type, RegExp>;

/** What does not belong in a word of the script: other scripts, digits, spaces, punctuation. */
function strayCharacters(word: string, scriptId: number): string[] {
  const script = get_script_from_id(scriptId);
  const ofScript = SCRIPT_CHARS[script];
  const belongs = (char: string) =>
    (/[\p{L}\p{M}]/u.test(char) && ofScript.test(char)) ||
    /[\u200c\u200d]/.test(char) ||
    // க² க³ க⁴
    (script === 'Tamil-Extended' && /[²³⁴]/.test(char));
  return [...new Set([...word].filter((char) => !belongs(char)))];
}

/** Lessons whose akṣara words hardly ever start with, so finding it inside one is expected. */
const isFoundInsideWords = (lessonText: string) =>
  // ङ ञ ण ळ, a final visarga or a consonant without its vowel
  /^[ङञणळ]|[ः्]$/u.test(lessonText.trim().normalize('NFC'));

export type LessonForWords = {
  id: number;
  text: string;
  lang_id: number;
  base_word_script_id: number;
  existing_words: readonly { word: string }[];
};

type Context = {
  lesson: LessonForWords;
  evidence: DictEvidence;
  /** Words of the lesson now (NFC) */
  existing: ReadonlySet<string>;
  /** By NFC word */
  crossLesson: ReadonlyMap<string, WordCrossLessonMatch>;
};

type Position = ValidatedWordProposalItem['match_position'];

function positionOf(match: AksharaMatch, isPlaque: boolean, isNumeral: boolean): Position {
  if (isPlaque) return 'plaque';
  return isNumeral ? null : match.position;
}

/** Everything wrong with how one word is written or chosen. */
function wordErrors(
  item: WordProposalItem,
  word: string,
  match: AksharaMatch,
  { lesson, evidence }: Context
): string[] {
  if (word === '') return ['A word is blank.'];
  const plaque = letterPlaqueWord(lesson.text);
  if (item.is_letter_plaque) {
    return word === plaque ? [] : [`"${word}": a letter plaque must be written "${plaque}".`];
  }
  if (word === plaque) return [`"${word}" is a letter plaque: set is_letter_plaque to true.`];

  const stray = strayCharacters(word, lesson.base_word_script_id);
  if (stray.length > 0) {
    const script = get_script_from_id(lesson.base_word_script_id);
    return [
      `"${word}" must be one word in ${script} only; remove ${stray.map((char) => JSON.stringify(char)).join(', ')}.`
    ];
  }
  const errors: string[] = [];
  if (!isNumeralLesson(lesson.text) && !match.matched) {
    errors.push(`"${word}" does not have the lesson's akṣara ${lesson.text}.`);
  }
  const nominatives = evidence.nominativesOfBareStem(word);
  if (nominatives) {
    errors.push(
      `"${word}" is a bare stem: use its nominative singular (${nominatives.slice(0, 4).join(' / ')}).`
    );
  }
  return errors;
}

function meaningErrors(word: string, text_en: string): string[] {
  if (text_en === '') return [`"${word}" needs an English meaning.`];
  return text_en.length > LESSON_WORD_MEANING_MAX_LENGTH
    ? [
        `The meaning of "${word}" is ${text_en.length} characters long; the limit is ${LESSON_WORD_MEANING_MAX_LENGTH}.`
      ]
    : [];
}

function wordWarnings(item: ValidatedWordProposalItem, { lesson, evidence }: Context): string[] {
  const warnings: string[] = [];
  if (item.syllable_count === 1) warnings.push('1-syllable word');
  if (item.syllable_count >= 5) warnings.push(`Long word (${item.syllable_count} syllables)`);
  if (item.already_in_lesson) warnings.push('Already in this lesson');
  if (item.cross_lesson_match) {
    warnings.push(`Also used in lesson ${item.cross_lesson_match.lesson_text}`);
  }
  // before the dictionary has answered once, its silence says nothing about the word
  if (!item.in_dict && !item.is_letter_plaque && evidence.consulted()) {
    warnings.push('Not found in dictionary candidates');
  }
  if (item.text_en.split(',').length > 2) warnings.push('Multiple senses');
  if (item.match_position === 'contains' && !isFoundInsideWords(lesson.text)) {
    warnings.push('Contains match (not word-initial)');
  }
  return warnings;
}

function checkWord(item: WordProposalItem, context: Context) {
  const word = item.word.trim().normalize('NFC');
  const text_en = item.text_en.trim();
  const note = item.note?.trim();
  const match = matchLessonAkshara(word, context.lesson.text);
  const isPlaque = item.is_letter_plaque === true && word === letterPlaqueWord(context.lesson.text);
  const checked: ValidatedWordProposalItem = {
    word,
    text_en,
    recommended: item.recommended,
    note: note || undefined,
    is_letter_plaque: item.is_letter_plaque || undefined,
    syllable_count: countSyllables(word),
    match_position: positionOf(match, isPlaque, isNumeralLesson(context.lesson.text)),
    matched_indices: isPlaque
      ? segmentAksharas(context.lesson.text.trim()).map((_, index) => index)
      : match.matchedIndices,
    already_in_lesson: context.existing.has(word),
    in_dict: context.evidence.has(word),
    cross_lesson_match: context.crossLesson.get(word) ?? null,
    warnings: []
  };
  checked.warnings = wordWarnings(checked, context);
  return {
    checked,
    errors: [...wordErrors(item, word, match, context), ...meaningErrors(word, text_en)]
  };
}

function duplicateErrors(words: readonly { word: string }[]): string[] {
  const all = words.map(({ word }) => word).filter((word) => word !== '');
  const repeated = new Set(all.filter((word, index) => all.indexOf(word) !== index));
  return [...repeated].map((word) => `"${word}" is proposed more than once.`);
}

/**
 * Check a proposal for a lesson. Mistakes the agent can fix are `errors` and refuse it (all of
 * them at once, so one more call is enough); what the admin should merely know is a warning.
 */
export function validateLessonWordsProposal(args: {
  input: ProposeLessonWordsInput;
  /** The lesson proposals may be for: a focused chat's, else the one the proposal names */
  lesson: LessonForWords;
  evidence: DictEvidence;
  /** The proposed words in other lessons of the language, by NFC word */
  crossLesson: ReadonlyMap<string, WordCrossLessonMatch>;
  /** Why the dictionary could not be asked about this lesson, if it could not */
  dictError?: string;
}): ProposeLessonWordsOutput {
  const { input, lesson, evidence, crossLesson, dictError } = args;
  const context: Context = {
    lesson,
    evidence,
    crossLesson,
    existing: new Set(lesson.existing_words.map(({ word }) => word.trim().normalize('NFC')))
  };
  const checks = input.words.map((item) => checkWord(item, context));
  const words = checks.map(({ checked }) => checked);
  const reason = input.no_words_reason?.trim();

  const errors: string[] = [];
  if (input.lesson_id !== lesson.id) {
    errors.push(
      `This chat works only on lesson #${lesson.id} (${lesson.text}); it cannot propose words for lesson #${input.lesson_id}.`
    );
  }
  if (words.length === 0 && !reason) {
    errors.push('Propose at least one word, or say in no_words_reason why there is none.');
  }
  errors.push(...checks.flatMap((check) => check.errors), ...duplicateErrors(words));
  const recommended = words.filter((word) => word.recommended).length;
  if (recommended > MAX_RECOMMENDED_WORDS) {
    errors.push(
      `${recommended} words are recommended; mark only the best ${MAX_RECOMMENDED_WORDS} at most.`
    );
  }

  const warnings: string[] = [];
  if (words.length > 0 && words.length < 4) warnings.push('Fewer than 4 words available');
  if (dictError) warnings.push(`Words not checked against the dictionary: ${dictError}`);

  return {
    ok: errors.length === 0,
    lesson_id: lesson.id,
    lesson_text: lesson.text,
    base_word_script_id: lesson.base_word_script_id,
    lang_id: lesson.lang_id,
    summary: input.summary.trim(),
    no_words_reason: words.length === 0 ? reason : undefined,
    words,
    errors,
    warnings
  };
}
