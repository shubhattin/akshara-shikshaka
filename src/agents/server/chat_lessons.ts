import { Effect } from 'effect';
import { and, desc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { agent_chat_lessons, agent_chats, text_lessons } from '~/db/schema';
import { dbRun, type DbTransaction } from '~/effect/database';
import { reportSwallowedEffect } from '~/effect/posthog_error';
import { liveStreaming } from './chat_store';

/** Which lessons a chat mentioned, proposed words for, and had a proposal applied to. */

/** Link the lessons a chat was shown. Links only grow; lessons deleted since are skipped. */
export const recordChatLessonSeen = Effect.fn('agents.record_lesson_seen')(function* (
  chatId: string,
  lessonIds: readonly number[]
) {
  if (lessonIds.length === 0) return;
  yield* dbRun('agents.record_lesson_seen', async (client) => {
    const existing = await client
      .select({ id: text_lessons.id })
      .from(text_lessons)
      .where(inArray(text_lessons.id, [...lessonIds]));
    if (existing.length === 0) return;
    await client
      .insert(agent_chat_lessons)
      .values(existing.map(({ id }) => ({ chat_id: chatId, text_lesson_id: id })))
      .onConflictDoNothing();
  });
});

/**
 * The chat proposed words for the lesson just now. Only bookkeeping: when it cannot be saved (the
 * chat was deleted mid-reply) the proposal still stands.
 */
export const recordChatLessonProposal = Effect.fn('agents.record_lesson_proposal')(
  function* (chatId: string, lessonId: number) {
    yield* dbRun('agents.record_lesson_proposal', (client) =>
      client
        .insert(agent_chat_lessons)
        .values({ chat_id: chatId, text_lesson_id: lessonId, last_proposal_at: new Date() })
        .onConflictDoUpdate({
          target: [agent_chat_lessons.chat_id, agent_chat_lessons.text_lesson_id],
          set: { last_proposal_at: sql`excluded.last_proposal_at` }
        })
    );
  },
  Effect.catch((error) => reportSwallowedEffect(error, 'agents.record_lesson_proposal')),
  Effect.asVoid
);

/** A proposal of the chat was saved to the lesson; called inside that save. */
export async function recordChatLessonApplied(
  tx: DbTransaction,
  input: { chatId: string; lessonId: number }
) {
  await tx
    .insert(agent_chat_lessons)
    .values({ chat_id: input.chatId, text_lesson_id: input.lessonId, applied_at: new Date() })
    .onConflictDoUpdate({
      target: [agent_chat_lessons.chat_id, agent_chat_lessons.text_lesson_id],
      set: { applied_at: sql`excluded.applied_at` }
    });
}

/**
 * Chats about one lesson: focused on it, or free chats that mentioned it or proposed words for it,
 * newest first, with when a proposal from each was last made and applied.
 */
export const listChatsForLesson = Effect.fn('agents.list_chats_for_lesson')(function* (
  lessonId: number
) {
  return yield* dbRun('agents.list_chats_for_lesson', (client) =>
    client
      .select({
        id: agent_chats.id,
        title: agent_chats.title,
        agent_kind: agent_chats.agent_kind,
        updated_at: agent_chats.updated_at,
        streaming: liveStreaming,
        user_id: agent_chats.user_id,
        focused: sql<boolean>`${agent_chats.focus_lesson_id} is not null`.mapWith(Boolean),
        last_proposal_at: agent_chat_lessons.last_proposal_at,
        applied_at: agent_chat_lessons.applied_at
      })
      .from(agent_chats)
      .leftJoin(
        agent_chat_lessons,
        and(
          eq(agent_chat_lessons.chat_id, agent_chats.id),
          eq(agent_chat_lessons.text_lesson_id, lessonId)
        )
      )
      .where(
        or(eq(agent_chats.focus_lesson_id, lessonId), isNotNull(agent_chat_lessons.text_lesson_id))
      )
      .orderBy(desc(agent_chats.updated_at))
      .limit(200)
  );
});
