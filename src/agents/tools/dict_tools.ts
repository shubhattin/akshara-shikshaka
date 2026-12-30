import { tool } from 'ai';
import { Effect } from 'effect';
import { z } from 'zod';
import { DICT_CANDIDATES_LIMIT } from '~/agents/server/lessons';
import type { DictEvidence } from '~/agents/word_creator/dict_evidence';
import {
  FindDictWordsInputSchema,
  LookupDictWordInputSchema,
  type FindDictWordsInput,
  type FindDictWordsOutput,
  type LookupDictWordInput,
  type LookupDictWordOutput
} from '~/agents/word_creator/schemas';
import {
  compactFindWordsResponse,
  DictClient,
  formatCompactCandidatesForPrompt
} from '~/effect/dict';
import { BadRequestError, type DictError } from '~/effect/errors';
import { runToolEffect } from './run_tool_effect';

/** Articles per dictionary: each is up to 400 characters, from up to 8 dictionaries. */
const LOOKUP_LIMIT = 2;

export const findDictWords = Effect.fn('agents.find_dict_words')(function* (
  { akshara, mode, allow_conjunct, limit }: FindDictWordsInput,
  evidence: DictEvidence
) {
  const dict = yield* DictClient;
  const response = yield* dict.findWordsByAkshara({
    q: akshara,
    mode: mode ?? 'prefer_prefix',
    allow_conjunct,
    limit: limit ?? DICT_CANDIDATES_LIMIT,
    with_nominative: true
  });
  evidence.addCandidates(response);
  const output: FindDictWordsOutput = {
    query: response.query,
    effective_mode: response.effective_mode,
    tier_used: response.tier_used,
    total_candidates: response.total_candidates,
    returned: response.words.length,
    candidates_text: formatCompactCandidatesForPrompt(compactFindWordsResponse(response))
  };
  return output;
});

/** The nominative singulars of a declension: what a lesson word made from the stem looks like. */
const PRATHAMA = 'प्रथमा';

export const lookupDictWord = Effect.fn('agents.lookup_dict_word')(function* (
  { query, mode, dicts, entry_id, decline }: LookupDictWordInput,
  evidence: DictEvidence
) {
  const dict = yield* DictClient;
  const errors: DictError[] = [];
  /** One part failing (an unknown id, a stem it cannot decline) keeps the others' answers. */
  const attempt = <A>(part: Effect.Effect<A, DictError>) =>
    part.pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          errors.push(error);
          return undefined;
        })
      )
    );
  const text = query?.trim();
  const parts = {
    search: text
      ? attempt(dict.searchDictionaries({ query: text, mode, dicts, limit: LOOKUP_LIMIT }))
      : Effect.undefined,
    entry: entry_id === undefined ? Effect.undefined : attempt(dict.getEntry(entry_id)),
    declension: decline ? attempt(dict.vidyutDecline(decline)) : Effect.undefined
  };
  const { search, entry, declension } = yield* Effect.all(parts, { concurrency: 'unbounded' });

  if (!search && !entry && !declension) {
    return yield* Effect.fail(
      errors[0] ?? BadRequestError.make({ message: 'Give a query, an entry_id or decline' })
    );
  }
  // an English search lists English headwords, which vouch for no Sanskrit word
  const headwords =
    mode === 'en'
      ? []
      : (search?.results ?? []).flatMap((group) => group.entries.map(({ headword }) => headword));
  evidence.addForms([
    ...headwords,
    ...(search?.forms ?? []).flatMap(({ form, lemma }) => [form, lemma]),
    ...(entry ? [entry.headword] : []),
    ...(declension?.rows ?? [])
      .filter(({ vibhakti }) => vibhakti === PRATHAMA)
      .flatMap(({ eka }) => eka)
  ]);
  const output: LookupDictWordOutput = {
    search,
    entry,
    declension,
    errors: errors.map(({ message }) => message)
  };
  return output;
});

/** The Word Creator's dictionary tools for one reply; what they find lands in `evidence`. */
export function createDictTools(evidence: DictEvidence) {
  return {
    find_dict_words: tool<FindDictWordsInput, FindDictWordsOutput>({
      description:
        'Find common Sanskrit words that show an akṣara, in the dictionaries. Returns a table, best first: stem, nominative singular per gender, where the akṣara is, commonness and a short gloss. The first candidates for the lesson are usually in your context already; call it to search wider (another mode, conjuncts, a higher limit).',
      inputSchema: FindDictWordsInputSchema,
      outputSchema: z.custom<FindDictWordsOutput>(),
      execute: (input) => runToolEffect(findDictWords(input, evidence)),
      toModelOutput: ({ output }) => ({ type: 'text', value: output.candidates_text })
    }),
    lookup_dict_word: tool<LookupDictWordInput, LookupDictWordOutput>({
      description:
        'Check one word in the Sanskrit dictionaries: look it up (query), read one full article (entry_id), decline a stem for its nominative singular (decline), or several of these in one call.',
      inputSchema: LookupDictWordInputSchema,
      outputSchema: z.custom<LookupDictWordOutput>(),
      execute: (input) => runToolEffect(lookupDictWord(input, evidence))
    })
  };
}
