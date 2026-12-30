import { isNumeralLesson } from '~/agents/word_creator/validate';
import type {
  ProposeLessonWordsOutput,
  ValidatedWordProposalItem,
  WordCrossLessonMatch
} from '~/agents/word_creator/schemas';
import { countSyllables, matchLessonAkshara } from '~/util/akshara_matcher';
import { LESSON_WORD_MEANING_MAX_LENGTH } from '~/util/lesson_word_limits';

/** What the admin does with a word proposal before it is saved: picks, edits, append or replace. */

export type ApplyMode = 'append' | 'replace';

/** The admin's changes to one proposed word; what is missing is as proposed. */
export type WordEdit = { picked?: boolean; word?: string; text_en?: string };
/** By place in the proposal */
export type WordEdits = Readonly<Record<number, WordEdit>>;

export type ProposalRow = {
  index: number;
  item: ValidatedWordProposalItem;
  picked: boolean;
  word: string;
  text_en: string;
  /** Another word than the proposed one: the agent's checks do not cover it */
  wordEdited: boolean;
  in_lesson: boolean;
  /** The lesson's current hand-written English meaning when `in_lesson` is true */
  existingTextEn: string | null;
  syllable_count: number;
  match_position: ValidatedWordProposalItem['match_position'];
  /** Edited into a word without the lesson's akṣara */
  lacks_akshara: boolean;
  /** Worth knowing, and not said by the row's badges already */
  warnings: string[];
  /** Media the same word has in another lesson; null when it has none */
  reusable: ReusableMedia | null;
  /** Why it cannot be saved as it is */
  error: string | null;
};

export type ReusableMedia = { image: boolean; audio: boolean };

const nfc = (word: string) => word.trim().normalize('NFC');
const meaningKey = (text_en: string) => text_en.trim().toLowerCase();

/** The other lesson has the word under another meaning: its picture may not fit. */
export const meaningDiffers = (match: WordCrossLessonMatch, text_en: string) =>
  meaningKey(match.text_en) !== meaningKey(text_en);

/**
 * The recommended words are picked, but those the lesson has already. When it has every word of the
 * proposal they stay picked: all that is left to do with them is to replace the lesson's words.
 */
function defaultPicks(words: readonly ValidatedWordProposalItem[], inLesson: Set<string>) {
  const allInLesson = words.every(({ word }) => inLesson.has(nfc(word)));
  return words.map(
    ({ word, recommended }) => recommended && (allInLesson || !inLesson.has(nfc(word)))
  );
}

function wordWarnings({ warnings, cross_lesson_match }: ValidatedWordProposalItem): string[] {
  const shownAsBadge = new Set([
    'Already in this lesson',
    `Also used in lesson ${cross_lesson_match?.lesson_text ?? ''}`
  ]);
  return warnings.filter((warning) => !shownAsBadge.has(warning));
}

function wordError(word: string, text_en: string): string | null {
  if (word === '') return 'Write the word, or untick it';
  if (text_en === '') return 'Needs an English meaning';
  return text_en.length > LESSON_WORD_MEANING_MAX_LENGTH
    ? `The meaning is longer than ${LESSON_WORD_MEANING_MAX_LENGTH} characters`
    : null;
}

/** What an edited word is, now that the agent's checks are about another one. */
function describeEditedWord(word: string, lessonText: string) {
  const numeral = isNumeralLesson(lessonText);
  const match = matchLessonAkshara(word, lessonText);
  return {
    syllable_count: countSyllables(word),
    match_position: numeral ? null : match.position,
    lacks_akshara: !numeral && word !== '' && !match.matched
  };
}

/**
 * The proposal with the admin's edits. `lessonWords` are the lesson's words now; until they are
 * loaded (null) the proposal's own `already_in_lesson` stands in.
 */
export function proposalRows(
  output: Pick<ProposeLessonWordsOutput, 'words' | 'lesson_text'>,
  edits: WordEdits,
  lessonWords: readonly { word: string; text_en?: string }[] | null
): ProposalRow[] {
  const existingMeaningByWord = new Map<string, string>();
  for (const row of lessonWords ?? []) {
    const key = nfc(row.word);
    if (row.text_en?.trim() && !existingMeaningByWord.has(key)) {
      existingMeaningByWord.set(key, row.text_en.trim());
    }
  }
  const inLesson = new Set(
    (lessonWords ?? output.words.filter((item) => item.already_in_lesson)).map(({ word }) =>
      nfc(word)
    )
  );
  const defaults = defaultPicks(output.words, inLesson);
  const rows = output.words.map((item, index): ProposalRow => {
    const edit = edits[index] ?? {};
    const word = edit.word ?? item.word;
    const wordKey = nfc(word);
    const existingTextEn = existingMeaningByWord.get(wordKey) ?? null;
    // Keep the lesson's existing hand-written meaning by default so Replace never silently
    // overwrites it; the admin can still accept the agent's suggestion in one click.
    const text_en = edit.text_en ?? existingTextEn ?? item.text_en;
    const wordEdited = wordKey !== nfc(item.word);
    const picked = edit.picked ?? defaults[index] ?? false;
    const match = wordEdited ? null : item.cross_lesson_match;
    const described = wordEdited
      ? describeEditedWord(wordKey, output.lesson_text)
      : {
          syllable_count: item.syllable_count,
          match_position: item.match_position,
          lacks_akshara: false
        };
    return {
      index,
      item,
      picked,
      word,
      text_en,
      wordEdited,
      in_lesson: inLesson.has(wordKey),
      existingTextEn,
      ...described,
      warnings: wordEdited ? [] : wordWarnings(item),
      reusable:
        match && (match.image_id !== null || match.audio_id !== null)
          ? { image: match.image_id !== null, audio: match.audio_id !== null }
          : null,
      error: picked ? wordError(wordKey, text_en.trim()) : null
    };
  });
  // the first of two equal words stands
  const seen = new Set<string>();
  return rows.map((row) => {
    const word = nfc(row.word);
    if (!row.picked || word === '') return row;
    if (seen.has(word)) return { ...row, error: row.error ?? 'Picked twice' };
    seen.add(word);
    return row;
  });
}

export type ApplyPlan = {
  words: { word: string; text_en: string }[];
  /** Words the lesson will gain (append), or all it will have (replace) */
  count: number;
  /** Picked, but in the lesson already: append leaves those as they are */
  skipped: string[];
  /** Words of the lesson that replacing drops (none while nothing is picked to replace them) */
  removed: string[];
  hasErrors: boolean;
};

/** What applying the picked words does to the lesson. */
export function planApply(
  rows: readonly ProposalRow[],
  mode: ApplyMode,
  lessonWords: readonly { word: string }[]
): ApplyPlan {
  const picked = rows.filter((row) => row.picked);
  const words = picked.map(({ word, text_en }) => ({ word: nfc(word), text_en: text_en.trim() }));
  const skipped = mode === 'append' ? picked.filter((row) => row.in_lesson) : [];
  const kept = new Set(words.map(({ word }) => word));
  return {
    words,
    count: words.length - skipped.length,
    skipped: skipped.map(({ word }) => nfc(word)),
    removed:
      mode === 'replace' && words.length > 0
        ? lessonWords.flatMap(({ word }) => (kept.has(nfc(word)) ? [] : [word]))
        : [],
    hasErrors: picked.some((row) => row.error !== null)
  };
}

/**
 * The lesson revision to save against, so that nothing the admin has not seen is changed: the one
 * the card shows, or the editor's beside it when that is older.
 */
export const revisionToExpect = (shown: number, editor: number | undefined) =>
  editor === undefined ? shown : Math.min(shown, editor);

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** "+4 added · 1 removed · 1 already there · reused 3 media" */
export function appliedSummary(result: {
  added_count: number;
  removed_count: number;
  skipped_words: readonly string[];
  reused_media_count: number;
}): string {
  return [
    `+${result.added_count} added`,
    result.removed_count > 0 ? `${result.removed_count} removed` : null,
    result.skipped_words.length > 0 ? `${result.skipped_words.length} already there` : null,
    result.reused_media_count > 0
      ? `reused ${plural(result.reused_media_count, 'image/audio file')}`
      : null
  ]
    .filter(Boolean)
    .join(' · ');
}
