import { describe, expect, it } from 'vitest';
import { LESSON_WORD_MEANING_MAX_LENGTH } from '~/util/lesson_word_limits';
import { createDictEvidence } from './dict_evidence';
import type { WordCrossLessonMatch, WordProposalItem } from './schemas';
import { validateLessonWordsProposal, type LessonForWords } from './validate';

const lessonOf = (text: string, over: Partial<LessonForWords> = {}): LessonForWords => ({
  id: 234,
  text,
  lang_id: 2,
  base_word_script_id: 1,
  existing_words: [],
  ...over
});

const item = (
  word: string,
  text_en = 'thing',
  over: Partial<WordProposalItem> = {}
): WordProposalItem => ({
  word,
  text_en,
  recommended: false,
  ...over
});

const candidate = (stem: string, ...nominatives: string[]) => ({
  stem,
  slp1: '',
  nominatives: nominatives.map((form) => ({
    form,
    linga: null,
    vacana: 'eka',
    source: 'vidyut'
  })),
  match_position: 'prefix' as const,
  score: 1,
  commonness: 1,
  dict_count: 1,
  in_ashtadhyayi_shabda: true,
  dicts: [],
  glosses: []
});

/** The dictionary's answer for क, as far as these tests need it. */
const KA = [
  candidate('कमल', 'कमलम्', 'कमलः'),
  candidate('कथा', 'कथा', 'कथा'),
  candidate('कन्या', 'कन्या'),
  candidate('कपि', 'कपिः')
];

const check = (
  words: WordProposalItem[],
  options: {
    lesson?: LessonForWords;
    lesson_id?: number;
    no_words_reason?: string;
    candidates?: ReturnType<typeof candidate>[] | null;
    crossLesson?: Map<string, WordCrossLessonMatch>;
    dictError?: string;
  } = {}
) => {
  const lesson = options.lesson ?? lessonOf('क');
  const evidence = createDictEvidence();
  if (options.candidates !== null) evidence.addCandidates({ words: options.candidates ?? KA });
  return validateLessonWordsProposal({
    input: {
      lesson_id: options.lesson_id ?? lesson.id,
      words,
      no_words_reason: options.no_words_reason,
      summary: ' Words for the lesson. '
    },
    lesson,
    evidence,
    crossLesson: options.crossLesson ?? new Map(),
    dictError: options.dictError
  });
};

describe('a good proposal', () => {
  it('passes with every word described', () => {
    const output = check([
      item(' कमलम् ', ' lotus ', { recommended: true, note: ' Easy to draw ' }),
      item('कथा', 'story'),
      item('कन्या', 'girl'),
      item('कपिः', 'monkey')
    ]);
    expect(output).toMatchObject({
      ok: true,
      lesson_id: 234,
      lesson_text: 'क',
      lang_id: 2,
      base_word_script_id: 1,
      summary: 'Words for the lesson.',
      errors: [],
      warnings: []
    });
    expect(output.words[0]).toEqual({
      word: 'कमलम्',
      text_en: 'lotus',
      recommended: true,
      note: 'Easy to draw',
      is_letter_plaque: undefined,
      syllable_count: 3,
      match_position: 'prefix',
      matched_indices: [0],
      already_in_lesson: false,
      in_dict: true,
      cross_lesson_match: null,
      warnings: []
    });
  });

  it('normalizes to NFC instead of refusing', () => {
    // ळ typed as ल + nukta; NFC has it as one letter
    const typed = 'ना\u0932\u093cि';
    const { ok, words } = check([item(typed)], { lesson: lessonOf('ना'), candidates: [] });
    expect(ok).toBe(true);
    expect(words[0]?.word).toBe(typed.normalize('NFC'));
  });
});

describe('refused proposals', () => {
  const errorsOf = (...args: Parameters<typeof check>) => {
    const output = check(...args);
    expect(output.ok).toBe(output.errors.length === 0);
    return output.errors;
  };

  it('refuses another lesson than the chat’s', () => {
    expect(errorsOf([item('कथा')], { lesson_id: 9 })).toEqual([
      expect.stringMatching(/only on lesson #234 .*lesson #9/)
    ]);
  });

  it('refuses no words without a reason, and takes a reason', () => {
    expect(errorsOf([])).toHaveLength(1);
    expect(errorsOf([], { no_words_reason: '  ' })).toHaveLength(1);
    const output = check([], { lesson: lessonOf('कॣ'), no_words_reason: 'No genuine word' });
    expect(output).toMatchObject({ ok: true, words: [], no_words_reason: 'No genuine word' });
    expect(output.warnings).toEqual([]);
  });

  it.each([
    ['Latin letters', 'कमala'],
    ['ASCII digits', 'कमलम्2'],
    ['Devanagari digits', 'कमलम्२'],
    ['a space', 'कमलं पुष्पम्'],
    ['a danda', 'कमलम्।'],
    ['a hyphen', 'कमल-पुष्पम्'],
    ['another script', 'కమలం']
  ])('refuses %s in a word', (_what, word) => {
    expect(errorsOf([item(word)])).toEqual([
      expect.stringMatching(/must be one word in Devanagari/)
    ]);
  });

  it('refuses blank words and blank or too long meanings', () => {
    const longest = 'x'.repeat(LESSON_WORD_MEANING_MAX_LENGTH);
    expect(errorsOf([item('  ')])).toEqual(['A word is blank.']);
    expect(errorsOf([item('कथा', ' ')])).toEqual([expect.stringContaining('needs an English')]);
    expect(errorsOf([item('कथा', longest)])).toEqual([]);
    expect(errorsOf([item('कथा', `${longest}x`)])).toEqual([
      expect.stringContaining('101 characters')
    ]);
  });

  it('refuses a word twice, once per word, however it was typed', () => {
    expect(errorsOf([item('कथा'), item(' कथा'), item('कथा')])).toEqual([
      '"कथा" is proposed more than once.'
    ]);
  });

  it('refuses words without the lesson’s akṣara', () => {
    expect(errorsOf([item('किरणः')])).toEqual([expect.stringContaining("lesson's akṣara क")]);
    expect(errorsOf([item('कमलम्')], { lesson: lessonOf('कि') })).toHaveLength(1);
    expect(errorsOf([item('यज्ञः')], { lesson: lessonOf('ञ'), candidates: [] })).toHaveLength(1);
  });

  it('refuses a bare stem and gives its nominatives', () => {
    expect(errorsOf([item('कमल')])).toEqual([
      '"कमल" is a bare stem: use its nominative singular (कमलम् / कमलः).'
    ]);
    // the nominative is the same as the stem
    expect(errorsOf([item('कथा')])).toEqual([]);
  });

  it('takes a stem that needs no ending', () => {
    const adverb = candidate('कदा');
    expect(errorsOf([item('कदा')], { lesson: lessonOf('क'), candidates: [adverb] })).toEqual([]);
    // one reading is a noun, the other an indeclinable
    for (const candidates of [
      [adverb, candidate('कदा', 'कदाः')],
      [candidate('कदा', 'कदाः'), adverb]
    ]) {
      expect(errorsOf([item('कदा')], { candidates })).toEqual([]);
    }
    // the stem of one candidate is the nominative of another
    expect(
      errorsOf([item('करी')], { candidates: [candidate('करी', 'करीः'), candidate('करिन्', 'करी')] })
    ).toEqual([]);
  });

  it('refuses more than six recommended words', () => {
    const words = ['कथा', 'कन्या', 'कपिः', 'कमलम्', 'कलशः', 'करः', 'कविः'];
    const recommend = (count: number) =>
      words.map((word, index) => item(word, 'thing', { recommended: index < count }));
    expect(errorsOf(recommend(6))).toEqual([]);
    expect(errorsOf(recommend(7))).toEqual([expect.stringContaining('7 words are recommended')]);
  });

  it('lists every mistake at once', () => {
    expect(errorsOf([item('कमल', ''), item('खगः')])).toHaveLength(3);
  });
});

describe('the letter plaque', () => {
  const lesson = lessonOf('कॣ');
  const plaque = item('कॣ-कारः', 'the letter kḹ', { is_letter_plaque: true });

  it('is taken for the lesson’s own akṣara', () => {
    const output = check([plaque], { lesson, candidates: [] });
    expect(output.ok).toBe(true);
    expect(output.words[0]).toMatchObject({
      match_position: 'plaque',
      matched_indices: [0],
      is_letter_plaque: true,
      in_dict: false,
      warnings: []
    });
    expect(output.warnings).toEqual(['Fewer than 4 words available']);
  });

  it('must be marked, and be exactly that', () => {
    const errors = (word: WordProposalItem) => check([word], { lesson, candidates: [] }).errors;
    expect(errors({ ...plaque, is_letter_plaque: false })).toEqual([
      expect.stringContaining('set is_letter_plaque')
    ]);
    expect(errors({ ...plaque, word: 'क-कारः' })).toEqual([
      expect.stringContaining('must be written "कॣ-कारः"')
    ]);
  });
});

describe('warnings', () => {
  const warningsOf = (...args: Parameters<typeof check>) => {
    const output = check(...args);
    expect(output.errors).toEqual([]);
    return output.words.map((word) => word.warnings);
  };

  it('tells the length', () => {
    const lesson = lessonOf('ख');
    const candidates = [candidate('ख', 'खम्'), candidate('खगपतिवाहन', 'खगपतिवाहनः')];
    expect(warningsOf([item('खम्'), item('खगपतिवाहनः')], { lesson, candidates })).toEqual([
      ['1-syllable word'],
      ['Long word (7 syllables)']
    ]);
  });

  it('tells a word the lesson already has', () => {
    const lesson = lessonOf('क', { existing_words: [{ word: 'कथा' }] });
    const output = check([item('कथा')], { lesson });
    expect(output.words[0]).toMatchObject({
      already_in_lesson: true,
      warnings: ['Already in this lesson']
    });
  });

  it('points to the same word in another lesson, with its media', () => {
    const match: WordCrossLessonMatch = {
      lesson_id: 5,
      lesson_text: 'था',
      word_id: 77,
      text_en: 'story',
      image_id: 3,
      audio_id: null
    };
    const output = check([item('कथा', 'story')], { crossLesson: new Map([['कथा', match]]) });
    expect(output.words[0]).toMatchObject({
      cross_lesson_match: match,
      warnings: ['Also used in lesson था']
    });
  });

  it('tells a word the dictionary did not show, once it was asked', () => {
    expect(warningsOf([item('कदली')])).toEqual([['Not found in dictionary candidates']]);
    const unasked = check([item('कदली')], { candidates: null, dictError: 'no key' });
    expect(unasked.words[0]).toMatchObject({ in_dict: false, warnings: [] });
    expect(unasked.warnings).toEqual([
      'Fewer than 4 words available',
      'Words not checked against the dictionary: no key'
    ]);
  });

  it('counts several senses', () => {
    expect(warningsOf([item('कथा', 'story, tale')])).toEqual([[]]);
    expect(warningsOf([item('कथा', 'story, tale, fable')])).toEqual([['Multiple senses']]);
  });

  it('tells when the akṣara is only inside, unless the lesson’s is meant to be', () => {
    const inside = 'Contains match (not word-initial)';
    const cases = [
      ['क', 'बकः', [inside]],
      ['ङ', 'गङ्गा', []],
      ['ञ', 'पञ्चमः', []],
      ['ण', 'वीणा', []],
      ['कः', 'एकः', []]
    ] as const;
    for (const [text, word, expected] of cases) {
      const lesson = lessonOf(text);
      const candidates = [candidate(word, word)];
      expect(warningsOf([item(word)], { lesson, candidates }), `${word} for ${text}`).toEqual([
        expected
      ]);
    }
  });
});

describe('other lessons', () => {
  it('matches no akṣara for a numeral lesson', () => {
    const output = check([item('एकम्', 'one')], {
      lesson: lessonOf('१'),
      candidates: null
    });
    expect(output.ok).toBe(true);
    expect(output.words[0]).toMatchObject({
      match_position: null,
      matched_indices: [],
      warnings: []
    });
  });

  it('checks words in the script of the lesson', () => {
    const telugu = lessonOf('క', { lang_id: 4, base_word_script_id: 2 });
    expect(check([item('కమలం')], { lesson: telugu, candidates: null }).ok).toBe(true);
    expect(check([item('कमलम्')], { lesson: telugu, candidates: null }).errors[0]).toContain(
      'Telugu only'
    );
  });
});

describe('dictionary evidence', () => {
  it('takes a headword’s plain nominative as found', () => {
    const evidence = createDictEvidence();
    expect(evidence.consulted()).toBe(false);
    evidence.addForms(['अग्नि', 'कमल']);
    expect(evidence.consulted()).toBe(true);
    expect(['अग्निः', 'कमलम्', 'अग्नि'].map(evidence.has)).toEqual([true, true, true]);
    expect(evidence.has('अग्नी')).toBe(false);
    // a headword alone does not say what its nominative is
    expect(evidence.nominativesOfBareStem('कमल')).toBeNull();
  });
});
