import { and, eq, inArray, sql } from 'drizzle-orm';
import { agent_batch_items, text_gesture_variants } from '~/db/schema';
import { proposed_gesture_schema, type ProposedGesture } from '~/agents/gesture_creator/schemas';
import type { AgentUIMessage } from '~/agents/ui_message';
import type { DbTransaction } from '~/effect/database';
import type { BatchItemStatus } from '~/agents/batch';
import { parseFontFamily } from '~/state/font_scripts';
import type { FontFamily } from '~/state/font_families';

/**
 * Batch items follow their gesture's variant in their font, so none stays "to review" once it was
 * settled somewhere else (the run's chat, the review dialog, the editor). Called inside the save
 * of that variant; items of the gesture's other fonts are left alone.
 *
 * - A save from a batch run's chat applies that item, whichever of the chat's proposals it was
 *   (the admin may have asked the agent for changes first). This also revives an item that was
 *   rejected or superseded, and moves `applied_revision` to the newest save from the chat. Runs
 *   that never proposed (failed, no proposal, cancelled) keep their outcome; a run still going
 *   settles itself.
 * - Any save leaves the font's other proposals still waiting superseded: each one replaces a version
 *   that is gone (accepting it from the batch board is refused). Its chat can still apply it.
 */
/** Items whose run ended with a proposal. */
const PROPOSED_STATUSES: BatchItemStatus[] = ['proposed', 'applied', 'rejected', 'superseded'];

export async function settleBatchItemsOnSave(
  tx: DbTransaction,
  input: {
    gestureId: number;
    /** The font of the saved variant. */
    fontFamily: FontFamily;
    /** The variant's new revision. */
    revision: number;
    userId: string;
    chatId: string | null;
    /** Explicit batch item being applied (e.g. a zero-LLM transfer with `chatId: null`). */
    batchItemId?: number;
  }
) {
  const now = new Date();
  if (input.chatId !== null) {
    await tx
      .update(agent_batch_items)
      .set({
        status: 'applied',
        applied_revision: input.revision,
        reviewed_by: input.userId,
        reviewed_at: now
      })
      .where(
        and(
          eq(agent_batch_items.text_gesture_id, input.gestureId),
          eq(agent_batch_items.font_family, input.fontFamily),
          eq(agent_batch_items.chat_id, input.chatId),
          inArray(agent_batch_items.status, PROPOSED_STATUSES)
        )
      );
  } else if (input.batchItemId !== undefined) {
    await tx
      .update(agent_batch_items)
      .set({
        status: 'applied',
        applied_revision: input.revision,
        reviewed_by: input.userId,
        reviewed_at: now
      })
      .where(
        and(
          eq(agent_batch_items.id, input.batchItemId),
          eq(agent_batch_items.text_gesture_id, input.gestureId),
          eq(agent_batch_items.font_family, input.fontFamily)
        )
      );
  }
  await tx
    .update(agent_batch_items)
    .set({ status: 'superseded', reviewed_by: input.userId, reviewed_at: now })
    .where(
      and(
        eq(agent_batch_items.text_gesture_id, input.gestureId),
        eq(agent_batch_items.font_family, input.fontFamily),
        eq(agent_batch_items.status, 'proposed')
      )
    );
}

/** The newest successful `propose_gesture` call in these messages (searched newest first). */
export function lastProposalIn(
  messages: readonly AgentUIMessage[]
): { proposal: ProposedGesture; toolCallId: string } | null {
  for (const message of [...messages].reverse()) {
    for (const part of [...message.parts].reverse()) {
      if (part.type !== 'tool-propose_gesture' || part.state !== 'output-available') continue;
      if (!part.output.ok) continue;
      const parsed = proposed_gesture_schema.safeParse(part.output.proposal);
      if (parsed.success) return { proposal: parsed.data, toolCallId: part.toolCallId };
    }
  }
  return null;
}

/**
 * A batch run's chat proposing again (the admin steered it from the board, the review dialog or
 * the chat) puts that proposal on the batch board, so the board always shows — and Accept always
 * saves — the newest one. An item already applied, rejected or superseded goes back to review:
 * its chat has something newer that nobody has looked at. Runs still going settle themselves.
 * A proposal in another font than the item's is not the run's answer and leaves it as it is.
 * Called inside the save of a turn's messages; only a proposal in the newest message counts.
 */
export async function followNewChatProposal(
  tx: DbTransaction,
  input: { chatId: string; newest: AgentUIMessage | undefined }
) {
  if (!input.newest || input.newest.role !== 'assistant') return;
  const found = lastProposalIn([input.newest]);
  if (!found) return;
  const fontFamily = parseFontFamily(found.proposal.font_family);
  if (!fontFamily) return;
  await tx
    .update(agent_batch_items)
    .set({
      status: 'proposed',
      proposal: found.proposal,
      tool_call_id: found.toolCallId,
      // the new proposal replaces the version saved now; null when the font has no variant yet
      based_on_revision: sql`(
        select ${text_gesture_variants.revision} from ${text_gesture_variants}
        where ${text_gesture_variants.text_gesture_id} = ${agent_batch_items.text_gesture_id}
          and ${text_gesture_variants.font_family} = ${fontFamily}
      )`,
      error: null,
      reviewed_by: null,
      reviewed_at: null
    })
    .where(
      and(
        eq(agent_batch_items.chat_id, input.chatId),
        eq(agent_batch_items.text_gesture_id, found.proposal.gesture_id),
        eq(agent_batch_items.font_family, fontFamily),
        inArray(agent_batch_items.status, PROPOSED_STATUSES),
        sql`${agent_batch_items.tool_call_id} is distinct from ${found.toolCallId}`
      )
    );
}
