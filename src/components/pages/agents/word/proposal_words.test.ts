import { describe, expect, it } from 'vitest';
import type { ValidatedWordProposalItem } from '~/agents/word_creator/schemas';
import {
  appliedSummary,
  meaningDiffers,
  planApply,
  proposalRows,
  revisionToExpect
} from './proposal_words';

const item = (
  word: string,
  text_en: string,
  rest: Partial<ValidatedWordProposalItem> = {}
): ValidatedWordProposalItem => ({
  word,
  text_en,
  recommended: false,
  syllable_count: 3,
  match_position: 'prefix',
  matched_indices: [0],
  already_in_lesson: false,
  in_dict: true,
  cross_lesson_match: null,
  warnings: [],
  ...rest
});

const elsewhere = {
  lesson_id: 9,
  lesson_text: 'म',
  word_id: 1,
  text_en: 'Lotus',
  image_id: 5,
  audio_id: null
};

const output = {
  lesson_text: 'क',
  words: [
    item('कमलम्', 'lotus', {
      recommended: true,
      cross_lesson_match: elsewhere,
      warnings: ['Also used in lesson म', 'Multiple senses']
    }),
    item('कथा', 'story', { recommended: true }),
    item('कपिः', 'monkey')
  ]
};
const picks = (rows: ReturnType<typeof proposalRows>) => rows.map((row) => row.picked);

describe('proposalRows', () => {
  it('picks the recommended words the lesson lacks', () => {
    expect(picks(proposalRows(output, {}, []))).toEqual([true, true, false]);
    // the lesson as it is now, not as it was when they were proposed
    const rows = proposalRows(output, {}, [{ word: 'कथा'.normalize('NFD') }]);
    expect(picks(rows)).toEqual([true, false, false]);
    expect(rows[1]?.in_lesson).toBe(true);
  });

  it('picks the recommended words when the lesson has every one', () => {
    expect(picks(proposalRows(output, {}, output.words))).toEqual([true, true, false]);
  });

  it('preserves existing hand-written meanings until the admin edits them', () => {
    const rows = proposalRows(output, {}, [{ word: 'कथा', text_en: 'epic tale' }]);
    expect(rows[1]?.existingTextEn).toBe('epic tale');
    expect(rows[1]?.text_en).toBe('epic tale');
    const edited = proposalRows(output, { 1: { text_en: 'story' } }, [
      { word: 'कथा', text_en: 'epic tale' }
    ]);
    expect(edited[1]?.text_en).toBe('story');
  });

  it('goes by the proposal until the lesson is loaded', () => {
    const words = [{ ...output.words[0]!, already_in_lesson: true }, output.words[1]!];
    expect(picks(proposalRows({ ...output, words }, {}, null))).toEqual([false, true]);
  });

  it('says what can be reused, and leaves out warnings the badges say', () => {
    const [row] = proposalRows(output, {}, []);
    expect(row?.reusable).toEqual({ image: true, audio: false });
    expect(row?.warnings).toEqual(['Multiple senses']);
    expect(meaningDiffers(elsewhere, 'lotus')).toBe(false);
    expect(meaningDiffers(elsewhere, 'water')).toBe(true);
  });

  it('describes an edited word anew', () => {
    const rows = proposalRows(output, { 0: { word: 'कः' }, 1: { word: 'गजः' } }, []);
    expect(rows[0]).toMatchObject({
      wordEdited: true,
      syllable_count: 1,
      match_position: 'prefix',
      lacks_akshara: false,
      reusable: null,
      warnings: []
    });
    expect(rows[1]?.lacks_akshara).toBe(true);
  });

  it('reports only picked words that cannot be saved', () => {
    const rows = proposalRows(
      output,
      { 0: { text_en: ' ' }, 1: { word: 'कपिः' }, 2: { picked: true } },
      []
    );
    expect(rows.map((row) => row.error)).toEqual([
      'Needs an English meaning',
      null,
      'Picked twice'
    ]);
    expect(proposalRows(output, { 2: { word: '' } }, [])[2]?.error).toBeNull();
  });
});

describe('planApply', () => {
  const lesson = [{ word: 'कथा' }, { word: 'कविः' }];
  const rows = proposalRows(output, { 1: { picked: true, text_en: ' tale ' } }, lesson);

  it('appends what the lesson lacks', () => {
    expect(planApply(rows, 'append', lesson)).toEqual({
      words: [
        { word: 'कमलम्', text_en: 'lotus' },
        { word: 'कथा', text_en: 'tale' }
      ],
      count: 1,
      skipped: ['कथा'],
      removed: [],
      hasErrors: false
    });
  });

  it('names the words replacing drops', () => {
    expect(planApply(rows, 'replace', lesson)).toMatchObject({
      count: 2,
      skipped: [],
      removed: ['कविः']
    });
    const unpicked = rows.map((row) => ({ ...row, picked: false }));
    expect(planApply(unpicked, 'replace', lesson).removed).toEqual([]);
  });
});

describe('revisionToExpect', () => {
  it('is the older of what the card and the editor show', () => {
    expect(revisionToExpect(4, undefined)).toBe(4);
    expect(revisionToExpect(5, 4)).toBe(4);
    expect(revisionToExpect(4, 5)).toBe(4);
  });
});

describe('appliedSummary', () => {
  it('names only what happened', () => {
    const none = { added_count: 4, removed_count: 0, skipped_words: [], reused_media_count: 0 };
    expect(appliedSummary(none)).toBe('+4 added');
    expect(
      appliedSummary({ ...none, removed_count: 1, skipped_words: ['कथा'], reused_media_count: 1 })
    ).toBe('+4 added · 1 removed · 1 already there · reused 1 image/audio file');
  });
});
