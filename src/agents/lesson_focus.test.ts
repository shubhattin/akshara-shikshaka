import { describe, expect, it } from 'vitest';
import {
  focusedLessonRefs,
  focusLessonInstructions,
  hasDictCandidates,
  type FocusLessonContext
} from './lesson_focus';

const lesson: FocusLessonContext = {
  id: 234,
  text: 'क',
  lang_id: 2,
  base_word_script_id: 1,
  category_name: 'Vyañjana',
  revision: 3,
  existing_words: []
};

describe('focusLessonInstructions', () => {
  it('carries the lesson, its words and the candidates', () => {
    const text = focusLessonInstructions({
      ...lesson,
      existing_words: [
        { id: 1, word: 'कमलम्', text_en: 'lotus', has_image: true, has_audio: false },
        { id: 2, word: 'कथा', text_en: 'story', has_image: false, has_audio: false }
      ],
      prefetched_candidates_text: 'कन्या\tकन्या f'
    });
    expect(text).toContain('<focused_lesson id="234" text="क">');
    expect(text).toContain('language: Sanskrit (lang_id 2); words are written in Devanagari');
    expect(text).toContain('1. कमलम् = lotus (image)');
    expect(text).toContain('2. कथा = story (no media)');
    expect(text).toContain('<dict_candidates>\nकन्या\tकन्या f\n</dict_candidates>');
    expect(text.endsWith('</focused_lesson>')).toBe(true);
  });

  it('says why there are no candidates', () => {
    const text = focusLessonInstructions({
      ...lesson,
      prefetch_error: 'DICT_MCP_API_KEY is not set'
    });
    expect(text).toContain('words in the lesson now: none yet');
    expect(text).toContain('No dictionary candidates: DICT_MCP_API_KEY is not set');
    expect(text).not.toContain('<dict_candidates>');
  });

  it('explains a numeral lesson', () => {
    expect(focusLessonInstructions({ ...lesson, text: '५' })).toContain('teaches the numeral ५');
  });
});

describe('hasDictCandidates', () => {
  it('is for the akṣaras of Sanskrit lessons', () => {
    expect(hasDictCandidates({ text: 'क', lang_id: 2 })).toBe(true);
    expect(hasDictCandidates({ text: 'क', lang_id: 3 })).toBe(false);
    for (const text of ['०', '९', '१०']) {
      expect(hasDictCandidates({ text, lang_id: 2 })).toBe(false);
    }
  });
});

describe('focusedLessonRefs', () => {
  const ref = (id: number, text: string) => ({ id, text, lang_id: 2, base_word_script_id: 1 });

  it('takes the chat’s own lesson only', () => {
    expect(focusedLessonRefs([], lesson)).toEqual({ ok: true, refs: [] });
    expect(focusedLessonRefs([ref(234, 'क')], lesson).ok).toBe(true);
    expect(focusedLessonRefs([ref(234, 'क'), ref(235, 'ख')], lesson)).toEqual({
      ok: false,
      error: expect.stringContaining('start a free chat to work on ख')
    });
  });
});
