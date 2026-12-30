import { z } from 'zod';
import type { AgentUIMessage, LessonRefData } from './ui_message';

/** Lessons one message may mention; each adds its words and dictionary candidates to the prompt. */
export const MAX_LESSON_REFS = 4;

export const lesson_ref_schema = z.object({
  id: z.int().positive(),
  text: z.string().min(1).max(40),
  lang_id: z.int(),
  base_word_script_id: z.int(),
  category_name: z.string().max(200).nullish(),
  context: z.string().optional()
});

/** How a lesson mention reads inside the message text, e.g. `@lesson:क#234`. */
export const lessonMentionToken = (ref: Pick<LessonRefData, 'text' | 'id'>) =>
  `@lesson:${ref.text}#${ref.id}`;

export function messageLessonRefs(message: AgentUIMessage): LessonRefData[] {
  return message.parts.flatMap((part) => (part.type === 'data-lesson_ref' ? [part.data] : []));
}
