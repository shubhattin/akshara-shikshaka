import { z } from 'zod';
import type { CompactDictSearchResult, Declension, DictEntry } from '~/effect/dict';
import { LESSON_WORD_MEANING_MAX_LENGTH } from '~/util/lesson_word_limits';

/**
 * Tool contracts of the Word Creator. The tools run on the server; the chat UI renders their
 * outputs, so this file stays free of runtime code from either side.
 */

export const MAX_PROPOSED_WORDS = 15;
export const MAX_RECOMMENDED_WORDS = 6;

// ---------------------------------------------------------------- propose_lesson_words

/**
 * One proposed word. Blank or too long texts pass here on purpose: `validateLessonWordsProposal`
 * refuses them together with every other mistake, so the agent fixes them all in one go.
 */
export const WordProposalItemSchema = z.object({
  word: z
    .string()
    .describe('The word in the script of the lesson (Devanagari), nominative singular, e.g. अग्निः'),
  text_en: z
    .string()
    .describe(
      `Its English meaning in 1–3 words, e.g. "fire" (at most ${LESSON_WORD_MEANING_MAX_LENGTH} characters)`
    ),
  recommended: z
    .boolean()
    .describe(`true for the best 4–6 words (never more than ${MAX_RECOMMENDED_WORDS})`),
  note: z
    .string()
    .optional()
    .describe('One short line for the admin, only when it helps: why this word, or its usage'),
  is_letter_plaque: z
    .boolean()
    .optional()
    .describe('true only for the "<akṣara>-कारः" entry of an akṣara no real word shows')
});
export type WordProposalItem = z.infer<typeof WordProposalItemSchema>;

export const ProposeLessonWordsInputSchema = z.object({
  lesson_id: z.int().positive().describe('Id of the lesson the words are for'),
  words: z
    .array(WordProposalItemSchema)
    .max(MAX_PROPOSED_WORDS)
    .describe('Best first; empty only together with no_words_reason'),
  no_words_reason: z
    .string()
    .optional()
    .describe('Why there is no word to propose (an akṣara no genuine word shows)'),
  summary: z.string().describe('One or two short sentences for the review card')
});
export type ProposeLessonWordsInput = z.infer<typeof ProposeLessonWordsInputSchema>;

/** The same word in another lesson of the language, with the media applying it can reuse. */
export type WordCrossLessonMatch = {
  lesson_id: number;
  lesson_text: string;
  word_id: number;
  text_en: string;
  image_id: number | null;
  audio_id: number | null;
};

export type ValidatedWordProposalItem = {
  /** NFC, trimmed */
  word: string;
  text_en: string;
  recommended: boolean;
  note?: string;
  is_letter_plaque?: boolean;
  syllable_count: number;
  /** Where the lesson's akṣara is; null when it is not in the word, or the lesson is a numeral */
  match_position: 'prefix' | 'contains' | 'plaque' | null;
  /** Akṣaras showing the lesson's, as indices into `segmentAksharas(word)` */
  matched_indices: number[];
  already_in_lesson: boolean;
  /** Seen in the dictionary during this reply (false too when it could not be asked) */
  in_dict: boolean;
  cross_lesson_match: WordCrossLessonMatch | null;
  warnings: string[];
};

export type ProposeLessonWordsOutput = {
  /** false: refused, nothing for the admin to review; the agent fixes `errors` and proposes again */
  ok: boolean;
  lesson_id: number;
  lesson_text: string;
  base_word_script_id: number;
  lang_id: number;
  summary: string;
  no_words_reason?: string;
  words: ValidatedWordProposalItem[];
  errors: string[];
  /** About the proposal as a whole; those about one word are on the word */
  warnings: string[];
};

// ---------------------------------------------------------------- find_dict_words

export const FindDictWordsInputSchema = z.object({
  akshara: z
    .string()
    .min(1)
    .max(40)
    .describe('The varṇa, akṣara or syllable to find words for, in Devanagari, e.g. कि'),
  mode: z
    .enum(['prefer_prefix', 'prefix', 'contains'])
    .optional()
    .describe('Default prefer_prefix: words starting with it, others only when there are few'),
  allow_conjunct: z
    .boolean()
    .optional()
    .describe('Also words that have it inside a conjunct (गङ्गा for ङ)'),
  limit: z.int().min(1).max(60).optional().describe('Default 30')
});
export type FindDictWordsInput = z.infer<typeof FindDictWordsInputSchema>;

export type FindDictWordsOutput = {
  query: string;
  effective_mode: string;
  tier_used: string;
  total_candidates: number;
  /** Candidates in `candidates_text` */
  returned: number;
  /** The candidates as the model reads them: a tab-separated table, best first */
  candidates_text: string;
};

// ---------------------------------------------------------------- lookup_dict_word

export const LookupDictWordInputSchema = z.object({
  query: z
    .string()
    .max(80)
    .optional()
    .describe('Word to look up: Sanskrit in Devanagari, or English with mode "en"'),
  mode: z.enum(['sa', 'en']).optional().describe('Language of query, default sa'),
  dicts: z
    .array(z.string())
    .max(8)
    .optional()
    .describe('Only these dictionaries, by slug, e.g. ["apte", "mw"]'),
  entry_id: z
    .int()
    .positive()
    .optional()
    .describe('Read one full article, by the id an earlier lookup gave'),
  decline: z
    .object({
      stem: z.string().min(1).max(80).describe('Bare stem in Devanagari, e.g. कमल'),
      linga: z.enum(['pum', 'stri', 'napumsaka'])
    })
    .optional()
    .describe('Decline a stem to get its nominative singular')
});
export type LookupDictWordInput = z.infer<typeof LookupDictWordInputSchema>;

export type LookupDictWordOutput = {
  search?: CompactDictSearchResult;
  entry?: DictEntry;
  declension?: Declension;
  /** Parts that failed while others answered */
  errors: string[];
};
