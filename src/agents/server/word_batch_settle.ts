import { and, eq, inArray, notInArray, sql, type SQL } from 'drizzle-orm';
import { text_lessons, word_batch_items } from '~/db/schema';
import { ACTIVE_ITEM_STATUSES, type BatchItemStatus } from '~/agents/batch';
import type { AgentUIMessage } from '~/agents/ui_message';
import type { ProposeLessonWordsOutput } from '~/agents/word_creator/schemas';
import type { DbTransaction } from '~/effect/database';
import { chatCost } from './cost';

/** Word batch items follow their lesson and their chat, as gesture ones do (`./batch_settle`). */

/** Items whose run ended with a proposal. */
const PROPOSED_STATUSES: BatchItemStatus[] = ['proposed', 'applied', 'rejected', 'superseded'];

/**
 * Words of a proposal were saved to the lesson; called inside that save, so the lesson and the
 * board never disagree. The item they came from is applied (named by the board; for a chat's card,
 * the item of that chat, whatever its review said before), and the lesson's other proposals still
 * waiting are superseded: each was made for words that changed.
 */
export async function settleWordBatchItemsOnSave(
  tx: DbTransaction,
  input: {
    lessonId: number;
    /** The lesson's revision after the save */
    revision: number;
    /** The `text_lesson_words` rows written */
    wordIds: readonly number[];
    userId: string | null;
    from: { itemId: number } | { chatId: string } | null;
    /** Only supersede other batches' proposals when the lesson's words actually changed. */
    supersedeOthers?: boolean;
  }
) {
  const review = { reviewed_by: input.userId, reviewed_at: new Date() };
  const ofLesson = eq(word_batch_items.text_lesson_id, input.lessonId);
  let source: SQL | undefined;
  if (input.from && 'itemId' in input.from) {
    source = eq(word_batch_items.id, input.from.itemId);
  } else if (input.from) {
    source = and(
      eq(word_batch_items.chat_id, input.from.chatId),
      inArray(word_batch_items.status, PROPOSED_STATUSES)
    );
  }
  if (source) {
    await tx
      .update(word_batch_items)
      .set({
        status: 'applied',
        applied_revision: input.revision,
        applied_word_ids: [...input.wordIds],
        ...review
      })
      .where(and(ofLesson, source));
  }
  if (input.supersedeOthers ?? true) {
    await tx
      .update(word_batch_items)
      .set({ status: 'superseded', ...review })
      .where(and(ofLesson, eq(word_batch_items.status, 'proposed')));
  }
}

/** The newest `propose_lesson_words` call in these messages that passed the checks. */
export function lastWordProposalIn(
  messages: readonly AgentUIMessage[]
): { proposal: ProposeLessonWordsOutput; toolCallId: string } | null {
  for (const message of [...messages].reverse()) {
    for (const part of [...message.parts].reverse()) {
      if (part.type !== 'tool-propose_lesson_words' || part.state !== 'output-available') continue;
      if (part.output.ok) return { proposal: part.output, toolCallId: part.toolCallId };
    }
  }
  return null;
}

/**
 * A word batch run's chat proposing again (the admin steered it from the board, or wrote in the
 * chat) puts that proposal on the board, back to review even if the item was reviewed or its run had
 * ended without one. Runs still going settle themselves. An answer that there is no word to propose
 * replaces nothing. Called inside the save of a turn's messages; only a proposal in the newest
 * message counts.
 */
export async function followNewWordChatProposal(
  tx: DbTransaction,
  input: { chatId: string; messages: readonly AgentUIMessage[] }
) {
  const newest = input.messages.at(-1);
  if (newest?.role !== 'assistant') return;
  const found = lastWordProposalIn([newest]);
  if (!found || found.proposal.words.length === 0) return;
  const item = and(
    eq(word_batch_items.chat_id, input.chatId),
    eq(word_batch_items.text_lesson_id, found.proposal.lesson_id),
    notInArray(word_batch_items.status, [...ACTIVE_ITEM_STATUSES])
  );
  await tx
    .update(word_batch_items)
    .set({
      status: 'proposed',
      proposal: found.proposal,
      tool_call_id: found.toolCallId,
      // the proposal was checked against the lesson as it is now
      based_on_revision: sql`(
        select ${text_lessons.revision} from ${text_lessons}
        where ${text_lessons.id} = ${word_batch_items.text_lesson_id}
      )`,
      error: null,
      reviewed_by: null,
      reviewed_at: null
    })
    .where(and(item, sql`${word_batch_items.tool_call_id} is distinct from ${found.toolCallId}`));
  // every save of the reply moves the cost: it goes on after the proposal
  await tx
    .update(word_batch_items)
    .set({ cost: chatCost(input.messages) })
    .where(and(item, eq(word_batch_items.tool_call_id, found.toolCallId)));
}
