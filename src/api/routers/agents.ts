import { listSidebarGestures } from '~/agents/server/sidebar';
import { Effect } from 'effect';
import { z } from 'zod';
import { protectedAdminProcedure, t } from '~/api/trpc_init';
import { DictClient } from '~/effect/dict';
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
import { applyLessonWords } from '~/agents/server/apply_lesson_words';
import { listChatsForLesson } from '~/agents/server/chat_lessons';
import {
  findLessonSummary,
  getLessonForAgent,
  listLessonsForPicker,
  loadFocusLesson
} from '~/agents/server/lessons';
import { LESSON_WORD_MEANING_MAX_LENGTH } from '~/util/lesson_word_limits';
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
import {
  acceptWordBatchItem,
  bulkAcceptWordBatchItems,
  cancelWordBatch,
  createWordBatch,
  deleteWordBatch,
  getWordBatch,
  listWordBatches,
  listWordBatchPickerLessons,
  listWordBatchProposals,
  rejectWordBatchItem,
  renameWordBatch,
  rerunWordBatchItems,
  restoreWordBatchItem
} from '~/agents/server/word_batches';
import { enqueueCoupledWordImage } from '~/agents/server/coupled_images';
import { createImageBatch } from '~/agents/server/image_batch_create';
import {
  cancelImageBatch,
  deleteImageBatch,
  getImageBatch,
  getStagedImageQueue,
  listImageBatches,
  listImageBatchPickerWords,
  renameImageBatch,
  retryImageBatchJobs
} from '~/agents/server/image_batches';
import {
  approveImageJob,
  listLessonImageJobs,
  queueSingleWordImage,
  regenerateImageJob,
  rejectImageJob
} from '~/agents/server/image_job_review';
import { flushStagedImageJobs, pollOpenAiBatch } from '~/agents/server/image_openai_batches';
import {
  create_image_batch_input_schema,
  IMAGE_TRANSPORTS,
  MAX_IMAGE_BATCH_WORDS
} from '~/agents/image_batch';
import {
  create_word_batch_input_schema,
  MAX_WORD_BATCH_LESSONS,
  word_batch_accept_word_schema,
  WORD_BATCH_APPLY_MODES
} from '~/agents/word_batch';

const chat_id_schema = z.string().min(1).max(64);

const gesture_id_schema = z.int().positive();

const lesson_id_schema = z.int().positive();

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
        /** The lesson a focused Word Creator chat is about */
        const focus_lesson =
          chat.focus_lesson_id === null ? null : yield* findLessonSummary(chat.focus_lesson_id);
        return { chat, messages, focus_lesson };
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
      focus_font_family: font_family_schema.optional(),
      /** A focused Word Creator chat: finds words for this one lesson only. */
      focus_lesson_id: lesson_id_schema.optional()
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

/** MCP tools exposed by `dict` that Word Creator actively wraps and calls. */
const WORD_CREATOR_MCP_TOOLS = new Map<string, string>([
  ['find_words_by_akshara', 'find_dict_words'],
  ['search_dictionaries', 'lookup_dict_word'],
  ['get_entry', 'lookup_dict_word'],
  ['vidyut_decline', 'lookup_dict_word']
]);

/** Everything the agent reads before the conversation, for the Context dialog. */
const get_context_route = protectedAdminProcedure
  .input(
    z.object({
      agent_kind: agent_kind_schema,
      focus_gesture_id: gesture_id_schema.optional(),
      focus_font_family: font_family_schema.optional(),
      focus_lesson_id: lesson_id_schema.optional()
    })
  )
  .query(({ input }) =>
    runTrpcEffect(
      Effect.gen(function* () {
        // only Gesture Creator chats are focused on a gesture, and Word Creator ones on a lesson
        const focus =
          input.focus_gesture_id === undefined || input.agent_kind !== 'gesture_creator'
            ? null
            : yield* loadFocusContext(input.focus_gesture_id, input.focus_font_family);
        const [focusLesson, dictServerInfo] = yield* Effect.all(
          [
            input.focus_lesson_id === undefined || input.agent_kind !== 'word_creator'
              ? Effect.succeed(null)
              : loadFocusLesson(input.focus_lesson_id),
            input.agent_kind === 'word_creator'
              ? Effect.flatMap(DictClient, (dict) => dict.getServerInfo())
              : Effect.succeed(null)
          ],
          { concurrency: 'unbounded' }
        );
        const context = agentContext(input.agent_kind, focus, focusLesson);
        const mcp_servers = dictServerInfo
          ? [
              (() => {
                const tools = dictServerInfo.tools
                  .map((tool) => ({
                    name: tool.name,
                    description: tool.description,
                    in_use: WORD_CREATOR_MCP_TOOLS.has(tool.name),
                    exposed_as: WORD_CREATOR_MCP_TOOLS.get(tool.name) ?? null
                  }))
                  .sort(
                    (a, b) => Number(b.in_use) - Number(a.in_use) || a.name.localeCompare(b.name)
                  );
                const in_use_count =
                  tools.length > 0
                    ? tools.filter((tool) => tool.in_use).length
                    : WORD_CREATOR_MCP_TOOLS.size;
                return {
                  name: dictServerInfo.server_name ?? 'sans-dict',
                  version: dictServerInfo.server_version ?? null,
                  endpoint: dictServerInfo.endpoint,
                  configured: dictServerInfo.configured,
                  connected: dictServerInfo.connected,
                  error: dictServerInfo.error ?? null,
                  instructions: dictServerInfo.instructions ?? null,
                  total_tools: tools.length,
                  in_use_count,
                  agent_wrappers: ['find_dict_words', 'lookup_dict_word'],
                  tools
                };
              })()
            ]
          : [];
        return { ...context, mcp_servers };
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

// ---------------------------------------------------------------- lesson words

/** One lesson with its category, revision and words (and whether each has an image and audio). */
const get_lesson_route = protectedAdminProcedure
  .input(z.object({ lesson_id: lesson_id_schema }))
  .query(({ input }) => runTrpcEffect(getLessonForAgent(input.lesson_id)));

/** Lessons with their word counts, to start a focused chat or mention one. */
const list_lessons_for_picker_route = protectedAdminProcedure
  .input(
    z.object({
      /** Part of a lesson's text, key or category, or its id */
      search: z.string().max(100).optional(),
      lang_id: z.int().positive().optional(),
      category_id: z.int().positive().optional(),
      limit: z.int().min(1).max(1000).optional()
    })
  )
  .query(({ input }) =>
    runTrpcEffect(
      listLessonsForPicker({
        search: input.search,
        langId: input.lang_id,
        categoryId: input.category_id,
        limit: input.limit
      })
    )
  );

/** Chats about one lesson: focused on it, or free chats that mentioned it or proposed its words. */
const list_lesson_chats_route = protectedAdminProcedure
  .input(z.object({ lesson_id: lesson_id_schema }))
  .query(({ input }) => runTrpcEffect(listChatsForLesson(input.lesson_id)));

/** Save the words picked from a Word Creator proposal (meanings may be edited) to their lesson. */
const apply_lesson_words_route = protectedAdminProcedure
  .input(
    z.object({
      lesson_id: lesson_id_schema,
      words: z
        .array(
          z.object({
            word: z.string().trim().min(1).max(100),
            text_en: z.string().trim().min(1).max(LESSON_WORD_MEANING_MAX_LENGTH)
          })
        )
        .min(1)
        .max(50),
      /** `append` (default) adds the words the lesson lacks; `replace` makes these its only ones */
      mode: z.enum(['append', 'replace']).optional(),
      /** The lesson's revision the admin saw; a save meanwhile is a conflict. */
      expected_revision: z.int().positive().optional(),
      /** The chat that proposed them */
      chat_id: chat_id_schema.optional(),
      /** Copy missing images and audios from the same words in other lessons (default true) */
      reuse_cross_lesson_media: z.boolean().optional()
    })
  )
  .mutation(({ input, ctx }) =>
    runTrpcEffect(
      applyLessonWords({
        lessonId: input.lesson_id,
        words: input.words,
        mode: input.mode,
        expectedRevision: input.expected_revision,
        chatId: input.chat_id,
        userId: ctx.user.id,
        reuseCrossLessonMedia: input.reuse_cross_lesson_media
      })
    )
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

// ---------------------------------------------------------------- word batches

const word_item_id_schema = z.int().positive();
const word_item_ids_schema = z.array(word_item_id_schema).min(1).max(MAX_WORD_BATCH_LESSONS);

/** Lessons of a language with their word and media counts, to start a word batch from. */
const word_batch_picker_lessons_route = protectedAdminProcedure
  .input(z.object({ lang_id: z.int().positive().optional() }).optional())
  .query(({ input }) => runTrpcEffect(listWordBatchPickerLessons({ langId: input?.lang_id })));

/** Queue one Word Creator run per lesson (QStash in production). */
const create_word_batch_route = protectedAdminProcedure
  .input(create_word_batch_input_schema)
  .mutation(({ input, ctx }) => runTrpcEffect(createWordBatch(input, ctx.user.id)));

const list_word_batches_route = protectedAdminProcedure.query(() =>
  runTrpcEffect(listWordBatches())
);

/** Progress, and every item with its proposal as things stand now. */
const get_word_batch_route = protectedAdminProcedure
  .input(
    z.object({
      batch_id: batch_id_schema,
      /** false leaves the proposals out, to poll the progress of a large batch */
      include_proposals: z.boolean().optional()
    })
  )
  .query(({ input }) =>
    runTrpcEffect(
      getWordBatch(input.batch_id, { includeProposals: input.include_proposals ?? true })
    )
  );

/** Proposals waiting for review (or of these items) with the words each lesson has now. */
const word_batch_proposals_route = protectedAdminProcedure
  .input(z.object({ batch_id: batch_id_schema, item_ids: word_item_ids_schema.optional() }))
  .query(({ input }) =>
    runTrpcEffect(listWordBatchProposals({ batchId: input.batch_id, itemIds: input.item_ids }))
  );

/** Save an item's words to its lesson. */
const accept_word_batch_item_route = protectedAdminProcedure
  .input(
    z.object({
      item_id: word_item_id_schema,
      /** The words picked, in order; the recommended ones when left out */
      words: z.array(word_batch_accept_word_schema).min(1).max(50).optional(),
      /** Left out: as the batch was set up */
      mode: z.enum(WORD_BATCH_APPLY_MODES).optional(),
      reuse_cross_lesson_media: z.boolean().optional(),
      /** Save although the lesson was edited since the run */
      force_override_revision: z.boolean().optional(),
      /** Latest lesson revision the admin saw; checked under lock even when forcing */
      expected_revision: z.int().positive().optional(),
      /** The proposal the admin looked at; a newer one on the item meanwhile is a conflict. */
      expected_tool_call_id: z.string().min(1).max(200).nullable().optional()
    })
  )
  .mutation(({ input, ctx }) =>
    runTrpcEffect(
      acceptWordBatchItem({
        itemId: input.item_id,
        userId: ctx.user.id,
        words: input.words,
        mode: input.mode,
        reuseCrossLessonMedia: input.reuse_cross_lesson_media,
        forceOverrideRevision: input.force_override_revision,
        expectedRevision: input.expected_revision,
        expectedToolCallId: input.expected_tool_call_id
      })
    )
  );

/** Accept the recommended words of these items (every waiting one when no ids). */
const bulk_accept_word_batch_items_route = protectedAdminProcedure
  .input(
    z.object({
      batch_id: batch_id_schema,
      item_ids: word_item_ids_schema.optional(),
      items: z
        .array(
          z.object({
            item_id: word_item_id_schema,
            expected_tool_call_id: z.string().min(1).max(200).nullable()
          })
        )
        .min(1)
        .max(MAX_WORD_BATCH_LESSONS)
        .optional()
    })
  )
  .mutation(({ input, ctx }) =>
    runTrpcEffect(
      bulkAcceptWordBatchItems({
        batchId: input.batch_id,
        itemIds: input.item_ids,
        items: input.items,
        userId: ctx.user.id
      })
    )
  );

const reject_word_batch_item_route = protectedAdminProcedure
  .input(z.object({ item_id: word_item_id_schema }))
  .mutation(({ input, ctx }) =>
    runTrpcEffect(rejectWordBatchItem({ itemId: input.item_id, userId: ctx.user.id }))
  );

/** A rejected or superseded proposal back to review. */
const restore_word_batch_item_route = protectedAdminProcedure
  .input(z.object({ item_id: word_item_id_schema }))
  .mutation(({ input }) => runTrpcEffect(restoreWordBatchItem({ itemId: input.item_id })));

/** Run failed, proposal-less, cancelled or stuck items again (all of them when no ids). */
const rerun_word_batch_items_route = protectedAdminProcedure
  .input(z.object({ batch_id: batch_id_schema, item_ids: word_item_ids_schema.optional() }))
  .mutation(({ input }) =>
    runTrpcEffect(rerunWordBatchItems({ batchId: input.batch_id, itemIds: input.item_ids }))
  );

const cancel_word_batch_route = protectedAdminProcedure
  .input(z.object({ batch_id: batch_id_schema }))
  .mutation(({ input }) => runTrpcEffect(cancelWordBatch(input.batch_id)));

/** Delete a settled word batch (refused while runs are queued or running). */
const delete_word_batch_route = protectedAdminProcedure
  .input(z.object({ batch_id: batch_id_schema }))
  .mutation(({ input }) => runTrpcEffect(deleteWordBatch(input.batch_id)));

const rename_word_batch_route = protectedAdminProcedure
  .input(z.object({ batch_id: batch_id_schema, title: batch_title_schema }))
  .mutation(({ input }) =>
    runTrpcEffect(renameWordBatch({ batchId: input.batch_id, title: input.title }))
  );

// ---------------------------------------------------------------- image batches

const image_job_id_schema = z.int().positive();
const image_transport_schema = z.enum(IMAGE_TRANSPORTS);
/** The whole prompt; left out, the standard one of the word. */
const image_prompt_schema = z.string().trim().min(1).max(8000);

/** Every word of a language (Sanskrit when left out) with its picture, and counts per language. */
const image_batch_picker_words_route = protectedAdminProcedure
  .input(z.object({ lang_id: z.int().positive().optional() }).optional())
  .query(({ input }) => runTrpcEffect(listImageBatchPickerWords({ langId: input?.lang_id })));

/** Queue a picture per word: through OpenAI's Batch API, or at once. */
const create_image_batch_route = protectedAdminProcedure
  .input(create_image_batch_input_schema)
  .mutation(({ input, ctx }) => runTrpcEffect(createImageBatch(input, ctx.user.id)));

const list_image_batches_route = protectedAdminProcedure.query(() =>
  runTrpcEffect(listImageBatches())
);

/** Progress, every job with its pictures, and the OpenAI batches they went out with. */
const get_image_batch_route = protectedAdminProcedure
  .input(z.object({ batch_id: batch_id_schema }))
  .query(({ input }) => runTrpcEffect(getImageBatch(input.batch_id)));

const rename_image_batch_route = protectedAdminProcedure
  .input(z.object({ batch_id: batch_id_schema, title: batch_title_schema }))
  .mutation(({ input }) =>
    runTrpcEffect(renameImageBatch({ batchId: input.batch_id, title: input.title }))
  );

const cancel_image_batch_route = protectedAdminProcedure
  .input(z.object({ batch_id: batch_id_schema }))
  .mutation(({ input }) => runTrpcEffect(cancelImageBatch(input.batch_id)));

/** Delete a settled image batch (refused while pictures are still being made). */
const delete_image_batch_route = protectedAdminProcedure
  .input(z.object({ batch_id: batch_id_schema }))
  .mutation(({ input }) => runTrpcEffect(deleteImageBatch(input.batch_id)));

/** Generate failed, cancelled or stuck pictures again (all of them when no ids). */
const retry_image_batch_jobs_route = protectedAdminProcedure
  .input(
    z.object({
      batch_id: batch_id_schema,
      job_ids: z.array(image_job_id_schema).min(1).max(MAX_IMAGE_BATCH_WORDS).optional(),
      /** Left out: each through the transport it had */
      transport: image_transport_schema.optional(),
      /**
       * Also jobs whose `error_code` is one of `UNCERTAIN_SUBMISSION_CODES`: OpenAI may have them,
       * so they may be paid for twice. Left out: they are skipped
       */
      allow_uncertain_submissions: z.boolean().optional()
    })
  )
  .mutation(({ input }) =>
    runTrpcEffect(
      retryImageBatchJobs({
        batchId: input.batch_id,
        jobIds: input.job_ids,
        transport: input.transport,
        allowUncertainSubmissions: input.allow_uncertain_submissions
      })
    )
  );

/** Send the staged pictures (of one image batch, or all) to OpenAI now, however few. */
const flush_staged_image_jobs_route = protectedAdminProcedure
  .input(z.object({ batch_id: batch_id_schema.optional() }).optional())
  .mutation(({ input }) =>
    runTrpcEffect(flushStagedImageJobs({ batchId: input?.batch_id, drainAll: true }))
  );

/** Look at an OpenAI batch now, instead of waiting for the next scheduled check. */
const poll_openai_batch_route = protectedAdminProcedure
  .input(z.object({ local_batch_id: z.string().min(1).max(64) }))
  .mutation(({ input }) =>
    runTrpcEffect(pollOpenAiBatch(input.local_batch_id, 0, { scheduled: false }))
  );

/** Save a finished picture to its word. */
const approve_image_job_route = protectedAdminProcedure
  .input(z.object({ job_id: image_job_id_schema }))
  .mutation(({ input, ctx }) =>
    runTrpcEffect(approveImageJob({ jobId: input.job_id, userId: ctx.user.id }))
  );

const reject_image_job_route = protectedAdminProcedure
  .input(
    z.object({
      job_id: image_job_id_schema,
      /** Take an applied picture back: the word gets the one it had before */
      revert_if_applied: z.boolean().optional()
    })
  )
  .mutation(({ input, ctx }) =>
    runTrpcEffect(
      rejectImageJob({
        jobId: input.job_id,
        userId: ctx.user.id,
        revertIfApplied: input.revert_if_applied
      })
    )
  );

const regenerate_image_job_route = protectedAdminProcedure
  .input(
    z.object({
      job_id: image_job_id_schema,
      /** Left out: the prompt it had */
      prompt: image_prompt_schema.optional(),
      transport: image_transport_schema.optional()
    })
  )
  .mutation(({ input }) =>
    runTrpcEffect(
      regenerateImageJob({
        jobId: input.job_id,
        prompt: input.prompt,
        transport: input.transport
      })
    )
  );

/** Queue a picture for one saved word, outside any batch. */
const queue_single_word_image_route = protectedAdminProcedure
  .input(
    z.object({
      word_id: z.int().positive(),
      prompt: image_prompt_schema.optional(),
      transport: image_transport_schema.optional(),
      /** Save it to the word without a review (default) */
      auto_apply: z.boolean().optional()
    })
  )
  .mutation(({ input }) =>
    runTrpcEffect(
      queueSingleWordImage({
        wordId: input.word_id,
        prompt: input.prompt,
        transport: input.transport,
        autoApply: input.auto_apply
      })
    )
  );

/** Pictures being made for a lesson's words, waiting for review, or done in the last week. */
const word_image_jobs_for_lesson_route = protectedAdminProcedure
  .input(z.object({ lesson_id: lesson_id_schema }))
  .query(({ input }) => runTrpcEffect(listLessonImageJobs(input.lesson_id)));

/** Queue a picture for one word of a word batch proposal under review. */
const enqueue_coupled_word_image_route = protectedAdminProcedure
  .input(
    z.object({
      item_id: word_item_id_schema,
      word: z.string().trim().min(1).max(100),
      text_en: z.string().trim().min(1).max(LESSON_WORD_MEANING_MAX_LENGTH),
      prompt: image_prompt_schema.optional(),
      /** Left out: as the batch was set up */
      transport: image_transport_schema.optional()
    })
  )
  .mutation(({ input }) =>
    runTrpcEffect(
      enqueueCoupledWordImage({
        itemId: input.item_id,
        word: input.word,
        textEn: input.text_en,
        prompt: input.prompt,
        transport: input.transport
      })
    )
  );

/** Pictures not sent to OpenAI yet, and the OpenAI batches still going. */
const staged_image_queue_summary_route = protectedAdminProcedure.query(() =>
  runTrpcEffect(getStagedImageQueue())
);

export const agents_router = t.router({
  image_batch_picker_words: image_batch_picker_words_route,
  create_image_batch: create_image_batch_route,
  list_image_batches: list_image_batches_route,
  get_image_batch: get_image_batch_route,
  rename_image_batch: rename_image_batch_route,
  cancel_image_batch: cancel_image_batch_route,
  delete_image_batch: delete_image_batch_route,
  retry_image_batch_jobs: retry_image_batch_jobs_route,
  flush_staged_image_jobs: flush_staged_image_jobs_route,
  poll_openai_batch: poll_openai_batch_route,
  approve_image_job: approve_image_job_route,
  reject_image_job: reject_image_job_route,
  regenerate_image_job: regenerate_image_job_route,
  queue_single_word_image: queue_single_word_image_route,
  word_image_jobs_for_lesson: word_image_jobs_for_lesson_route,
  enqueue_coupled_word_image: enqueue_coupled_word_image_route,
  staged_image_queue_summary: staged_image_queue_summary_route,
  word_batch_picker_lessons: word_batch_picker_lessons_route,
  create_word_batch: create_word_batch_route,
  list_word_batches: list_word_batches_route,
  get_word_batch: get_word_batch_route,
  word_batch_proposals: word_batch_proposals_route,
  accept_word_batch_item: accept_word_batch_item_route,
  bulk_accept_word_batch_items: bulk_accept_word_batch_items_route,
  reject_word_batch_item: reject_word_batch_item_route,
  restore_word_batch_item: restore_word_batch_item_route,
  rerun_word_batch_items: rerun_word_batch_items_route,
  cancel_word_batch: cancel_word_batch_route,
  delete_word_batch: delete_word_batch_route,
  rename_word_batch: rename_word_batch_route,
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
  get_lesson: get_lesson_route,
  list_lessons_for_picker: list_lessons_for_picker_route,
  list_lesson_chats: list_lesson_chats_route,
  apply_lesson_words: apply_lesson_words_route,
  gesture_review: gesture_review_route,
  review_draft: review_draft_route,
  list_revisions: list_revisions_route,
  revert_revision: revert_revision_route,
  set_agent_notes: set_agent_notes_route,
  add_agent_note: add_agent_note_route
});
