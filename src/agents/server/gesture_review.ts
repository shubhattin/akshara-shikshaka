import { Effect } from 'effect';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import {
  agent_batch_items,
  agent_batches,
  agent_chats,
  gesture_text_key_lesson_category_join,
  lesson_categories,
  text_gesture_revisions,
  text_gestures,
  text_lessons
} from '~/db/schema';
import { dbRun, dbTransaction } from '~/effect/database';
import { BadRequestError, ConflictError, NotFoundError } from '~/effect/errors';
import { enqueueBackground } from '~/effect/background';
import { editTextGestureData } from '~/api/routers/text_gestures';
import { resolveAuthUserNames } from '~/lib/auth_users.server';
import { MAX_AGENT_NOTES_LENGTH, withNote } from '~/agents/gesture_review';
import { AGENT_KIND_META } from '~/agents/agent_kinds';
import { agent_model_id_schema, coerceAgentModelId, type AgentModelId } from '~/agents/models';
import { isSignTransferToolCallId } from '~/agents/batch';
import { proposed_gesture_schema, type ProposedGesture } from '~/agents/gesture_creator/schemas';
import type { AgentUIMessage } from '~/agents/ui_message';
import { DEFAULT_GESTURE_CATEGORY_LANG_ID, get_script_from_id } from '~/state/lang_list';
import { getGestureForAgent } from './gestures';
import {
  createAgentChat,
  findAgentChat,
  listChatsForGesture,
  loadAgentMessages
} from './chat_store';
import { savedStrokeCount } from './stroke_count';
import { startAgentTurn } from './run_turn';

/** Display names for admin ids; history still shows (without names) if the lookup fails. */
const userNames = (ids: (string | null)[]) =>
  resolveAuthUserNames(ids.filter((id): id is string => !!id)).pipe(
    Effect.orElseSucceed(() => new Map<string, string>())
  );

const strokeCount = savedStrokeCount;

/** Latest successful `propose_gesture` for `gestureId` in a chat's messages. */
function latestChatProposal(
  messages: readonly AgentUIMessage[],
  gestureId: number
): { proposal: ProposedGesture; toolCallId: string } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const parts = messages[i]!.parts;
    for (let j = parts.length - 1; j >= 0; j--) {
      const part = parts[j]!;
      if (part.type !== 'tool-propose_gesture' || part.state !== 'output-available') continue;
      if (!part.output.ok) continue;
      const parsed = proposed_gesture_schema.safeParse(part.output.proposal);
      if (parsed.success && parsed.data.gesture_id === gestureId) {
        return { proposal: parsed.data, toolCallId: part.toolCallId };
      }
    }
  }
  return null;
}

/** A gesture's saved versions, newest first, with who saved each. */
export const listGestureRevisions = Effect.fn('gesture_review.list_revisions')(function* (
  gestureId: number
) {
  const rows = yield* dbRun('gesture_review.list_revisions', (client) =>
    client
      .select({
        id: text_gesture_revisions.id,
        revision_no: text_gesture_revisions.revision_no,
        gestures: text_gesture_revisions.gestures,
        font_family: text_gesture_revisions.font_family,
        font_size: text_gesture_revisions.font_size,
        text_center_offset: text_gesture_revisions.text_center_offset,
        source: text_gesture_revisions.source,
        chat_id: text_gesture_revisions.chat_id,
        chat_title: agent_chats.title,
        tool_call_id: text_gesture_revisions.tool_call_id,
        reverted_from: text_gesture_revisions.reverted_from,
        user_id: text_gesture_revisions.user_id,
        created_at: text_gesture_revisions.created_at
      })
      .from(text_gesture_revisions)
      .leftJoin(agent_chats, eq(agent_chats.id, text_gesture_revisions.chat_id))
      .where(eq(text_gesture_revisions.text_gesture_id, gestureId))
      .orderBy(desc(text_gesture_revisions.revision_no))
      .limit(100)
  );
  const names = yield* userNames(rows.map((row) => row.user_id));
  return rows.map((row) => ({
    ...row,
    user_name: row.user_id ? (names.get(row.user_id) ?? null) : null
  }));
});

/** Save an older version again, as a new revision (history is never rewritten). */
export const revertGestureRevision = Effect.fn('gesture_review.revert')(function* (input: {
  gestureId: number;
  revisionId: number;
  expectedRevision: number;
  userId: string;
}) {
  const [revision] = yield* dbRun('gesture_review.find_revision', (client) =>
    client
      .select()
      .from(text_gesture_revisions)
      .where(
        and(
          eq(text_gesture_revisions.id, input.revisionId),
          eq(text_gesture_revisions.text_gesture_id, input.gestureId)
        )
      )
      .limit(1)
  );
  if (!revision) {
    return yield* Effect.fail(
      NotFoundError.make({ resource: 'text_gesture_revision', message: 'Version not found' })
    );
  }
  const current = yield* getGestureForAgent(input.gestureId);
  if (revision.revision_no === current.revision) {
    return yield* Effect.fail(
      BadRequestError.make({ message: 'This is already the saved version' })
    );
  }
  return yield* editTextGestureData({
    id: current.id,
    uuid: current.uuid,
    gestures: revision.gestures,
    fontFamily: revision.font_family,
    fontSize: revision.font_size,
    textCenterOffset: revision.text_center_offset,
    expectedRevision: input.expectedRevision,
    provenance: { source: 'revert', userId: input.userId, revertedFrom: revision.id }
  });
});

const gestureMissing = () =>
  NotFoundError.make({ resource: 'text_gesture', message: 'Gesture not found' });

/**
 * Replace the notes. `previousNotes` is what the admin edited: notes changed by someone else
 * meanwhile are a conflict, not overwritten.
 */
export const setGestureAgentNotes = Effect.fn('gesture_review.set_agent_notes')(function* (input: {
  gestureId: number;
  notes: string;
  previousNotes: string;
}) {
  const outcome = yield* dbTransaction('gesture_review.set_agent_notes', async (tx) => {
    const [row] = await tx
      .select({ agent_notes: text_gestures.agent_notes })
      .from(text_gestures)
      .where(eq(text_gestures.id, input.gestureId))
      .for('update');
    if (!row) return 'missing' as const;
    if (row.agent_notes.trim() !== input.previousNotes.trim()) return 'conflict' as const;
    await tx
      .update(text_gestures)
      .set({ agent_notes: input.notes.trim() })
      .where(eq(text_gestures.id, input.gestureId));
    return 'saved' as const;
  });
  if (outcome === 'missing') return yield* Effect.fail(gestureMissing());
  if (outcome === 'conflict') {
    return yield* Effect.fail(
      ConflictError.make({
        message: 'The notes were changed by someone else meanwhile. Reload them and edit again.'
      })
    );
  }
  return { updated: true as const };
});

/** Add one line to the notes (an accepted agent suggestion), on top of whatever is saved now. */
export const addGestureAgentNote = Effect.fn('gesture_review.add_agent_note')(function* (input: {
  gestureId: number;
  note: string;
}) {
  const outcome = yield* dbTransaction('gesture_review.add_agent_note', async (tx) => {
    const [row] = await tx
      .select({ agent_notes: text_gestures.agent_notes })
      .from(text_gestures)
      .where(eq(text_gestures.id, input.gestureId))
      .for('update');
    if (!row) return 'missing' as const;
    const next = withNote(row.agent_notes, input.note);
    if (next.length > MAX_AGENT_NOTES_LENGTH) return 'full' as const;
    await tx
      .update(text_gestures)
      .set({ agent_notes: next })
      .where(eq(text_gestures.id, input.gestureId));
    return 'saved' as const;
  });
  if (outcome === 'missing') return yield* Effect.fail(gestureMissing());
  if (outcome === 'full') {
    return yield* Effect.fail(
      BadRequestError.make({ message: 'The notes are full; shorten them in the gesture dialog.' })
    );
  }
  return { updated: true as const };
});

/** The same akṣara in the other scripts (shared `text_key`). */
export const listSiblingGestures = Effect.fn('gesture_review.siblings')(function* (gesture: {
  id: number;
  text_key: string;
}) {
  return yield* dbRun('gesture_review.siblings', (client) =>
    client
      .select({
        id: text_gestures.id,
        text: text_gestures.text,
        script_id: text_gestures.script_id,
        strokes: strokeCount
      })
      .from(text_gestures)
      .where(
        and(eq(text_gestures.text_key, gesture.text_key), sql`${text_gestures.id} <> ${gesture.id}`)
      )
      .orderBy(text_gestures.script_id)
  );
});

export type LatestReviewProposal =
  | {
      kind: 'batch';
      item_id: number;
      batch_id: number;
      batch_title: string;
      chat_id: string | null;
      tool_call_id: string | null;
      proposal: ProposedGesture;
      based_on_revision: number | null;
      cost: number;
      is_transfer: boolean;
    }
  | {
      kind: 'chat';
      chat_id: string;
      chat_title: string;
      tool_call_id: string;
      proposal: ProposedGesture;
      /** Set when this chat is a batch run that was steered to a newer proposal. */
      batch_id: number | null;
      batch_title: string | null;
      batch_item_id: number | null;
    };

/**
 * Everything the Run-First Review Dialog (and editor agent panel) shows for one gesture:
 * saved strokes, the latest actionable proposal (pending batch item or newer chat proposal),
 * sibling scripts, and chats.
 */
export const getGestureReviewData = Effect.fn('gesture_review.dialog')(function* (input: {
  gestureId: number;
  batchId?: number;
}) {
  const gesture = yield* getGestureForAgent(input.gestureId);
  const [siblings, chats, pendingBatchRows] = yield* Effect.all(
    [
      listSiblingGestures(gesture),
      listChatsForGesture(input.gestureId),
      dbRun('gesture_review.pending_batch_item', (client) =>
        client
          .select({
            id: agent_batch_items.id,
            batch_id: agent_batch_items.batch_id,
            batch_title: agent_batches.title,
            chat_id: agent_batch_items.chat_id,
            tool_call_id: agent_batch_items.tool_call_id,
            proposal: agent_batch_items.proposal,
            based_on_revision: agent_batch_items.based_on_revision,
            cost: agent_batch_items.cost
          })
          .from(agent_batch_items)
          .innerJoin(agent_batches, eq(agent_batches.id, agent_batch_items.batch_id))
          .where(
            and(
              eq(agent_batch_items.text_gesture_id, input.gestureId),
              eq(agent_batch_items.status, 'proposed'),
              input.batchId !== undefined
                ? eq(agent_batch_items.batch_id, input.batchId)
                : undefined
            )
          )
          .orderBy(desc(agent_batch_items.id))
          .limit(1)
      )
    ],
    { concurrency: 'unbounded' }
  );

  const names = yield* userNames(chats.map((chat) => chat.user_id));
  const namedChats = chats.map((chat) => ({ ...chat, user_name: names.get(chat.user_id) ?? null }));

  let latest_proposal: LatestReviewProposal | null = null;
  const batchItem = pendingBatchRows[0];

  if (batchItem && batchItem.proposal) {
    // If the batch run's chat was steered to a newer proposal, show that newer proposal instead.
    if (batchItem.chat_id) {
      const messages = yield* loadAgentMessages(batchItem.chat_id);
      const chatLatest = latestChatProposal(messages, input.gestureId);
      if (chatLatest && chatLatest.toolCallId !== batchItem.tool_call_id) {
        const chatMeta = namedChats.find((c) => c.id === batchItem.chat_id);
        latest_proposal = {
          kind: 'chat',
          chat_id: batchItem.chat_id,
          chat_title: chatMeta?.title ?? '',
          tool_call_id: chatLatest.toolCallId,
          proposal: chatLatest.proposal,
          batch_id: batchItem.batch_id,
          batch_title: batchItem.batch_title,
          batch_item_id: batchItem.id
        };
      }
    }
    if (!latest_proposal) {
      latest_proposal = {
        kind: 'batch',
        item_id: batchItem.id,
        batch_id: batchItem.batch_id,
        batch_title: batchItem.batch_title,
        chat_id: batchItem.chat_id,
        tool_call_id: batchItem.tool_call_id,
        proposal: batchItem.proposal,
        based_on_revision: batchItem.based_on_revision,
        cost: batchItem.cost,
        is_transfer: isSignTransferToolCallId(batchItem.tool_call_id)
      };
    }
  } else {
    // No pending batch proposal: check the newest chat with an unapplied proposal newer than the last save.
    const candidateChat = namedChats.find(
      (c) =>
        c.last_proposal_at !== null &&
        (c.applied_at === null || c.last_proposal_at.getTime() > c.applied_at.getTime()) &&
        c.last_proposal_at.getTime() > gesture.updated_at.getTime()
    );
    if (candidateChat) {
      const messages = yield* loadAgentMessages(candidateChat.id);
      const chatLatest = latestChatProposal(messages, input.gestureId);
      if (chatLatest) {
        latest_proposal = {
          kind: 'chat',
          chat_id: candidateChat.id,
          chat_title: candidateChat.title,
          tool_call_id: chatLatest.toolCallId,
          proposal: chatLatest.proposal,
          batch_id: null,
          batch_title: null,
          batch_item_id: null
        };
      }
    }
  }

  return {
    gesture,
    siblings,
    chats: namedChats,
    latest_proposal
  };
});

/**
 * Send follow-up instructions for a gesture right from the Review Dialog. Reuses the run's
 * focused chat when available (or creates one) and streams the reply in the background.
 */
export const steerGestureRun = Effect.fn('gesture_review.steer')(function* (input: {
  gestureId: number;
  chatId?: string | null;
  text: string;
  model?: AgentModelId;
  userId: string;
}) {
  const gesture = yield* getGestureForAgent(input.gestureId);
  let targetChatId: string | null = null;
  let targetModel: AgentModelId = input.model ?? AGENT_KIND_META.gesture_creator.defaultModel;

  if (input.chatId) {
    const existing = yield* Effect.result(findAgentChat(input.chatId));
    if (
      existing._tag === 'Success' &&
      existing.success.agent_kind === 'gesture_creator' &&
      (existing.success.focus_gesture_id === null ||
        existing.success.focus_gesture_id === input.gestureId)
    ) {
      targetChatId = existing.success.id;
      const parsedModel = agent_model_id_schema.safeParse(existing.success.model);
      targetModel =
        input.model ??
        (parsedModel.success
          ? parsedModel.data
          : coerceAgentModelId(
              existing.success.model,
              AGENT_KIND_META.gesture_creator.defaultModel
            ));
    }
  }

  if (!targetChatId) {
    const script = get_script_from_id(gesture.script_id) ?? String(gesture.script_id);
    const created = yield* createAgentChat({
      id: crypto.randomUUID(),
      model: targetModel,
      agent_kind: 'gesture_creator',
      user_id: input.userId,
      focus_gesture_id: gesture.id,
      title: `${gesture.text} (${script})`
    });
    targetChatId = created.id;
  }

  const chatId = targetChatId;
  const model = targetModel;
  const message = {
    id: crypto.randomUUID(),
    role: 'user' as const,
    parts: [{ type: 'text' as const, text: input.text.trim() }]
  };

  yield* enqueueBackground(() =>
    import('~/effect/runtime').then(({ appRuntime }) =>
      appRuntime.runPromise(
        startAgentTurn({ chatId, message, model, withClientStream: false }).pipe(
          Effect.flatMap((turn) => Effect.promise(() => turn.done)),
          Effect.ignore
        )
      )
    )
  );

  return { chat_id: chatId };
});

/** Every gesture with its script, category, lesson order and stroke count, for the New Batch picker. */
export const listBatchPickerGestures = Effect.fn('gesture_review.batch_picker')(function* () {
  const [gestures, categories] = yield* Effect.all(
    [
      dbRun('gesture_review.picker_gestures', (client) => {
        const pendingBatches = client
          .select({
            gesture_id: agent_batch_items.text_gesture_id,
            pending: sql<boolean>`true`.as('pending')
          })
          .from(agent_batch_items)
          .where(eq(agent_batch_items.status, 'proposed'))
          .groupBy(agent_batch_items.text_gesture_id)
          .as('pending_batches');
        return client
          .select({
            id: text_gestures.id,
            text: text_gestures.text,
            text_key: text_gestures.text_key,
            script_id: text_gestures.script_id,
            strokes: strokeCount,
            revision: text_gestures.revision,
            category_id: gesture_text_key_lesson_category_join.lesson_category_id,
            lesson_order: sql<
              number | null
            >`case when ${text_lessons.category_id} = ${gesture_text_key_lesson_category_join.lesson_category_id} then ${text_lessons.order} end`,
            has_pending_proposal: sql<boolean>`coalesce(${pendingBatches.pending}, false)`
          })
          .from(text_gestures)
          .leftJoin(pendingBatches, eq(pendingBatches.gesture_id, text_gestures.id))
          .leftJoin(
            gesture_text_key_lesson_category_join,
            and(
              eq(gesture_text_key_lesson_category_join.gesture_text_key, text_gestures.text_key),
              eq(gesture_text_key_lesson_category_join.lang_id, DEFAULT_GESTURE_CATEGORY_LANG_ID)
            )
          )
          .leftJoin(
            text_lessons,
            and(
              eq(text_lessons.text_key, text_gestures.text_key),
              eq(text_lessons.lang_id, DEFAULT_GESTURE_CATEGORY_LANG_ID)
            )
          )
          .orderBy(
            asc(text_gestures.script_id),
            sql`${text_lessons.order} ASC NULLS LAST`,
            asc(text_gestures.id)
          );
      }),
      dbRun('gesture_review.picker_categories', (client) =>
        client
          .select({ id: lesson_categories.id, name: lesson_categories.name })
          .from(lesson_categories)
          .where(eq(lesson_categories.lang_id, DEFAULT_GESTURE_CATEGORY_LANG_ID))
          .orderBy(asc(lesson_categories.order))
      )
    ],
    { concurrency: 'unbounded' }
  );

  return {
    categories,
    gestures: gestures.map((g) => ({
      ...g,
      has_pending_proposal: !!g.has_pending_proposal
    }))
  };
});
