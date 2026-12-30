import { describe, expect, it } from 'vitest';
import {
  countSyllables,
  highlightAksharaClusters,
  matchLessonAkshara,
  segmentAksharas,
  transliterateWordClusters
} from './akshara_matcher';

/** The word with its highlighted runs in brackets. */
const marked = (...args: Parameters<typeof highlightAksharaClusters>) =>
  highlightAksharaClusters(...args)
    .map((part) => (part.highlighted ? `[${part.text}]` : part.text))
    .join('');
const matchedClusters = (word: string, lesson: string, options?: { allowConjunct?: boolean }) => {
  const { clusters, matchedIndices } = matchLessonAkshara(word, lesson, options);
  return matchedIndices.map((idx) => clusters[idx]);
};

describe('segmentAksharas', () => {
  it.each([
    ['कमलम्', ['क', 'म', 'ल', 'म्']],
    ['गङ्गा', ['ग', 'ङ्गा']],
    ['पञ्चमः', ['प', 'ञ्च', 'मः']],
    ['अग्निः', ['अ', 'ग्निः']],
    ['इंद्रधनुः', ['इं', 'द्र', 'ध', 'नुः']],
    ['कॢप्तः', ['कॢ', 'प्तः']],
    ['शंकरः', ['शं', 'क', 'रः']],
    ['उष्ट्रः', ['उ', 'ष्ट्रः']],
    ['ऊर्जा', ['ऊ', 'र्जा']],
    ['ऌ-कारः', ['ऌ', '-', 'का', 'रः']],
    ['सोऽहम्', ['सो', 'ऽ', 'ह', 'म्']],
    ['चाँद', ['चाँ', 'द']],
    ['', []]
  ])('%s', (word, clusters) => {
    expect(segmentAksharas(word)).toEqual(clusters);
  });

  it('keeps a nukta with its letter, composed or not', () => {
    expect(segmentAksharas('\u095bमीन')).toEqual(['\u091c\u093c', 'मी', 'न']);
    expect(segmentAksharas('\u091c\u093cमीन')).toEqual(['\u091c\u093c', 'मी', 'न']);
  });

  it('joins across ZWJ, but not across ZWNJ, which shows the virama', () => {
    expect(segmentAksharas('क्\u200dष')).toEqual(['क्\u200dष']);
    expect(segmentAksharas('क्\u200cष')).toEqual(['क्\u200c', 'ष']);
  });

  it('reads other scripts', () => {
    expect(segmentAksharas('గఙ్గా')).toEqual(['గ', 'ఙ్గా']);
    expect(segmentAksharas('ইংদ্রধনুঃ')).toEqual(['ইং', 'দ্র', 'ধ', 'নুঃ']);
    expect(segmentAksharas('𑆓𑆕𑇀𑆓𑆳')).toEqual(['𑆓', '𑆕𑇀𑆓𑆳']);
  });

  it('stacks in Tamil and Sinhala only what those scripts stack', () => {
    expect(segmentAksharas('அக்நிஃ')).toEqual(['அ', 'க்', 'நிஃ']);
    expect(segmentAksharas('வ்ருக்ஷஃ')).toEqual(['வ்', 'ரு', 'க்ஷஃ']);
    expect(segmentAksharas('අග්නිඃ')).toEqual(['අ', 'ග්', 'නිඃ']);
    expect(segmentAksharas('ශ්\u200dරී')).toEqual(['ශ්\u200dරී']);
  });
});

describe('countSyllables', () => {
  it.each([
    // every lesson word in use
    ...'अश्वः अद्रिः अजः अग्निः आप्तः इभः इक्षुः इन्दुः ईष्वः उष्ट्रः ऊर्मिः ऊर्णः ऊरुः ऊर्जा ऋषिः ऋतुः ऋतम् कॢप्तः एकम् एतत्'
      .split(' ')
      .map((word) => [word, 2] as const),
    ...'अचलः आकाशः आदित्यः आलयः ईश्वरः ईशानी ईषिरः उदकम् उदरम् उद्यानम् उलूकः ऊर्मिला ऋग्वेदः ॠ-कारः ऌ-कारः एरंडः एकाकी'
      .split(' ')
      .map((word) => [word, 3] as const),
    ['आंजनेयः', 4],
    ['इंद्रधनुः', 4],
    ['एषणिका', 4],
    ['कमलम्', 3],
    ['खम्', 1],
    ['वाक्', 1],
    ['सोऽहम्', 2],
    ['kamalam', 0],
    ['', 0]
  ] as const)('%s = %i', (word, count) => {
    expect(countSyllables(word)).toBe(count);
  });
});

describe('matchLessonAkshara', () => {
  it('matches the whole akṣara only', () => {
    expect(matchLessonAkshara('कमलम्', 'क')).toEqual({
      matched: true,
      position: 'prefix',
      matchedIndices: [0],
      clusters: ['क', 'म', 'ल', 'म्']
    });
    expect(matchLessonAkshara('नरकम्', 'क')).toMatchObject({
      position: 'contains',
      matchedIndices: [2]
    });
    for (const word of ['काकी', 'क्तम्', 'वाक्', 'अर्केण', 'खगः']) {
      expect(matchLessonAkshara(word, 'क')).toMatchObject({
        matched: false,
        position: null,
        matchedIndices: []
      });
    }
    expect(matchedClusters('काकी', 'का')).toEqual(['का']);
    expect(matchedClusters('अर्कः', 'क')).toEqual([]);
  });

  it('tells क, कः and कं apart', () => {
    expect(matchedClusters('एकः', 'कः')).toEqual(['कः']);
    expect(matchedClusters('कमलम्', 'कः')).toEqual([]);
    expect(matchedClusters('कंकणम्', 'कं')).toEqual(['कं']);
    expect(matchedClusters('एकः', 'कं')).toEqual([]);
    // a bare क is preferred, a marked one is still a क
    expect(matchedClusters('कनकः', 'क')).toEqual(['क']);
    expect(matchedClusters('एकः', 'क')).toEqual(['कः']);
    expect(matchedClusters('काकः', 'क')).toEqual(['कः']);
  });

  it.each([
    ['अजः', 'अ'],
    ['आंजनेयः', 'आ'],
    ['इंद्रधनुः', 'इ'],
    ['ऋषिः', 'ऋ'],
    ['ॠ-कारः', 'ॠ'],
    ['ऌ-कारः', 'ऌ'],
    ['अंशः', 'अं'],
    ['शंकरः', 'शं']
  ])('%s starts with %s', (word, lesson) => {
    expect(matchLessonAkshara(word, lesson)).toMatchObject({
      position: 'prefix',
      matchedIndices: [0]
    });
  });

  it('falls back to the same sound for अं, अः and the rare vowels, never as a prefix', () => {
    expect(matchLessonAkshara('शंकरः', 'अं')).toMatchObject({
      position: 'contains',
      matchedIndices: [0]
    });
    expect(matchedClusters('अंहंसः', 'अं')).toEqual(['अं']);
    expect(matchedClusters('अङ्कः', 'अं')).toEqual([]);
    expect(matchedClusters('सिंहः', 'अं')).toEqual([]);
    expect(matchedClusters('अन्तःपुरम्', 'अः')).toEqual(['न्तः']);
    expect(matchedClusters('प्रातः', 'अः')).toEqual(['तः']);
    expect(matchedClusters('हरिः', 'अः')).toEqual([]);
    expect(matchLessonAkshara('कॢप्तः', 'ऌ')).toMatchObject({
      position: 'contains',
      matchedIndices: [0]
    });
    // ordinary vowels do start words: their signs are other lessons
    expect(matchedClusters('कृषिः', 'ऋ')).toEqual([]);
    expect(matchedClusters('कमलम्', 'अ')).toEqual([]);
  });

  it('finds ङ ञ ण ळ inside conjuncts, but not the ञ of ज्ञ', () => {
    expect(matchedClusters('गङ्गा', 'ङ')).toEqual(['ङ्गा']);
    expect(matchedClusters('पञ्चमः', 'ञ')).toEqual(['ञ्च']);
    expect(matchedClusters('ज्ञानम्', 'ञ')).toEqual([]);
    expect(matchedClusters('यज्ञः', 'ज्ञ')).toEqual(['ज्ञः']);
    expect(matchedClusters('ज्ञानम्', 'ज्ञ')).toEqual(['ज्ञा']);
    expect(matchedClusters('क्षीरम्', 'क्ष')).toEqual(['क्षी']);
    expect(matchedClusters('लक्ष्मीः', 'क्ष')).toEqual(['क्ष्मीः']);
    expect(matchedClusters('त्रिशूलम्', 'त्र')).toEqual(['त्रि']);
    expect(matchedClusters('श्रीः', 'श्र')).toEqual(['श्रीः']);
    expect(matchedClusters('क्षीरम्', 'क्षा')).toEqual([]);
    expect(matchedClusters('वीणा', 'ण')).toEqual(['णा']);
    expect(matchedClusters('कण्ठः', 'ण')).toEqual(['ण्ठः']);
    expect(matchedClusters('गङ्गा', 'ङ', { allowConjunct: false })).toEqual([]);
    // with a vowel sign it is an ordinary akṣara lesson
    expect(matchedClusters('कण्ठः वीणा', 'णा')).toEqual(['णा']);
  });

  it('matches a lesson ending in a virama only where the consonant has no vowel', () => {
    expect(matchedClusters('कमलम्', 'म्')).toEqual(['म्']);
    expect(matchedClusters('वाक्', 'क्')).toEqual(['क्']);
    expect(matchedClusters('भक्तः', 'क्')).toEqual(['क्तः']);
    expect(matchedClusters('कमलम्', 'क्')).toEqual([]);
  });

  it('allows any conjunct when asked to, keeping the vowel sign of the lesson', () => {
    expect(matchedClusters('भक्तः', 'क', { allowConjunct: true })).toEqual(['क्तः']);
    expect(matchedClusters('शक्तिः', 'ति', { allowConjunct: true })).toEqual(['क्तिः']);
    expect(matchedClusters('शक्तिः', 'कि', { allowConjunct: true })).toEqual([]);
    expect(matchedClusters('लक्ष्मीः', 'क्ष', { allowConjunct: true })).toEqual(['क्ष्मीः']);
  });

  it('compares normalized text, in other scripts too', () => {
    expect(matchedClusters('\u095bमीन', '\u091c\u093c')).toEqual(['\u091c\u093c']);
    expect(matchedClusters('\u095bमीन', 'ज')).toEqual([]);
    expect(matchedClusters('గఙ్గా', 'ఙ')).toEqual(['ఙ్గా']);
    expect(matchedClusters('కమలమ్', 'క')).toEqual(['క']);
  });

  it('matches nothing for an empty lesson or one of several akṣaras', () => {
    expect(matchLessonAkshara('कमलम्', ' ').matched).toBe(false);
    expect(matchLessonAkshara('कमलम्', 'कम').matched).toBe(false);
    expect(matchLessonAkshara('', 'क').matched).toBe(false);
  });
});

describe('highlightAksharaClusters', () => {
  it('never cuts through an akṣara', () => {
    expect(marked('गङ्गा', 'ङ')).toBe('ग[ङ्गा]');
    expect(marked('पञ्चमः', 'ञ')).toBe('प[ञ्च]मः');
    expect(marked('कमलम्', 'क')).toBe('[क]मलम्');
    expect(marked('काकः', 'क')).toBe('का[कः]');
    // manually added words without an exact inherent-a match still highlight the whole akṣara
    expect(marked('किरणः', 'क')).toBe('[कि]रणः');
    expect(marked('सिंहः', 'स')).toBe('[सिं]हः');
    expect(marked('काकी', 'क')).toBe('[काकी]');
    expect(marked('ज्ञानम्', 'ज्ञ')).toBe('[ज्ञा]नम्');
    expect(marked('ज्ञानम्', 'ञ')).toBe('ज्ञानम्');
    expect(marked('अग्निः', 'अ')).toBe('[अ]ग्निः');
  });

  it('marks the same akṣara in another script', () => {
    const shown = { word: 'గఙ్గా', clusters: ['గ', 'ఙ్గా'] };
    expect(marked('गङ्गा', 'ङ', shown)).toBe('గ[ఙ్గా]');
    // Tamil writes इं as two letters
    expect(marked('इंद्रधनुः', 'इ', { word: 'இம்த்ரதநுஃ', clusters: ['இம்', 'த்ர', 'த', 'நுஃ'] })).toBe(
      '[இம்]த்ரதநுஃ'
    );
  });

  it.each([
    ['do not add up to the word', { word: 'గఙ్గా', clusters: ['గ', 'ఙ్గ'] }],
    ['are not one per akṣara', { word: 'గఙ్గా', clusters: ['గఙ్గా'] }],
    ['would cut through an akṣara', { word: 'గఙ్గా', clusters: ['గఙ్', 'గా'] }]
  ])('leaves the word whole when the shown akṣaras %s', (_why, shown) => {
    expect(highlightAksharaClusters('गङ्गा', 'ङ', shown)).toEqual([
      { text: 'గఙ్గా', highlighted: false }
    ]);
  });
});

describe('transliterateWordClusters', () => {
  it('asks once, and gives each word its own akṣaras', async () => {
    const asked: string[][] = [];
    const shown = await transliterateWordClusters(['गजः', '', 'खम्'], (texts) => {
      asked.push(texts);
      return texts.map((text) => `<${text}>`);
    });
    expect(asked).toEqual([['गजः', '', 'खम्', 'ग', 'जः', 'ख', 'म्']]);
    expect(shown).toEqual([
      { word: '<गजः>', clusters: ['<ग>', '<जः>'] },
      { word: '<>', clusters: [] },
      { word: '<खम्>', clusters: ['<ख>', '<म्>'] }
    ]);
  });
});
