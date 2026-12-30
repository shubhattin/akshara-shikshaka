import { tool } from 'ai';
import { Effect } from 'effect';
import { z } from 'zod';
import type { FocusLessonContext } from '~/agents/lesson_focus';
import { recordChatLessonProposal } from '~/agents/server/chat_lessons';
import {
  findCrossLessonMatches,
  getLessonForAgent,
  prefetchLessonCandidates
} from '~/agents/server/lessons';
import { createDictEvidence, type DictEvidence } from '~/agents/word_creator/dict_evidence';
import {
  ProposeLessonWordsInputSchema,
  type ProposeLessonWordsInput,
  type ProposeLessonWordsOutput
} from '~/agents/word_creator/schemas';
import { validateLessonWordsProposal } from '~/agents/word_creator/validate';
import { createDictTools } from './dict_tools';
import { runToolEffect } from './run_tool_effect';

/** What the Word Creator's tools share during one reply. */
export type WordCreatorSession = {
  chatId: string;
  /** A focused chat's lesson (null in free chats): proposals for any other are refused */
  focusLesson: FocusLessonContext | null;
  evidence: DictEvidence;
  /** Lessons whose candidates are in `evidence`, with why not when the dictionary failed */
  checkedLessons: Map<number, string | undefined>;
};

export function createWordCreatorSession(
  chatId: string,
  focusLesson: FocusLessonContext | null
): WordCreatorSession {
  const evidence = createDictEvidence();
  const checkedLessons: WordCreatorSession['checkedLessons'] = new Map();
  if (focusLesson) {
    if (focusLesson.prefetched_candidates) {
      evidence.addCandidates(focusLesson.prefetched_candidates);
    }
    checkedLessons.set(focusLesson.id, focusLesson.prefetch_error);
  }
  return { chatId, focusLesson, evidence, checkedLessons };
}

/**
 * Check a proposal against the lesson as it is now, the dictionary and the language's other lessons.
 * In a free chat the lesson's candidates were found in an earlier reply (or never): they are read
 * again here, from the cache, for the check alone.
 */
export const proposeLessonWords = Effect.fn('agents.propose_lesson_words')(function* (
  input: ProposeLessonWordsInput,
  { chatId, focusLesson, evidence, checkedLessons }: WordCreatorSession
) {
  const lesson = yield* getLessonForAgent(focusLesson?.id ?? input.lesson_id);
  if (!checkedLessons.has(lesson.id)) {
    const { prefetched_candidates, prefetch_error } = yield* prefetchLessonCandidates(lesson);
    if (prefetched_candidates) evidence.addCandidates(prefetched_candidates);
    checkedLessons.set(lesson.id, prefetch_error);
  }
  const output = validateLessonWordsProposal({
    input,
    lesson,
    evidence,
    crossLesson: yield* findCrossLessonMatches(lesson, input.words),
    dictError: checkedLessons.get(lesson.id)
  });
  if (output.ok) yield* recordChatLessonProposal(chatId, lesson.id);
  return output;
});

/** The outcome as the model reads it: what to fix, or what the admin was shown. */
export function proposalToModelText(output: ProposeLessonWordsOutput): string {
  const lesson = `${output.lesson_text} (lesson #${output.lesson_id})`;
  if (!output.ok) {
    return [
      `Proposal for ${lesson} refused; the admin did not see it. Fix every error and call propose_lesson_words again with the whole list:`,
      ...output.errors.map((error) => `- ${error}`)
    ].join('\n');
  }
  const warnings = [
    ...output.warnings,
    ...output.words
      .filter((word) => word.warnings.length > 0)
      .map((word) => `${word.word}: ${word.warnings.join('; ')}`)
  ];
  const headline =
    output.words.length === 0
      ? `Told the admin that there is no word to propose for ${lesson}.`
      : `Proposed ${output.words.length} words for ${lesson}. The admin can now pick, edit and apply them.`;
  return warnings.length === 0
    ? headline
    : [
        headline,
        'Shown next to them (no need to propose again):',
        ...warnings.map((w) => `- ${w}`)
      ].join('\n');
}

export function createWordCreatorTools(session: WordCreatorSession) {
  return {
    ...createDictTools(session.evidence),
    propose_lesson_words: tool<ProposeLessonWordsInput, ProposeLessonWordsOutput>({
      description:
        'Propose words with English meanings for a lesson, best first. They are checked first; if refused, fix every error listed and call again. An accepted proposal appears as a card where the admin picks, edits and applies words; nothing is saved until then.',
      inputSchema: ProposeLessonWordsInputSchema,
      // produced by our own validator; stored as-is
      outputSchema: z.custom<ProposeLessonWordsOutput>(),
      execute: (input) => runToolEffect(proposeLessonWords(input, session)),
      toModelOutput: ({ output }) => ({ type: 'text', value: proposalToModelText(output) })
    })
  };
}
