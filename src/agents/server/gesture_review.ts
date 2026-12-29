import { Effect } from 'effect';
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import {
  agent_batch_items,
  agent_batches,
  agent_chats,
  agent_messages,
  gesture_text_key_lesson_category_join,
  lesson_categories,
  text_gesture_revisions,
  text_gesture_variants,
  text_gestures,
  text_lessons
} from '~/db/schema';
import { dbRun, dbTransaction } from '~/effect/database';
import { BadRequestError, ConflictError, NotFoundError } from '~/effect/errors';
import { saveGestureVariant } from '~/api/routers/text_gestures';
import { resolveAuthUserNames } from '~/lib/auth_users.server';
import { MAX_AGENT_NOTES_LENGTH, withNote } from '~/agents/gesture_review';
import { AGENT_KIND_META } from '~/agents/agent_kinds';
import { focusTitle } from '~/agents/focus';
import { agent_model_id_schema, coerceAgentModelId, type AgentModelId } from '~/agents/models';
import {
  ACTIVE_ITEM_STATUSES,
  isSignTransferToolCallId,
  normalizeBatchReuseConfig,
  SIGN_TRANSFER_TOOL_CALL_PREFIX
} from '~/agents/batch';
import {
  proposed_gesture_schema,
  type DraftEditData,
  type ProposedGesture
} from '~/agents/gesture_creator/schemas';
import {
  draftFromEdit,
  draftFromTrace,
  parseStrokesBaseId,
  type DraftSource
} from '~/agents/gesture_creator/draft_source';
import type { AgentUIMessage } from '~/agents/ui_message';
import type { FontFamily } from '~/state/font_families';
import { fontLabel } from '~/state/font_scripts';
import { DEFAULT_GESTURE_CATEGORY_LANG_ID } from '~/state/lang_list';
import { getGestureForAgent } from './gestures';
import {
  createAgentChat,
  findAgentChat,
  isChatStreaming,
  listChatsForGesture,
  loadAgentMessages
} from './chat_store';
import { glyphInFont, loadVariantSummaries, summarizeVariants } from './gesture_variants';
import {
  applyStrokeOrder,
  drawnStrokes,
  isIdentityOrder,
  type StrokeOrderEntry
} from '~/tools/stroke_data/stroke_order';

/** Display names for admin ids; history still shows (without names) if the lookup fails. */
const userNames = (ids: (string | null)[]) =>
  resolveAuthUserNames(ids.filter((id): id is string => !!id)).pipe(
    Effect.orElseSucceed(() => new Map<string, string>())
  );

/**
 * Latest successful `propose_gesture` for `gestureId` in a list of messages; with a font, the
 * latest one drawn in it (a free chat can propose the same gesture in several).
 */
export function extractLatestProposal(
  messages: readonly Pick<AgentUIMessage, 'parts'>[],
  gestureId: number,
  fontFamily?: FontFamily
): { proposal: ProposedGesture; toolCallId: string } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const parts = messages[i]!.parts;
    for (let j = parts.length - 1; j >= 0; j--) {
      const part = parts[j]!;
      if (part.type !== 'tool-propose_gesture' || part.state !== 'output-available') continue;
      if (!part.output.ok) continue;
      const parsed = proposed_gesture_schema.safeParse(part.output.proposal);
      if (!parsed.success || parsed.data.gesture_id !== gestureId) continue;
      if (fontFamily && parsed.data.font_family !== fontFamily) continue;
      return { proposal: parsed.data, toolCallId: part.toolCallId };
    }
  }
  return null;
}

/**
 * Lightweight lookup for the newest proposal in a chat: reads only the newest assistant message
 * containing `tool-propose_gesture` instead of loading every message and image in the chat.
 */
const loadLatestChatProposal = Effect.fn('gesture_review.latest_chat_proposal')(function* (
  chatId: string,
  gestureId: number,
  fontFamily: FontFamily
) {
  const rows = yield* dbRun('gesture_review.latest_chat_proposal', (client) =>
    client
      .select({ parts: agent_messages.parts })
      .from(agent_messages)
      .where(
        and(
          eq(agent_messages.chat_id, chatId),
          eq(agent_messages.role, 'assistant'),
          sql`${agent_messages.parts}::text like '%tool-propose_gesture%'`
        )
      )
      .orderBy(desc(agent_messages.position), desc(agent_messages.created_at))
      .limit(3)
  );
  // Rows are newest-first; reverse so extractLatestProposal scans newest first.
  return extractLatestProposal([...rows].reverse(), gestureId, fontFamily);
});

/**
 * A gesture's saved versions, newest first, with who saved each: of its variant in `fontFamily`,
 * or without one of every variant (each counts its own `revision_no`).
 */
export const listGestureRevisions = Effect.fn('gesture_review.list_revisions')(function* (
  gestureId: number,
  fontFamily?: FontFamily
) {
  const rows = yield* dbRun('gesture_review.list_revisions', (client) =>
    client
      .select({
        id: text_gesture_revisions.id,
        text_gesture_variant_id: text_gesture_revisions.text_gesture_variant_id,
        /** The variant's font; `font_family` is the one this version was drawn in */
        variant_font_family: text_gesture_variants.font_family,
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
      .innerJoin(
        text_gesture_variants,
        eq(text_gesture_variants.id, text_gesture_revisions.text_gesture_variant_id)
      )
      .leftJoin(agent_chats, eq(agent_chats.id, text_gesture_revisions.chat_id))
      .where(
        and(
          eq(text_gesture_revisions.text_gesture_id, gestureId),
          fontFamily ? eq(text_gesture_variants.font_family, fontFamily) : undefined
        )
      )
      .orderBy(
        ...(fontFamily ? [] : [desc(text_gesture_revisions.created_at)]),
        desc(text_gesture_revisions.revision_no)
      )
      .limit(100)
  );
  const names = yield* userNames(rows.map((row) => row.user_id));
  return rows.map((row) => ({
    ...row,
    user_name: row.user_id ? (names.get(row.user_id) ?? null) : null
  }));
});

/**
 * Save an older version again to its variant, as a new revision (history is never rewritten). The
 * variant keeps its font: a version from before variants existed may have been drawn in another
 * one, and then gets the glyph of the variant's font that its strokes were drawn over.
 */
export const revertGestureRevision = Effect.fn('gesture_review.revert')(function* (input: {
  gestureId: number;
  revisionId: number;
  expectedRevision: number;
  userId: string;
}) {
  const [found] = yield* dbRun('gesture_review.find_revision', (client) =>
    client
      .select({
        revision: text_gesture_revisions,
        gesture: { id: text_gestures.id, uuid: text_gestures.uuid, text: text_gestures.text },
        variant: {
          font_family: text_gesture_variants.font_family,
          font_size: text_gesture_variants.font_size,
          text_center_offset: text_gesture_variants.text_center_offset,
          revision: text_gesture_variants.revision
        }
      })
      .from(text_gesture_revisions)
      .innerJoin(text_gestures, eq(text_gestures.id, text_gesture_revisions.text_gesture_id))
      .innerJoin(
        text_gesture_variants,
        eq(text_gesture_variants.id, text_gesture_revisions.text_gesture_variant_id)
      )
      .where(
        and(
          eq(text_gesture_revisions.id, input.revisionId),
          eq(text_gesture_revisions.text_gesture_id, input.gestureId)
        )
      )
      .limit(1)
  );
  if (!found) {
    return yield* Effect.fail(
      NotFoundError.make({ resource: 'text_gesture_revision', message: 'Version not found' })
    );
  }
  const { revision, gesture, variant } = found;
  if (revision.revision_no === variant.revision) {
    return yield* Effect.fail(
      BadRequestError.make({ message: 'This is already the saved version' })
    );
  }
  const glyph =
    revision.font_family === variant.font_family
      ? revision
      : ((yield* glyphInFont({ ...revision, text: gesture.text }, variant.font_family)) ?? variant);
  return yield* saveGestureVariant({
    id: gesture.id,
    uuid: gesture.uuid,
    gestures: revision.gestures,
    fontFamily: variant.font_family,
    fontSize: glyph.font_size,
    textCenterOffset: glyph.text_center_offset,
    expectedRevision: input.expectedRevision,
    provenance: { source: 'revert', userId: input.userId, revertedFrom: revision.id }
  });
});

/**
 * The saved strokes in another order, some reversed, split, joined or left out (the review
 * dialog's Fix tab, no agent): saved as a new version, as a manual save.
 */
export const reorderSavedStrokes = Effect.fn('gesture_review.reorder_saved')(function* (input: {
  gestureId: number;
  /** The font whose strokes to change; the one the gesture is shown in when left out */
  fontFamily?: FontFamily;
  order: readonly StrokeOrderEntry[];
  expectedRevision: number;
  userId: string;
}) {
  const current = yield* getGestureForAgent(input.gestureId, input.fontFamily);
  if (!current.variant_exists) {
    return yield* Effect.fail(
      BadRequestError.make({
        message: `${current.text} has no saved strokes in ${fontLabel(current.font_family)}`
      })
    );
  }
  const gestures = applyStrokeOrder(current.gestures, input.order);
  if (!gestures) {
    return yield* Effect.fail(
      BadRequestError.make({ message: 'That order does not match the saved strokes. Reload.' })
    );
  }
  if (isIdentityOrder(drawnStrokes(current.gestures), input.order)) {
    return yield* Effect.fail(BadRequestError.make({ message: 'The order is unchanged' }));
  }
  return yield* saveGestureVariant({
    id: current.id,
    uuid: current.uuid,
    gestures,
    fontFamily: current.font_family,
    fontSize: current.font_size,
    textCenterOffset: current.text_center_offset,
    expectedRevision: input.expectedRevision,
    provenance: { source: 'manual', userId: input.userId }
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

/** The same akṣara in the other scripts (shared `text_key`), with the strokes learners see. */
export const listSiblingGestures = Effect.fn('gesture_review.siblings')(function* (gesture: {
  id: number;
  text_key: string;
}) {
  const siblings = yield* dbRun('gesture_review.siblings', (client) =>
    client
      .select({
        id: text_gestures.id,
        text: text_gestures.text,
        script_id: text_gestures.script_id
      })
      .from(text_gestures)
      .where(
        and(eq(text_gestures.text_key, gesture.text_key), sql`${text_gestures.id} <> ${gesture.id}`)
      )
      .orderBy(text_gestures.script_id)
  );
  const variants = yield* loadVariantSummaries(siblings.map((sibling) => sibling.id));
  return siblings.map((sibling) => ({
    ...sibling,
    strokes: summarizeVariants(variants.get(sibling.id) ?? [], sibling.script_id).strokes
  }));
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
      /** Set when this chat is a steered follow-up for a pending batch item. */
      batch_id: number | null;
      batch_title: string | null;
      batch_item_id: number | null;
    };

export type PendingBatchCandidate = {
  id: number;
  batch_id: number;
  batch_title: string;
  chat_id: string | null;
  tool_call_id: string | null;
  proposal: ProposedGesture;
  based_on_revision: number | null;
  cost: number;
  finished_at: Date | null;
  created_at: Date;
};

export type ChatProposalCandidate = {
  id: string;
  title: string;
  focused: boolean;
  last_proposal_at: Date | null;
  applied_at: Date | null;
};

type PendingChatInput = {
  chats: readonly ChatProposalCandidate[];
  lastSavedAt: Date | null;
  batchItem: PendingBatchCandidate | null;
};

/**
 * The chats with an unapplied proposal that supersedes `lastSavedAt` (and, when a pending batch
 * item exists, supersedes the batch item itself — e.g. steering a zero-LLM transfer item whose
 * `chat_id` is null), in the given order.
 */
export function pendingChatCandidates(input: PendingChatInput): ChatProposalCandidate[] {
  const savedMs = input.lastSavedAt?.getTime() ?? Number.NEGATIVE_INFINITY;
  const batchMs = input.batchItem
    ? (input.batchItem.finished_at ?? input.batchItem.created_at).getTime()
    : Number.NEGATIVE_INFINITY;

  return input.chats.filter((chat) => {
    if (!chat.last_proposal_at) return false;
    const propMs = chat.last_proposal_at.getTime();
    if (chat.applied_at && propMs <= chat.applied_at.getTime()) return false;
    if (propMs <= savedMs) return false;
    // Only let a focused chat supersede a pending batch item if it is the run's own chat
    // or a newer steered focused chat created after the batch item finished.
    return (
      !input.batchItem || chat.id === input.batchItem.chat_id || (chat.focused && propMs > batchMs)
    );
  });
}

/** The first of `pendingChatCandidates`. */
export const pickPendingChatCandidate = (input: PendingChatInput): ChatProposalCandidate | null =>
  pendingChatCandidates(input)[0] ?? null;

/**
 * Pure proposal resolver for `getGestureReviewData`: decides between a pending batch item's own
 * proposal and a newer chat proposal (including steered transfer items with `chat_id: null`).
 */
export function resolveLatestReviewProposal(input: {
  batchItem: PendingBatchCandidate | null;
  chatCandidate: ChatProposalCandidate | null;
  chatProposal: { proposal: ProposedGesture; toolCallId: string } | null;
}): LatestReviewProposal | null {
  const { batchItem, chatCandidate, chatProposal } = input;
  if (batchItem) {
    if (
      chatCandidate &&
      chatProposal &&
      (chatCandidate.id !== batchItem.chat_id || chatProposal.toolCallId !== batchItem.tool_call_id)
    ) {
      return {
        kind: 'chat',
        chat_id: chatCandidate.id,
        chat_title: chatCandidate.title,
        tool_call_id: chatProposal.toolCallId,
        proposal: chatProposal.proposal,
        batch_id: batchItem.batch_id,
        batch_title: batchItem.batch_title,
        batch_item_id: batchItem.id
      };
    }
    return {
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
  if (chatCandidate && chatProposal) {
    return {
      kind: 'chat',
      chat_id: chatCandidate.id,
      chat_title: chatCandidate.title,
      tool_call_id: chatProposal.toolCallId,
      proposal: chatProposal.proposal,
      batch_id: null,
      batch_title: null,
      batch_item_id: null
    };
  }
  return null;
}

/** The font a batch ran this gesture in. */
const batchItemFont = Effect.fn('gesture_review.batch_item_font')(function* (input: {
  gestureId: number;
  batchId: number;
}) {
  const [item] = yield* dbRun('gesture_review.batch_item_font', (client) =>
    client
      .select({ font_family: agent_batch_items.font_family })
      .from(agent_batch_items)
      .where(
        and(
          eq(agent_batch_items.batch_id, input.batchId),
          eq(agent_batch_items.text_gesture_id, input.gestureId)
        )
      )
      .limit(1)
  );
  return item?.font_family ?? null;
});

/** Chats whose stored proposals are read to find one in the dialog's font (they can be large). */
const MAX_CHATS_READ = 4;

/**
 * The first of these chats that proposed the gesture in this font and has not already been applied.
 * A chat's proposal times are kept per gesture, so a free chat proposing another font later must
 * not resurface an already-applied proposal in this font.
 */
const findChatProposal = Effect.fn('gesture_review.find_chat_proposal')(function* (
  candidates: readonly ChatProposalCandidate[],
  gestureId: number,
  fontFamily: FontFamily
) {
  for (const chat of candidates.slice(0, MAX_CHATS_READ)) {
    const proposal = yield* loadLatestChatProposal(chat.id, gestureId, fontFamily);
    if (!proposal) continue;
    const [applied] = yield* dbRun('gesture_review.proposal_already_applied', (client) =>
      client
        .select({ id: text_gesture_revisions.id })
        .from(text_gesture_revisions)
        .where(
          and(
            eq(text_gesture_revisions.text_gesture_id, gestureId),
            eq(text_gesture_revisions.chat_id, chat.id),
            eq(text_gesture_revisions.tool_call_id, proposal.toolCallId)
          )
        )
        .limit(1)
    );
    if (applied) continue;
    return { chat, proposal };
  }
  return null;
});

/**
 * Everything the Run-First Review Dialog (and editor agent panel) shows for one gesture in one
 * font: saved strokes, the latest actionable proposal (pending batch item or newer chat proposal),
 * sibling scripts, and chats. The font is `fontFamily`, else the one `batchId` ran it in, else the
 * one the gesture is shown in; `gesture.font_family` tells which.
 */
export const getGestureReviewData = Effect.fn('gesture_review.dialog')(function* (input: {
  gestureId: number;
  batchId?: number;
  fontFamily?: FontFamily;
}) {
  const { gestureId, batchId } = input;
  const askedFont =
    input.fontFamily ??
    (batchId === undefined ? null : yield* batchItemFont({ gestureId, batchId }));
  const gesture = yield* getGestureForAgent(gestureId, askedFont);
  const fontFamily = gesture.font_family;
  const ofGesture = and(
    eq(agent_batch_items.text_gesture_id, gestureId),
    eq(agent_batch_items.font_family, fontFamily)
  );
  const inBatch = batchId === undefined ? undefined : eq(agent_batch_items.batch_id, batchId);
  const [siblings, chats, pendingBatchRows, latestRevRows, activeBatchRows, newestItemRows] =
    yield* Effect.all(
      [
        listSiblingGestures(gesture),
        listChatsForGesture(gestureId, fontFamily),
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
              cost: agent_batch_items.cost,
              finished_at: agent_batch_items.finished_at,
              created_at: agent_batch_items.created_at
            })
            .from(agent_batch_items)
            .innerJoin(agent_batches, eq(agent_batches.id, agent_batch_items.batch_id))
            .where(and(ofGesture, eq(agent_batch_items.status, 'proposed'), inBatch))
            .orderBy(desc(agent_batch_items.id))
            .limit(1)
        ),
        dbRun('gesture_review.last_saved_at', (client) =>
          client
            .select({
              last_saved_at: sql<Date | null>`max(${text_gesture_revisions.created_at})`
            })
            .from(text_gesture_revisions)
            .innerJoin(
              text_gesture_variants,
              eq(text_gesture_variants.id, text_gesture_revisions.text_gesture_variant_id)
            )
            .where(
              and(
                eq(text_gesture_revisions.text_gesture_id, gestureId),
                eq(text_gesture_variants.font_family, fontFamily)
              )
            )
        ),
        dbRun('gesture_review.active_batch_run', (client) =>
          client
            .select({ id: agent_batch_items.id })
            .from(agent_batch_items)
            .where(and(ofGesture, inArray(agent_batch_items.status, [...ACTIVE_ITEM_STATUSES])))
            .limit(1)
        ),
        // the newest run of this font (in the batch reviewed): a rejected one can come back
        dbRun('gesture_review.newest_batch_item', (client) =>
          client
            .select({
              id: agent_batch_items.id,
              status: agent_batch_items.status,
              has_proposal: sql<boolean>`${agent_batch_items.proposal} is not null`.mapWith(
                Boolean
              ),
              is_transfer:
                sql<boolean>`${agent_batch_items.tool_call_id} like ${`${SIGN_TRANSFER_TOOL_CALL_PREFIX}%`}`.mapWith(
                  Boolean
                )
            })
            .from(agent_batch_items)
            .where(and(ofGesture, inBatch))
            .orderBy(desc(agent_batch_items.id))
            .limit(1)
        )
      ],
      { concurrency: 'unbounded' }
    );

  const names = yield* userNames(chats.map((chat) => chat.user_id));
  const namedChats = chats.map((chat) => ({ ...chat, user_name: names.get(chat.user_id) ?? null }));

  const rawBatchItem = pendingBatchRows[0];
  const batchItem: PendingBatchCandidate | null =
    rawBatchItem && rawBatchItem.proposal
      ? { ...rawBatchItem, proposal: rawBatchItem.proposal }
      : null;

  const rawLastSaved = latestRevRows[0]?.last_saved_at ?? null;
  const lastSavedAt = rawLastSaved ? new Date(rawLastSaved) : null;

  const fromChat = yield* findChatProposal(
    pendingChatCandidates({ chats: namedChats, lastSavedAt, batchItem }),
    gestureId,
    fontFamily
  );
  const latest_proposal = resolveLatestReviewProposal({
    batchItem,
    chatCandidate: fromChat?.chat ?? null,
    chatProposal: fromChat?.proposal ?? null
  });

  const newestItem = newestItemRows[0];
  const restorable_item =
    !latest_proposal &&
    newestItem?.has_proposal &&
    (newestItem.status === 'rejected' || newestItem.status === 'superseded')
      ? { item_id: newestItem.id, status: newestItem.status, is_transfer: newestItem.is_transfer }
      : null;

  return {
    gesture,
    siblings,
    chats: namedChats,
    latest_proposal,
    /** A rejected or superseded proposal that can go back to review (when none is pending) */
    restorable_item,
    has_active_batch_run: activeBatchRows.length > 0
  };
});

/**
 * The draft a proposal was made from — the agent's trace, or the admin's edit it proposed — for
 * the review dialog's Fix tab. Null when the chat holds no such draft.
 */
export function findProposalDraft(
  messages: readonly AgentUIMessage[],
  proposeCallId: string
): DraftSource | null {
  let traceId: string | null = null;
  for (const message of messages) {
    for (const part of message.parts) {
      if (
        part.type === 'tool-propose_gesture' &&
        part.toolCallId === proposeCallId &&
        part.state === 'output-available'
      ) {
        traceId = part.input.trace_id;
      }
    }
  }
  if (!traceId) return null;
  for (const message of messages) {
    for (const part of message.parts) {
      if (
        part.type === 'tool-trace_strokes' &&
        part.toolCallId === traceId &&
        part.state === 'output-available'
      ) {
        return draftFromTrace(part.toolCallId, part.input, part.output);
      }
      if (part.type === 'data-draft_edit' && part.data.edit_id === traceId && part.data.trace) {
        return draftFromEdit(part.data);
      }
    }
  }
  return null;
}

/** The draft behind a chat's proposal (see `findProposalDraft`), loaded on demand. */
export const getProposalDraft = Effect.fn('gesture_review.proposal_draft')(function* (input: {
  chatId: string;
  toolCallId: string;
}) {
  const messages = yield* loadAgentMessages(input.chatId);
  return findProposalDraft(messages, input.toolCallId);
});

/** Batch items whose run ended with a proposal (what a steered chat can follow on). */
const SETTLED_WITH_PROPOSAL = ['proposed', 'applied', 'rejected', 'superseded'] as const;

/** The steering message: the draft edit first (as the chat sends it), then the note. */
function steerParts(draftEdit: DraftEditData | undefined, text: string): AgentUIMessage['parts'] {
  const parts: AgentUIMessage['parts'] = [];
  if (draftEdit) parts.push({ type: 'data-draft_edit', data: draftEdit });
  if (text) parts.push({ type: 'text', text });
  return parts;
}

/** Reviewed items: steering one again from its batch brings it back to that batch's board. */
const REVIEWED_STATUSES = ['applied', 'rejected', 'superseded'] as const;

/**
 * The batch item a steering chat's next proposal should land on, so it comes back to the batch
 * board for review (see `followNewChatProposal`): a zero-LLM transfer (it has no chat), or —
 * when steered from that batch — an item already reviewed whose own chat is not this one (the
 * admin is working on an approved gesture again, in a newer chat).
 */
const linkChatlessBatchItem = Effect.fn('gesture_review.steer_link_item')(function* (input: {
  gestureId: number;
  /** The chat's font: items of the gesture's other fonts are not its to follow */
  fontFamily: FontFamily;
  chatId: string;
  batchId?: number;
}) {
  const relinkable = or(
    isNull(agent_batch_items.chat_id),
    input.batchId !== undefined
      ? and(
          inArray(agent_batch_items.status, [...REVIEWED_STATUSES]),
          sql`${agent_batch_items.chat_id} is distinct from ${input.chatId}`
        )
      : undefined
  );
  const [item] = yield* dbRun('gesture_review.steer_chatless_item', (client) =>
    client
      .select({ id: agent_batch_items.id })
      .from(agent_batch_items)
      .where(
        and(
          eq(agent_batch_items.text_gesture_id, input.gestureId),
          eq(agent_batch_items.font_family, input.fontFamily),
          inArray(agent_batch_items.status, [...SETTLED_WITH_PROPOSAL]),
          relinkable,
          input.batchId !== undefined ? eq(agent_batch_items.batch_id, input.batchId) : undefined
        )
      )
      .orderBy(desc(agent_batch_items.id))
      .limit(1)
  );
  if (!item) return;
  yield* dbRun('gesture_review.steer_link_item', (client) =>
    client
      .update(agent_batch_items)
      .set({ chat_id: input.chatId })
      .where(and(eq(agent_batch_items.id, item.id), relinkable))
  );
});

/**
 * A draft edit of a trace must be sent to the chat holding that trace; an edit of saved or
 * transferred strokes starts from no trace, so any focused chat (or a new one) takes it.
 */
function draftEditOutOfChat(
  draftEdit: DraftEditData | undefined,
  targetChatId: string | null,
  requestedChatId: string | null | undefined
) {
  if (!draftEdit || parseStrokesBaseId(draftEdit.base_id) !== null) return false;
  return !targetChatId || targetChatId !== requestedChatId;
}

/** The chat to steer, when it still exists and is focused on this gesture. */
const findSteerChat = Effect.fn('gesture_review.steer_chat')(function* (
  chatId: string | null | undefined,
  gestureId: number
) {
  if (!chatId) return null;
  const chat = yield* findAgentChat(chatId).pipe(Effect.orElseSucceed(() => null));
  return chat?.agent_kind === 'gesture_creator' && chat.focus_gesture_id === gestureId
    ? chat
    : null;
});

/**
 * Validate and prepare a focused chat for steering a gesture in one font from the Review Dialog:
 * a note, an edit of the proposal's draft (reorder, reverse, rings with notes), or both. Goes on in
 * `chatId` when that chat works in the same font, else starts a new one.
 * Refuses to interrupt a live streaming reply or an active (queued/running) batch item.
 */
export const prepareSteerGestureRun = Effect.fn('gesture_review.prepare_steer')(function* (input: {
  gestureId: number;
  /** Left out: the batch's font, else the chat's, else the one the gesture is shown in */
  fontFamily?: FontFamily;
  chatId?: string | null;
  text: string;
  /** An edit of the draft behind the proposal; it must be in `chatId` */
  draftEdit?: DraftEditData;
  /** The batch the dialog reviews: a chat-less (zero-LLM) item of it follows the new chat */
  batchId?: number;
  model?: AgentModelId;
  userId: string;
}) {
  const text = input.text.trim();
  if (!text && !input.draftEdit) {
    return yield* Effect.fail(BadRequestError.make({ message: 'Nothing to send' }));
  }
  if (input.draftEdit && input.draftEdit.gesture_id !== input.gestureId) {
    return yield* Effect.fail(
      BadRequestError.make({ message: 'That draft belongs to another gesture' })
    );
  }
  const steered = yield* findSteerChat(input.chatId, input.gestureId);
  const batchFont =
    input.batchId === undefined
      ? null
      : yield* batchItemFont({ gestureId: input.gestureId, batchId: input.batchId });
  const gesture = yield* getGestureForAgent(
    input.gestureId,
    input.fontFamily ?? batchFont ?? steered?.focus_font_family
  );
  const targetFont = gesture.font_family;

  const activeBatch = yield* dbRun('gesture_review.steer_active_batch', (client) =>
    client
      .select({ id: agent_batch_items.id })
      .from(agent_batch_items)
      .where(
        and(
          eq(agent_batch_items.text_gesture_id, input.gestureId),
          eq(agent_batch_items.font_family, targetFont),
          inArray(agent_batch_items.status, [...ACTIVE_ITEM_STATUSES])
        )
      )
      .limit(1)
  );
  if (activeBatch.length > 0) {
    return yield* Effect.fail(
      ConflictError.make({
        message:
          'A batch run for this gesture and font is already queued or running. Wait for it to finish.'
      })
    );
  }

  let targetChatId: string | null = null;
  let targetModel: AgentModelId = input.model ?? AGENT_KIND_META.gesture_creator.defaultModel;

  if (steered && steered.focus_font_family === targetFont) {
    if (isChatStreaming(steered)) {
      return yield* Effect.fail(
        ConflictError.make({
          message: 'This chat is already replying. Wait for it to finish or stop it in the chat.'
        })
      );
    }
    targetChatId = steered.id;
    const parsedModel = agent_model_id_schema.safeParse(steered.model);
    targetModel =
      input.model ??
      (parsedModel.success
        ? parsedModel.data
        : coerceAgentModelId(steered.model, AGENT_KIND_META.gesture_creator.defaultModel));
  }

  if (draftEditOutOfChat(input.draftEdit, targetChatId, input.chatId)) {
    return yield* Effect.fail(
      BadRequestError.make({
        message: 'The draft you edited is no longer in its chat. Steer with a note instead.'
      })
    );
  }

  if (!targetChatId) {
    const created = yield* createAgentChat({
      id: crypto.randomUUID(),
      model: targetModel,
      agent_kind: 'gesture_creator',
      user_id: input.userId,
      focus_gesture_id: gesture.id,
      focus_font_family: targetFont,
      title: focusTitle(gesture)
    });
    targetChatId = created.id;
  }

  yield* linkChatlessBatchItem({
    gestureId: input.gestureId,
    fontFamily: targetFont,
    chatId: targetChatId,
    batchId: input.batchId
  });

  const reuseBase =
    input.batchId === undefined
      ? true
      : yield* dbRun('gesture_review.steer_batch_reuse', (client) =>
          client
            .select({ reuse_config: agent_batches.reuse_config })
            .from(agent_batches)
            .where(eq(agent_batches.id, input.batchId!))
            .limit(1)
        ).pipe(
          Effect.map((rows) => normalizeBatchReuseConfig(rows[0]?.reuse_config).reuse_base),
          Effect.orElseSucceed(() => true)
        );

  return {
    chatId: targetChatId,
    model: targetModel,
    reuseBase,
    message: {
      id: crypto.randomUUID(),
      role: 'user' as const,
      parts: steerParts(input.draftEdit, text)
    }
  };
});

/**
 * Every gesture with its script, category, lesson order, and what each of its fonts has (saved
 * strokes, a proposal to review), for the New Batch picker.
 */
export const listBatchPickerGestures = Effect.fn('gesture_review.batch_picker')(function* () {
  const [gestures, categories, variants, pending] = yield* Effect.all(
    [
      dbRun('gesture_review.picker_gestures', (client) => {
        // Correlated min() avoids duplicate rows when two lessons share a text_key.
        const lessonOrder = sql<number | null>`(
          select min(${text_lessons.order}) from ${text_lessons}
          where ${text_lessons.text_key} = ${text_gestures.text_key}
            and ${text_lessons.lang_id} = ${DEFAULT_GESTURE_CATEGORY_LANG_ID}
            and ${text_lessons.category_id} = ${gesture_text_key_lesson_category_join.lesson_category_id}
        )`.mapWith((v) => (v === null ? null : Number(v)));
        return client
          .select({
            id: text_gestures.id,
            text: text_gestures.text,
            text_key: text_gestures.text_key,
            script_id: text_gestures.script_id,
            category_id: gesture_text_key_lesson_category_join.lesson_category_id,
            category_order: lesson_categories.order,
            lesson_order: lessonOrder
          })
          .from(text_gestures)
          .leftJoin(
            gesture_text_key_lesson_category_join,
            and(
              eq(gesture_text_key_lesson_category_join.gesture_text_key, text_gestures.text_key),
              eq(gesture_text_key_lesson_category_join.lang_id, DEFAULT_GESTURE_CATEGORY_LANG_ID)
            )
          )
          .leftJoin(
            lesson_categories,
            eq(lesson_categories.id, gesture_text_key_lesson_category_join.lesson_category_id)
          )
          .orderBy(
            asc(text_gestures.script_id),
            sql`${lesson_categories.order} ASC NULLS LAST`,
            sql`${lessonOrder} ASC NULLS LAST`,
            asc(text_gestures.id)
          );
      }),
      dbRun('gesture_review.picker_categories', (client) =>
        client
          .select({
            id: lesson_categories.id,
            name: lesson_categories.name,
            order: lesson_categories.order
          })
          .from(lesson_categories)
          .where(eq(lesson_categories.lang_id, DEFAULT_GESTURE_CATEGORY_LANG_ID))
          .orderBy(asc(lesson_categories.order))
      ),
      loadVariantSummaries(),
      dbRun('gesture_review.picker_pending', (client) =>
        client
          .selectDistinct({
            gesture_id: agent_batch_items.text_gesture_id,
            font_family: agent_batch_items.font_family
          })
          .from(agent_batch_items)
          .where(eq(agent_batch_items.status, 'proposed'))
          .orderBy(asc(agent_batch_items.text_gesture_id), asc(agent_batch_items.font_family))
      )
    ],
    { concurrency: 'unbounded' }
  );

  const pendingFonts = new Map<number, FontFamily[]>();
  for (const { gesture_id, font_family } of pending) {
    pendingFonts.set(gesture_id, [...(pendingFonts.get(gesture_id) ?? []), font_family]);
  }
  return {
    categories,
    gestures: gestures.map((g) => {
      const { strokes, current_font, is_draft, strokes_by_font } = summarizeVariants(
        variants.get(g.id) ?? [],
        g.script_id
      );
      const pending_proposal_fonts = pendingFonts.get(g.id) ?? [];
      return {
        ...g,
        /** Its place among its category's lessons (`lesson_order`) */
        order: g.lesson_order,
        /** Saved strokes of the font it is shown in, and of every font it has */
        strokes,
        strokes_by_font,
        current_font,
        is_draft,
        /** Fonts with a batch proposal waiting for review */
        pending_proposal_fonts,
        has_pending_proposal: pending_proposal_fonts.length > 0
      };
    })
  };
});
