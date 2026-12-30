import type { FindWordsResponse } from '~/effect/dict';
import { get_lang_from_id, get_script_from_id } from '~/state/lang_list';
import type { LessonRefData } from './ui_message';
import { isNumeralLesson, isSanskritLesson } from './word_creator/validate';

/**
 * Lesson chats: a Word Creator chat bound to one lesson. The server keeps it there: its lesson and
 * the dictionary's candidates are in the instructions, other lessons cannot be mentioned, and
 * `propose_lesson_words` refuses them.
 */

export type LessonContextWord = {
  id: number;
  word: string;
  text_en: string;
  has_image: boolean;
  has_audio: boolean;
};

/** What an agent is told of a lesson. */
export type LessonContext = {
  id: number;
  text: string;
  lang_id: number;
  base_word_script_id: number;
  category_name: string | null;
  revision: number;
  /** In lesson order */
  existing_words: LessonContextWord[];
};

export type FocusLessonContext = LessonContext & {
  /** The dictionary's words for the lesson's akṣara, as the prompt shows them */
  prefetched_candidates_text?: string;
  /** Why there are none: the dictionary is not set up, or did not answer */
  prefetch_error?: string;
  /** The dictionary's full answer, for the validator only (never in a prompt) */
  prefetched_candidates?: FindWordsResponse;
};

export type LessonCandidates = Pick<
  FocusLessonContext,
  'prefetched_candidates_text' | 'prefetch_error'
>;

export const FOCUS_LESSON_TAG = 'focused_lesson';
export const DICT_CANDIDATES_TAG = 'dict_candidates';

/** The dictionary is Sanskrit, and a numeral has no akṣara to search for. */
export const hasDictCandidates = (lesson: Pick<LessonContext, 'text' | 'lang_id'>) =>
  isSanskritLesson(lesson) && !isNumeralLesson(lesson.text);

const mediaOf = ({ has_image, has_audio }: LessonContextWord) =>
  [has_image ? 'image' : '', has_audio ? 'audio' : ''].filter(Boolean).join(' + ') || 'no media';

/** The lesson's facts, words and dictionary candidates: the same lines for a focus and a mention. */
export function lessonContextLines(lesson: LessonContext & LessonCandidates): string[] {
  const { existing_words, prefetched_candidates_text, prefetch_error } = lesson;
  const lines = [
    `language: ${get_lang_from_id(lesson.lang_id)} (lang_id ${lesson.lang_id}); words are written in ${get_script_from_id(lesson.base_word_script_id)}`,
    `category: ${lesson.category_name ?? '(none)'}`
  ];
  if (isNumeralLesson(lesson.text)) {
    lines.push(
      `This lesson teaches the numeral ${lesson.text}, not an akṣara: its words name the number or show it (एकम्, द्वौ, पञ्चमः…), and no akṣara has to match.`
    );
  }
  if (existing_words.length === 0) lines.push('words in the lesson now: none yet');
  else {
    lines.push(
      `words in the lesson now (${existing_words.length}):`,
      ...existing_words.map(
        (word, index) => `  ${index + 1}. ${word.word} = ${word.text_en} (${mediaOf(word)})`
      )
    );
  }
  if (prefetched_candidates_text) {
    lines.push(`<${DICT_CANDIDATES_TAG}>`, prefetched_candidates_text, `</${DICT_CANDIDATES_TAG}>`);
  } else if (prefetch_error) {
    lines.push(
      `No dictionary candidates: ${prefetch_error}. If the dictionary tools fail too, tell the admin why.`
    );
  }
  return lines;
}

/** The instruction section of a chat focused on a lesson. */
export function focusLessonInstructions(lesson: FocusLessonContext): string {
  return [
    `<${FOCUS_LESSON_TAG} id="${lesson.id}" text="${lesson.text}">`,
    `This chat is focused on one lesson: ${lesson.text} (lesson_id ${lesson.id}). Find words for it alone; the admin cannot mention other lessons here, and propose_lesson_words refuses them.`,
    ...lessonContextLines(lesson),
    `</${FOCUS_LESSON_TAG}>`
  ].join('\n');
}

/** The lesson mentions a message of a focused chat may carry: its own lesson's only. */
export function focusedLessonRefs(
  refs: LessonRefData[],
  focus: Pick<LessonContext, 'id' | 'text'>
): { ok: true; refs: LessonRefData[] } | { ok: false; error: string } {
  const other = refs.find((ref) => ref.id !== focus.id);
  return other
    ? {
        ok: false,
        error: `This chat works only on the lesson ${focus.text} (#${focus.id}); start a free chat to work on ${other.text}.`
      }
    : { ok: true, refs };
}
