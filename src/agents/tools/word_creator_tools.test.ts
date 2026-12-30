import { Effect, Layer } from 'effect';
import { describe, expect, it } from 'vitest';
import { answeringDatabase } from '~/agents/server/fake_database';
import { createDictEvidence } from '~/agents/word_creator/dict_evidence';
import type { ProposeLessonWordsInput } from '~/agents/word_creator/schemas';
import { DictClient, type FindWordsResponse } from '~/effect/dict';
import { DictError } from '~/effect/errors';
import { findDictWords, lookupDictWord } from './dict_tools';
import {
  createWordCreatorSession,
  proposalToModelText,
  proposeLessonWords
} from './propose_lesson_words';

const CANDIDATES: FindWordsResponse = {
  query: 'क',
  slp1: 'ka',
  effective_mode: 'prefix',
  tier_used: 'tier1',
  total_candidates: 5485,
  words: [
    {
      stem: 'कमल',
      slp1: 'kamala',
      nominatives: [{ form: 'कमलम्', linga: 'napumsaka', vacana: 'eka', source: 'vidyut' }],
      match_position: 'prefix',
      score: 14,
      commonness: 0.5,
      dict_count: 6,
      in_ashtadhyayi_shabda: true,
      dicts: ['apte'],
      glosses: [{ dict: 'apte', headword: 'कमल', gloss: 'A lotus' }]
    }
  ]
};
const failure = (message: string) =>
  DictError.make({ operation: 'test', reason: 'TOOL_ERROR', message });

/** A dictionary that knows अग्नि, declines कमल, and finds no article #404. */
const dictionary = (words: Effect.Effect<FindWordsResponse, DictError>) => {
  let finds = 0;
  const layer = Layer.succeed(DictClient)({
    findWordsByAkshara: () =>
      Effect.suspend(() => {
        finds += 1;
        return words;
      }),
    searchDictionaries: ({ query, mode = 'sa' }) =>
      Effect.succeed({
        query,
        mode,
        results: [
          {
            dict: 'apte',
            dict_name: 'Apte',
            total: 1,
            entries: [{ id: 1, headword: mode === 'en' ? 'fire' : 'अग्नि', match: 'form', text: '' }]
          }
        ],
        forms: [],
        did_you_mean: [],
        more_dicts: []
      }),
    getEntry: (id) => Effect.fail(failure(`No entry ${id}`)),
    vidyutDecline: ({ stem, linga }) =>
      Effect.succeed({
        stem,
        linga,
        rows: [
          { vibhakti: 'प्रथमा', eka: ['कमलम्'], dvi: ['कमले'], bahu: ['कमलानि'] },
          { vibhakti: 'तृतीया', eka: ['कमलेन'], dvi: [], bahu: [] }
        ]
      }),
    getServerInfo: () =>
      Effect.succeed({
        endpoint: 'https://dict.test/api/mcp',
        configured: true,
        connected: true,
        server_name: 'sans-dict',
        tools: []
      })
  });
  return { layer, finds: () => finds };
};

describe('find_dict_words', () => {
  it('answers with the compact table and remembers what it showed', async () => {
    const evidence = createDictEvidence();
    const output = await Effect.runPromise(
      findDictWords({ akshara: 'क' }, evidence).pipe(
        Effect.provide(dictionary(Effect.succeed(CANDIDATES)).layer)
      )
    );
    expect(output).toEqual({
      query: 'क',
      effective_mode: 'prefix',
      tier_used: 'tier1',
      total_candidates: 5485,
      returned: 1,
      candidates_text: expect.stringContaining('कमल\tकमलम् n')
    });
    expect(evidence.has('कमलम्')).toBe(true);
  });
});

describe('lookup_dict_word', () => {
  const lookup = (input: Parameters<typeof lookupDictWord>[0]) => {
    const evidence = createDictEvidence();
    return Effect.runPromise(
      lookupDictWord(input, evidence).pipe(
        Effect.match({
          onSuccess: (value) => ({ value, error: undefined, evidence }),
          onFailure: (error) => ({ value: undefined, error, evidence })
        }),
        Effect.provide(dictionary(Effect.succeed(CANDIDATES)).layer)
      )
    );
  };

  it('does several things in one call, and keeps what worked', async () => {
    const { value, evidence } = await lookup({
      query: ' अग्निः ',
      entry_id: 404,
      decline: { stem: 'कमल', linga: 'napumsaka' }
    });
    expect(value?.search?.query).toBe('अग्निः');
    expect(value?.entry).toBeUndefined();
    expect(value?.declension?.rows).toHaveLength(2);
    expect(value?.errors).toEqual(['No entry 404']);
    expect(['अग्निः', 'कमलम्', 'कमलेन'].map(evidence.has)).toEqual([true, true, false]);
  });

  it('fails when nothing worked, or nothing was asked', async () => {
    expect((await lookup({ entry_id: 404 })).error).toMatchObject({ message: 'No entry 404' });
    expect((await lookup({ query: ' ' })).error).toMatchObject({ _tag: 'BadRequestError' });
  });

  it('does not take English headwords for Sanskrit words', async () => {
    const { evidence } = await lookup({ query: 'fire', mode: 'en' });
    expect(evidence.has('fire')).toBe(false);
  });
});

describe('propose_lesson_words', () => {
  const input = (word: string, lesson_id = 234): ProposeLessonWordsInput => ({
    lesson_id,
    words: [{ word, text_en: 'lotus', recommended: true }],
    summary: 'One word'
  });
  const LESSON = {
    id: 234,
    text: 'क',
    lang_id: 2,
    base_word_script_id: 1,
    category_name: null,
    revision: 1
  };
  const answers = {
    'agents.get_lessons': [LESSON],
    'agents.get_lesson_words': [
      { lesson_id: 234, id: 1, word: 'कमलम्', text_en: 'lotus', image_id: null, audio_id: null }
    ],
    'agents.cross_lesson_matches': []
  };
  const saved = { ...answers, 'agents.record_lesson_proposal': [] };
  const propose = (
    proposal: ProposeLessonWordsInput,
    session: ReturnType<typeof createWordCreatorSession>,
    database: Record<string, readonly unknown[]>,
    dict = dictionary(Effect.succeed(CANDIDATES))
  ) =>
    Effect.runPromise(
      proposeLessonWords(proposal, session).pipe(
        Effect.provide(Layer.merge(answeringDatabase(database), dict.layer))
      )
    );

  it('checks a free chat’s lesson against the dictionary, asking it once', async () => {
    const dict = dictionary(Effect.succeed(CANDIDATES));
    const session = createWordCreatorSession('c1', null);
    // a refused proposal is not recorded: that operation has no answer here
    const refused = await propose(input('कमल'), session, answers, dict);
    expect(refused.ok).toBe(false);
    expect(proposalToModelText(refused)).toMatch(/refused[\s\S]*- "कमल" is a bare stem/);
    const accepted = await propose(input('कमलम्'), session, saved, dict);
    expect(accepted.ok).toBe(true);
    expect(accepted.words[0]).toMatchObject({ in_dict: true, already_in_lesson: true });
    expect(proposalToModelText(accepted)).toMatch(/Proposed 1 words[\s\S]*Already in this lesson/);
    expect(dict.finds()).toBe(1);
  });

  it('checks a focused chat’s against what it was given', async () => {
    const dict = dictionary(Effect.succeed(CANDIDATES));
    const focusLesson = { ...LESSON, existing_words: [], prefetched_candidates: CANDIDATES };
    const session = createWordCreatorSession('c1', focusLesson);
    expect((await propose(input('कमल'), session, answers, dict)).ok).toBe(false);
    expect(dict.finds()).toBe(0);
    const other = await propose(input('कमलम्', 9), session, answers, dict);
    expect(other).toMatchObject({ ok: false, lesson_id: 234 });
  });

  it('still proposes without the dictionary, and says so', async () => {
    const dict = dictionary(Effect.fail(failure('no such akṣara')));
    const output = await propose(input('कमलम्'), createWordCreatorSession('c1', null), saved, dict);
    expect(output.ok).toBe(true);
    expect(output.warnings).toContain('Words not checked against the dictionary: no such akṣara');
  });
});
