import { Effect } from 'effect';
import type { AgentKind } from '~/agents/agent_kinds';
import {
  DICT_CANDIDATES_TAG,
  focusedLessonRefs,
  lessonContextLines,
  type FocusLessonContext,
  type LessonCandidates,
  type LessonContext
} from '~/agents/lesson_focus';
import { lessonMentionToken, MAX_LESSON_REFS, messageLessonRefs } from '~/agents/lesson_refs';
import type { AgentUIMessage, LessonRefData } from '~/agents/ui_message';
import { BadRequestError } from '~/effect/errors';
import { getLessonsForAgent, prefetchLessonCandidates } from './lessons';

/** One mentioned lesson for the model: its facts, its words now and dictionary candidates. */
export function renderReferencedLesson(lesson: LessonContext & LessonCandidates): string {
  return [
    `<referenced_lesson id="${lesson.id}" mention="${lessonMentionToken(lesson)}">`,
    `text: ${lesson.text}`,
    ...lessonContextLines(lesson),
    '</referenced_lesson>'
  ].join('\n');
}

/** Lessons whose dictionary candidates an earlier message of the chat already carries. */
export function lessonsWithCandidates(messages: readonly AgentUIMessage[]): Set<number> {
  return new Set(
    messages
      .flatMap(messageLessonRefs)
      .filter((ref) => ref.context?.includes(`<${DICT_CANDIDATES_TAG}>`))
      .map((ref) => ref.id)
  );
}

/**
 * Fill lesson mentions from the database and the dictionary, never from the client. Mentions of
 * lessons that no longer exist are dropped; candidates go with a lesson's first mention only.
 */
export const resolveLessonRefs = Effect.fn('agents.resolve_lesson_refs')(function* (
  refs: readonly LessonRefData[],
  earlier: readonly AgentUIMessage[]
) {
  const ids = [...new Set(refs.map((ref) => ref.id))].slice(0, MAX_LESSON_REFS);
  const lessons = yield* getLessonsForAgent(ids);
  const known = lessonsWithCandidates(earlier);
  const resolved = yield* Effect.forEach(
    ids.flatMap((id) => lessons.find((lesson) => lesson.id === id) ?? []),
    (lesson) =>
      Effect.gen(function* () {
        const candidates: LessonCandidates = known.has(lesson.id)
          ? {}
          : yield* prefetchLessonCandidates(lesson);
        const ref: LessonRefData = {
          id: lesson.id,
          text: lesson.text,
          lang_id: lesson.lang_id,
          base_word_script_id: lesson.base_word_script_id,
          category_name: lesson.category_name,
          context: renderReferencedLesson({ ...lesson, ...candidates })
        };
        return ref;
      }),
    { concurrency: MAX_LESSON_REFS }
  );
  return resolved;
});

/**
 * A new message with its lesson mentions as the server vouches for them, placed first. In a
 * focused chat they carry no context (the instructions have the lesson) and may name no other
 * lesson; the Gesture Creator has no use for lessons, so its are dropped.
 */
export const withServerLessonRefs = Effect.fn('agents.with_server_lesson_refs')(function* (
  message: AgentUIMessage,
  chat: { kind: AgentKind; focusLesson: FocusLessonContext | null },
  earlier: readonly AgentUIMessage[]
) {
  const refs = messageLessonRefs(message);
  if (refs.length === 0) return message;
  let resolved: LessonRefData[] = [];
  if (chat.focusLesson) {
    const { id, text, lang_id, base_word_script_id, category_name } = chat.focusLesson;
    const scoped = focusedLessonRefs(refs, chat.focusLesson);
    if (!scoped.ok) return yield* Effect.fail(BadRequestError.make({ message: scoped.error }));
    resolved = [{ id, text, lang_id, base_word_script_id, category_name }];
  } else if (chat.kind !== 'gesture_creator') {
    resolved = yield* resolveLessonRefs(refs, earlier);
  }
  const filled: AgentUIMessage = {
    ...message,
    parts: [
      ...resolved.map((data) => ({ type: 'data-lesson_ref' as const, data })),
      ...message.parts.filter((part) => part.type !== 'data-lesson_ref')
    ]
  };
  return filled;
});
