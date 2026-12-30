import { describe, expect, it } from 'vitest';
import { LESSON_WORD_MEANING_MAX_LENGTH } from '~/util/lesson_word_limits';
import { createDictEvidence } from './dict_evidence';
import {
  buildPlaqueFallbackProposal,
  buildSankhyaProposal,
  plaqueAksharaFromWord,
  SANKHYA_CATALOG
} from './sankhya_catalog';
import type { ProposeLessonWordsOutput } from './schemas';
import { validateLessonWordsProposal } from './validate';

const DIGITS = [...'०१२३४५६७८९'];
const lessonOf = (text: string) => ({ id: 7, text, base_word_script_id: 1, lang_id: 2 });

/** What the agent's own validator says of the same words. */
const validated = (output: ProposeLessonWordsOutput) =>
  validateLessonWordsProposal({
    input: { lesson_id: output.lesson_id, words: output.words, summary: output.summary },
    lesson: { ...lessonOf(output.lesson_text), existing_words: [] },
    evidence: createDictEvidence(),
    crossLesson: new Map()
  });

const sankhya = (digit: string, existing?: readonly string[]) => {
  const output = buildSankhyaProposal(lessonOf(digit), existing);
  if (!output) throw new Error(`No proposal for ${digit}`);
  return output;
};

describe('buildSankhyaProposal', () => {
  it('covers the ten digits and nothing else', () => {
    expect(Object.keys(SANKHYA_CATALOG).sort()).toEqual(DIGITS);
  });

  it.each(DIGITS)('proposes valid number words for %s', (digit) => {
    const output = sankhya(digit);
    expect(output).toMatchObject({
      ok: true,
      lesson_id: 7,
      lesson_text: digit,
      base_word_script_id: 1,
      lang_id: 2,
      errors: [],
      warnings: []
    });
    // one word is the counting form; the other genders are for the admin to add
    expect(output.words.map((word) => word.recommended)).toEqual(
      output.words.map((_, index) => index === 0)
    );
    for (const word of output.words) {
      expect(word.word).toBe(word.word.normalize('NFC'));
      expect(word.text_en.length).toBeGreaterThan(0);
      expect(word.text_en.length).toBeLessThanOrEqual(LESSON_WORD_MEANING_MAX_LENGTH);
      expect(word.match_position).toBeNull();
      expect(word.already_in_lesson).toBe(false);
    }

    const checked = validated(output);
    expect(checked.errors).toEqual([]);
    expect(checked.words.map((word) => word.syllable_count)).toEqual(
      output.words.map((word) => word.syllable_count)
    );
  });

  it('has the genders of a number', () => {
    expect(sankhya('३').words.map((word) => [word.word, word.text_en])).toEqual([
      ['त्रीणि', 'three'],
      ['त्रयः', 'three (masculine)'],
      ['तिस्रः', 'three (feminine)']
    ]);
  });

  it('marks the words the lesson already has', () => {
    const output = sankhya(' १ ', [' एकः ', 'कमलम्']);
    expect(output.words.map((word) => word.already_in_lesson)).toEqual([false, true, false]);
  });

  it.each(['क', 'ॡ', '१०', '1', '', 'constructor'])('has nothing for %j', (text) => {
    expect(buildSankhyaProposal(lessonOf(text))).toBeNull();
  });
});

describe('buildPlaqueFallbackProposal', () => {
  it.each([
    ['कॣ', 'कॣ-कारः', 'the letter kḹ'],
    ['ङॄ', 'ङॄ-कारः', 'the letter ṅṝ'],
    ['ॡ', 'ॡ-कारः', 'the letter ḹ']
  ])('names the letter %s', async (text, word, text_en) => {
    const output = await buildPlaqueFallbackProposal(lessonOf(text));
    expect(output).toEqual({
      ok: true,
      lesson_id: 7,
      lesson_text: text,
      base_word_script_id: 1,
      lang_id: 2,
      summary: 'No common Sanskrit words found; deterministic letter plaque proposed.',
      words: [
        {
          word,
          text_en,
          recommended: true,
          is_letter_plaque: true,
          syllable_count: 3,
          match_position: 'plaque',
          matched_indices: [0],
          already_in_lesson: false,
          in_dict: false,
          cross_lesson_match: null,
          warnings: []
        }
      ],
      errors: [],
      warnings: []
    });
    // the same item the agent's plaque would give
    expect(validated(output).errors).toEqual([]);
    expect(validated(output).words).toEqual(output.words);
  });

  it('takes the reading given, and knows the plaque is there already', async () => {
    const output = await buildPlaqueFallbackProposal(lessonOf(' ॡ '), {
      iast: ' l̥̄ ',
      existingWords: ['ॡ-कारः']
    });
    expect(output.words[0]).toMatchObject({
      word: 'ॡ-कारः',
      text_en: 'the letter l̥̄',
      already_in_lesson: true
    });
  });
});

describe('plaqueAksharaFromWord', () => {
  it('takes the akṣara the word names, else the lesson’s', () => {
    expect(plaqueAksharaFromWord('कॣ-कारः', 'क')).toBe('कॣ');
    expect(plaqueAksharaFromWord(' ॡ-कारः ', 'क')).toBe('ॡ');
    expect(plaqueAksharaFromWord('-कारः', ' ङॄ ')).toBe('ङॄ');
    expect(plaqueAksharaFromWord('कमलम्', ' ङॄ ')).toBe('ङॄ');
  });
});
