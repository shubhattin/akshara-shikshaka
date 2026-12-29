import { listSidebarGestures } from '~/agents/server/sidebar';
import { Effect } from 'effect';
import { z } from 'zod';
import { protectedAdminProcedure, t } from '~/api/trpc_init';
import { runTrpcEffect } from '~/effect/run';
import { agent_kind_schema } from '~/agents/agent_kinds';
import { agent_model_id_schema } from '~/agents/models';
import {
  applyProposedGesture,
  countGesturesWithBase,
  getGestureForAgent,
  listMentionableGestures
} from '~/agents/server/gestures';
import { agentContext } from '~/agents/prompts/instructions';
import { getBatchReusePreview } from '~/agents/server/batch_reuse';
import {
  createAgentChat,
  deleteAgentChat,
  findAgentChat,
  listAgentChats,
  listChatsForGesture,
  loadAgentMessages,
  renameAgentChat,
  requestChatStop
} from '~/agents/server/chat_store';
import {
  addGestureAgentNote,
  getGestureReviewData,
  getProposalDraft,
  listBatchPickerGestures,
  listGestureRevisions,
  reorderSavedStrokes,
  revertGestureRevision,
  setGestureAgentNotes
} from '~/agents/server/gesture_review';
import { loadFocusContext } from '~/agents/server/focus';
import { MAX_AGENT_NOTES_LENGTH } from '~/agents/gesture_review';
import { batch_title_schema, create_batch_input_schema, MAX_BATCH_GESTURES } from '~/agents/batch';
import { FONT_FAMILIES } from '~/state/font_families';
import {
  acceptItem,
  cancelBatch,
  createBatch,
  deleteBatch,
  getBatch,
  listBatchProposals,
  listBatches,
  rejectItem,
  renameBatch,
  reorderItemProposal,
  restoreItem,
  rerunItems
} from '~/agents/server/batches';

const chat_id_schema = z.string().min(1).max(64);

const gesture_id_schema = z.int().positive();

/** Which font of a gesture; left out, the one the gesture is shown in unless noted otherwise. */
const font_family_schema = z.enum(FONT_FAMILIES);

/** Every chat (chats are shared between admins), newest first. */
const list_chats_route = protectedAdminProcedure.query(() => runTrpcEffect(listAgentChats()));

/** The sidebar's Gestures tab: gestures with focused chats or batch runs. */
const sidebar_gestures_route = protectedAdminProcedure.query(() =>
  runTrpcEffect(listSidebarGestures())
);

const get_chat_route = protectedAdminProcedure
  .input(z.object({ id: chat_id_schema }))
  .query(({ input }) =>
    runTrpcEffect(
      Effect.gen(function* () {
        const chat = yield* findAgentChat(input.id);
        const messages = yield* loadAgentMessages(input.id);
        return { chat, messages };
      })
    )
  );

const create_chat_route = protectedAdminProcedure
  .input(
    z.object({
      id: chat_id_schema,
      model: agent_model_id_schema,
      agent_kind: agent_kind_schema,
      /** A focused chat: works on this one gesture only (Gesture Creator). */
      focus_gesture_id: gesture_id_schema.optional(),
      /** The one font it draws; its variant may not exist yet. */
      focus_font_family: font_family_schema.optional()
    })
  )
  .mutation(({ input, ctx }) => runTrpcEffect(createAgentChat({ ...input, user_id: ctx.user.id })));

const rename_chat_route = protectedAdminProcedure
  .input(z.object({ id: chat_id_schema, title: z.string().trim().min(1).max(120) }))
  .mutation(({ input }) => runTrpcEffect(renameAgentChat(input)));

/** Stop the chat's reply for real: it otherwise keeps generating server-side once the tab lets go. */
const stop_reply_route = protectedAdminProcedure
  .input(z.object({ id: chat_id_schema }))
  .mutation(({ input }) => runTrpcEffect(requestChatStop(input.id)));

const delete_chat_route = protectedAdminProcedure
  .input(z.object({ id: chat_id_schema }))
  .mutation(({ input }) => runTrpcEffect(deleteAgentChat(input.id)));

/** Everything the agent reads before the conversation, for the Context dialog. */
const get_context_route = protectedAdminProcedure
  .input(
    z.object({
      agent_kind: agent_kind_schema,
      focus_gesture_id: gesture_id_schema.optional(),
      focus_font_family: font_family_schema.optional()
    })
  )
  .query(({ input }) =>
    runTrpcEffect(
      Effect.gen(function* () {
        // only Gesture Creator chats are focused
        const focus =
          input.focus_gesture_id === undefined || input.agent_kind !== 'gesture_creator'
            ? null
            : yield* loadFocusContext(input.focus_gesture_id, input.focus_font_family);
        return agentContext(input.agent_kind, focus);
      })
    )
  );

/** Every gesture (all scripts), for the composer's `@` mention picker. */
const list_mentionable_gestures_route = protectedAdminProcedure.query(() =>
  runTrpcEffect(listMentionableGestures())
);

/**
 * One gesture in one font, with its strokes and glyph settings: the Gesture Creator's tools read
 * it. A font it does not have yet comes back empty, with `variant_exists: false`.
 */
const get_gesture_route = protectedAdminProcedure
  .input(z.object({ id: z.int().positive(), font_family: font_family_schema.optional() }))
  .query(({ input }) => runTrpcEffect(getGestureForAgent(input.id, input.font_family)));

/** Save a Gesture Creator proposal (read from the stored chat) to its gesture, in its font. */
const apply_gesture_route = protectedAdminProcedure
  .input(
    z.object({
      chat_id: chat_id_schema,
      tool_call_id: z.string().min(1).max(200),
      replace_existing: z.boolean(),
      /**
       * The saved version of the proposal's font the admin compared against; a newer save
       * meanwhile is a conflict. Null when the gesture had no variant in that font: it is added.
       */
      expected_revision: z.int().positive().nullable(),
      /** Show the gesture to learners in this font if it is still a draft. */
      set_current: z.boolean().optional()
    })
  )
  .mutation(({ input, ctx }) =>
    runTrpcEffect(
      applyProposedGesture({
        chatId: input.chat_id,
        toolCallId: input.tool_call_id,
        userId: ctx.user.id,
        replaceExisting: input.replace_existing,
        expectedRevision: input.expected_revision,
        setCurrentIfNone: input.set_current
      })
    )
  );

/**
 * Chats about one gesture: focused on it (with a font, only those in it), or free chats that
 * mentioned or proposed it.
 */
const chats_for_gesture_route = protectedAdminProcedure
  .input(z.object({ gesture_id: gesture_id_schema, font_family: font_family_schema.optional() }))
  .query(({ input }) => runTrpcEffect(listChatsForGesture(input.gesture_id, input.font_family)));

/** Everything the Run-First Review Dialog (and editor agent panel) shows about one gesture. */
const gesture_review_route = protectedAdminProcedure
  .input(
    z.object({
      gesture_id: gesture_id_schema,
      batch_id: z.int().positive().optional(),
      /** Left out: the font the batch ran it in, else the one it is shown in. */
      font_family: font_family_schema.optional()
    })
  )
  .query(({ input }) =>
    runTrpcEffect(
      getGestureReviewData({
        gestureId: input.gesture_id,
        batchId: input.batch_id,
        fontFamily: input.font_family
      })
    )
  );

/** The draft behind a chat's proposal, for the review dialog's Fix tab (loaded when it opens). */
const review_draft_route = protectedAdminProcedure
  .input(z.object({ chat_id: chat_id_schema, tool_call_id: z.string().min(1).max(200) }))
  .query(({ input }) =>
    runTrpcEffect(getProposalDraft({ chatId: input.chat_id, toolCallId: input.tool_call_id }))
  );

/** Saved versions of one font, or of every font of the gesture when none is given. */
const list_revisions_route = protectedAdminProcedure
  .input(z.object({ gesture_id: gesture_id_schema, font_family: font_family_schema.optional() }))
  .query(({ input }) => runTrpcEffect(listGestureRevisions(input.gesture_id, input.font_family)));

const revert_revision_route = protectedAdminProcedure
  .input(
    z.object({
      gesture_id: gesture_id_schema,
      revision_id: z.int().positive(),
      /** The saved version of the variant the revision belongs to. */
      expected_revision: z.int().positive()
    })
  )
  .mutation(({ input, ctx }) =>
    runTrpcEffect(
      revertGestureRevision({
        gestureId: input.gesture_id,
        revisionId: input.revision_id,
        expectedRevision: input.expected_revision,
        userId: ctx.user.id
      })
    )
  );

const set_agent_notes_route = protectedAdminProcedure
  .input(
    z.object({
      gesture_id: gesture_id_schema,
      notes: z.string().max(MAX_AGENT_NOTES_LENGTH),
      /** The notes the admin started editing from (a change meanwhile is a conflict) */
      previous_notes: z.string().max(MAX_AGENT_NOTES_LENGTH)
    })
  )
  .mutation(({ input }) =>
    runTrpcEffect(
      setGestureAgentNotes({
        gestureId: input.gesture_id,
        notes: input.notes,
        previousNotes: input.previous_notes
      })
    )
  );

/** Add an accepted agent suggestion to the notes. */
const add_agent_note_route = protectedAdminProcedure
  .input(z.object({ gesture_id: gesture_id_schema, note: z.string().min(1).max(600) }))
  .mutation(({ input }) =>
    runTrpcEffect(addGestureAgentNote({ gestureId: input.gesture_id, note: input.note }))
  );

/** Every gesture with its category and stroke count, for the New Batch picker dialog. */
const batch_picker_gestures_route = protectedAdminProcedure.query(() =>
  runTrpcEffect(listBatchPickerGestures())
);

// ---------------------------------------------------------------- batches

const batch_id_schema = z.int().positive();

/** Queue one Gesture Creator run per gesture (QStash in production). */
const create_batch_route = protectedAdminProcedure
  .input(create_batch_input_schema)
  .mutation(({ input, ctx }) => runTrpcEffect(createBatch(input, ctx.user.id)));

/**
 * How many selected gestures build on a base akṣara that has strokes (shown before a batch); with
 * the batch's font, strokes in it.
 */
const batch_base_coverage_route = protectedAdminProcedure
  .input(
    z.object({
      gesture_ids: z.array(z.int().positive()).max(MAX_BATCH_GESTURES),
      font_family: font_family_schema.optional()
    })
  )
  .query(({ input }) => runTrpcEffect(countGesturesWithBase(input.gesture_ids, input.font_family)));

/**
 * Base-stroke coverage and available same-font sign-transfer donors for a New Batch selection.
 */
const batch_reuse_preview_route = protectedAdminProcedure
  .input(
    z.object({
      gesture_ids: z.array(z.int().positive()).max(MAX_BATCH_GESTURES),
      font_family: font_family_schema
    })
  )
  .query(({ input }) => runTrpcEffect(getBatchReusePreview(input.gesture_ids, input.font_family)));

const list_batches_route = protectedAdminProcedure.query(() => runTrpcEffect(listBatches()));

/** Progress and every item's state; polled while the batch runs. */
const get_batch_route = protectedAdminProcedure
  .input(z.object({ batch_id: batch_id_schema }))
  .query(({ input }) => runTrpcEffect(getBatch(input.batch_id)));

/** Proposals with the strokes saved now, for the review board. */
const batch_proposals_route = protectedAdminProcedure
  .input(
    z.object({
      batch_id: batch_id_schema,
      item_ids: z.array(z.int().positive()).max(500).optional()
    })
  )
  .query(({ input }) =>
    runTrpcEffect(listBatchProposals({ batchId: input.batch_id, itemIds: input.item_ids }))
  );

const rename_batch_route = protectedAdminProcedure
  .input(z.object({ batch_id: batch_id_schema, title: batch_title_schema }))
  .mutation(({ input }) =>
    runTrpcEffect(renameBatch({ batchId: input.batch_id, title: input.title }))
  );

const cancel_batch_route = protectedAdminProcedure
  .input(z.object({ batch_id: batch_id_schema }))
  .mutation(({ input }) => runTrpcEffect(cancelBatch(input.batch_id)));

/** Delete a settled batch (refused while runs are queued or running). */
const delete_batch_route = protectedAdminProcedure
  .input(z.object({ batch_id: batch_id_schema }))
  .mutation(({ input }) => runTrpcEffect(deleteBatch(input.batch_id)));

/** Run failed, proposal-less, cancelled or stuck items again (all of them when no ids). */
const rerun_batch_items_route = protectedAdminProcedure
  .input(
    z.object({
      batch_id: batch_id_schema,
      item_ids: z.array(z.int().positive()).max(500).optional()
    })
  )
  .mutation(({ input }) =>
    runTrpcEffect(rerunItems({ batchId: input.batch_id, itemIds: input.item_ids }))
  );

/** Save an item's proposal to its gesture, in the item's font. */
const accept_batch_item_route = protectedAdminProcedure
  .input(
    z.object({
      item_id: z.int().positive(),
      /** The proposal the admin looked at; a newer one on the item meanwhile is a conflict. */
      expected_tool_call_id: z.string().min(1).max(200).nullable().optional(),
      /** Show the gesture to learners in this font if it is still a draft. */
      set_current: z.boolean().optional()
    })
  )
  .mutation(({ input, ctx }) =>
    runTrpcEffect(
      acceptItem({
        itemId: input.item_id,
        userId: ctx.user.id,
        expectedToolCallId: input.expected_tool_call_id,
        setCurrent: input.set_current
      })
    )
  );

const reject_batch_item_route = protectedAdminProcedure
  .input(z.object({ item_id: z.int().positive() }))
  .mutation(({ input, ctx }) =>
    runTrpcEffect(rejectItem({ itemId: input.item_id, userId: ctx.user.id }))
  );

/**
 * The strokes as the Fix tab edited them (see `StrokeOrderEntry`): each a chain of pieces of the
 * drawn strokes, so a stroke can be reordered, reversed, split or joined.
 */
const stroke_piece_schema = z.object({
  from: z.int().positive().max(64),
  range: z.tuple([z.int().min(0).max(100_000), z.int().min(0).max(100_000)]),
  reversed: z.boolean()
});
const stroke_order_schema = z
  .array(z.object({ pieces: z.array(stroke_piece_schema).min(1).max(64) }))
  .min(1)
  .max(64);

/** Save the saved strokes in a new order (no agent): a new version. */
const reorder_saved_strokes_route = protectedAdminProcedure
  .input(
    z.object({
      gesture_id: gesture_id_schema,
      font_family: font_family_schema.optional(),
      order: stroke_order_schema,
      expected_revision: z.int().positive()
    })
  )
  .mutation(({ input, ctx }) =>
    runTrpcEffect(
      reorderSavedStrokes({
        gestureId: input.gesture_id,
        fontFamily: input.font_family,
        order: input.order,
        expectedRevision: input.expected_revision,
        userId: ctx.user.id
      })
    )
  );

/** Put a batch item's pending proposal in a new order (no agent); it stays to review. */
const reorder_batch_proposal_route = protectedAdminProcedure
  .input(z.object({ item_id: z.int().positive(), order: stroke_order_schema }))
  .mutation(({ input }) =>
    runTrpcEffect(reorderItemProposal({ itemId: input.item_id, order: input.order }))
  );

/** A rejected or superseded proposal back to review. */
const restore_batch_item_route = protectedAdminProcedure
  .input(z.object({ item_id: z.int().positive() }))
  .mutation(({ input }) => runTrpcEffect(restoreItem({ itemId: input.item_id })));

export const agents_router = t.router({
  create_batch: create_batch_route,
  batch_base_coverage: batch_base_coverage_route,
  batch_reuse_preview: batch_reuse_preview_route,
  batch_picker_gestures: batch_picker_gestures_route,
  list_batches: list_batches_route,
  get_batch: get_batch_route,
  batch_proposals: batch_proposals_route,
  rename_batch: rename_batch_route,
  cancel_batch: cancel_batch_route,
  delete_batch: delete_batch_route,
  rerun_batch_items: rerun_batch_items_route,
  accept_batch_item: accept_batch_item_route,
  reject_batch_item: reject_batch_item_route,
  restore_batch_item: restore_batch_item_route,
  reorder_batch_proposal: reorder_batch_proposal_route,
  reorder_saved_strokes: reorder_saved_strokes_route,
  list_chats: list_chats_route,
  sidebar_gestures: sidebar_gestures_route,
  get_chat: get_chat_route,
  create_chat: create_chat_route,
  rename_chat: rename_chat_route,
  delete_chat: delete_chat_route,
  stop_reply: stop_reply_route,
  get_context: get_context_route,
  list_mentionable_gestures: list_mentionable_gestures_route,
  get_gesture: get_gesture_route,
  apply_gesture: apply_gesture_route,
  chats_for_gesture: chats_for_gesture_route,
  gesture_review: gesture_review_route,
  review_draft: review_draft_route,
  list_revisions: list_revisions_route,
  revert_revision: revert_revision_route,
  set_agent_notes: set_agent_notes_route,
  add_agent_note: add_agent_note_route
});
