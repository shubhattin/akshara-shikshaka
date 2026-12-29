import { Effect } from 'effect';
import { and, asc, desc, eq, inArray, lt, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import {
  agent_batch_items,
  agent_batches,
  agent_chats,
  agent_messages,
  gesture_text_key_lesson_category_join,
  lesson_categories,
  text_gesture_variants,
  text_gestures,
  text_lessons
} from '~/db/schema';
import { dbRun } from '~/effect/database';
import {
  AiProviderError,
  BadRequestError,
  ConflictError,
  NotFoundError,
  QueueError,
  type KnownError
} from '~/effect/errors';
import { enqueueBackground } from '~/effect/background';
import { reportSwallowedEffect } from '~/effect/posthog_error';
import { QStashPublisher } from '~/effect/qstash';
import { resolveAuthUserNames } from '~/lib/auth_users.server';
import { commonFontsForScripts } from '~/state/font_scripts';
import { DEFAULT_GESTURE_CATEGORY_LANG_ID } from '~/state/lang_list';
import {
  AGENT_FUNCTION_MAX_SECONDS,
  BATCH_RETRIES,
  STALE_RUN_MS,
  normalizeBatchReuseConfig,
  signTransferToolCallId,
  type BatchItemStatus,
  type create_batch_input_schema
} from '~/agents/batch';
import { AGENT_KIND_META } from '~/agents/agent_kinds';
import { focusTitle } from '~/agents/focus';
import { agent_model_id_schema, coerceAgentModelId } from '~/agents/models';
import type { ProposedGesture } from '~/agents/gesture_creator/schemas';
import type { AgentUIMessage } from '~/agents/ui_message';
import { appRuntime } from '~/effect/runtime';
import {
  createAgentChat,
  liveStreaming,
  loadAgentMessages,
  requestChatStop,
  selectImageKeys
} from './chat_store';
import { deleteImagesQuietly } from './image_attachments';
import { lastProposalIn } from './batch_settle';
import { REORDERED_NOTE } from '~/agents/gesture_creator/draft_source';
import { getGestureForAgent, savedRevision, saveProposal, type GestureForAgent } from './gestures';
import { startAgentTurn } from './run_turn';
import { savedStrokeCount } from './stroke_count';
import {
  applyStrokeOrder,
  drawnStrokes,
  isIdentityOrder,
  type StrokeOrderEntry
} from '~/tools/stroke_data/stroke_order';
import { canTrySignTransfer, trySignTransferForGesture } from './sign_transfer';

type Batch = typeof agent_batches.$inferSelect;
type BatchItem = typeof agent_batch_items.$inferSelect;

/** An item's gesture in the item's font; null columns when it has no variant in it yet. */
const itemVariant = and(
  eq(text_gesture_variants.text_gesture_id, text_gestures.id),
  eq(text_gesture_variants.font_family, agent_batch_items.font_family)
);
/** The gesture's current variant, whatever its font (at most one); none for a draft. */
const current_variant = alias(text_gesture_variants, 'current_variant');
const gestureCurrentVariant = and(
  eq(current_variant.text_gesture_id, text_gestures.id),
  eq(current_variant.is_current, true)
);
const isDraft = sql<boolean>`${current_variant.id} is null`.mapWith(Boolean);

const batchMissing = () =>
  NotFoundError.make({ resource: 'agent_batch', message: 'Batch not found' });
const itemMissing = () =>
  NotFoundError.make({ resource: 'agent_batch_item', message: 'Batch item not found' });

const findBatch = Effect.fn('batches.find')(function* (batchId: number) {
  const [batch] = yield* dbRun('batches.find', (client) =>
    client.select().from(agent_batches).where(eq(agent_batches.id, batchId)).limit(1)
  );
  if (!batch) return yield* Effect.fail(batchMissing());
  return batch;
});

const findItem = Effect.fn('batches.find_item')(function* (itemId: number) {
  const [item] = yield* dbRun('batches.find_item', (client) =>
    client.select().from(agent_batch_items).where(eq(agent_batch_items.id, itemId)).limit(1)
  );
  if (!item) return yield* Effect.fail(itemMissing());
  return item;
});

const updateItem = (itemId: number, set: Partial<typeof agent_batch_items.$inferInsert>) =>
  dbRun('batches.update_item', (client) =>
    client.update(agent_batch_items).set(set).where(eq(agent_batch_items.id, itemId)).returning()
  );

/**
 * USD the batch has cost so far, counting each other run in flight at the mean cost of the
 * finished ones (a run's cost is only known once it ends). Runs that start together can still
 * overshoot the budget by about one run each.
 */
const batchSpent = Effect.fn('batches.spent')(function* (batchId: number, ownItemId: number) {
  const [row] = yield* dbRun('batches.spent', (client) =>
    client
      .select({
        spent: sql<number>`coalesce(sum(${agent_batch_items.cost}), 0)`.mapWith(Number),
        mean: sql<number>`coalesce(avg(${agent_batch_items.cost}) filter (where ${agent_batch_items.finished_at} is not null and ${agent_batch_items.cost} > 0), 0)`.mapWith(
          Number
        ),
        running:
          sql<number>`count(*) filter (where ${agent_batch_items.status} = 'running' and ${agent_batch_items.id} <> ${ownItemId})`.mapWith(
            Number
          )
      })
      .from(agent_batch_items)
      .where(eq(agent_batch_items.batch_id, batchId))
  );
  return row ? row.spent + row.mean * row.running : 0;
});

// ---------------------------------------------------------------- dispatch

/**
 * Start runs for these items: through QStash in production (one message each, the batch's
 * parallelism enforced by its flow-control key, retried on failure), in-process elsewhere.
 */
const dispatchItems = Effect.fn('batches.dispatch')(function* (batch: Batch, itemIds: number[]) {
  if (itemIds.length === 0) return;
  const qstash = yield* QStashPublisher;
  if (!qstash.enabled) {
    // Local / preview: QStash cannot reach this server. Run here, `parallelism` at a time.
    yield* enqueueBackground(() =>
      import('~/effect/runtime').then(({ appRuntime }) =>
        appRuntime.runPromise(
          Effect.forEach(itemIds, (itemId) => Effect.ignore(runBatchItem(itemId, false)), {
            concurrency: batch.parallelism,
            discard: true
          })
        )
      )
    );
    return;
  }
  const messageIds = yield* qstash.publishBatchItems({
    batchId: batch.id,
    items: itemIds.map((itemId) => ({
      itemId,
      // a fresh id per dispatch: a re-run publishes again, a duplicate delivery is caught by
      // the claim in runBatchItem
      deduplicationId: `akshara-batch-item-${itemId}-${Date.now()}`
    })),
    parallelism: batch.parallelism,
    retries: BATCH_RETRIES,
    timeoutSeconds: AGENT_FUNCTION_MAX_SECONDS
  });
  yield* Effect.forEach(
    itemIds,
    (itemId, index) => updateItem(itemId, { qstash_message_id: messageIds[index] ?? null }),
    { concurrency: 8, discard: true }
  );
});

// ---------------------------------------------------------------- create

export const createBatch = Effect.fn('batches.create')(function* (
  input: z.infer<typeof create_batch_input_schema>,
  userId: string
) {
  const model = agent_model_id_schema.safeParse(input.model);
  if (!model.success) {
    return yield* Effect.fail(BadRequestError.make({ message: 'Unknown model' }));
  }
  // no public URL to deliver to: refuse before anything is stored
  const qstash = yield* QStashPublisher;
  yield* qstash.ready;
  const gestureIds = [...new Set(input.gesture_ids)];
  const gestures = yield* dbRun('batches.create_gestures', (client) =>
    client
      .select({ id: text_gestures.id, script_id: text_gestures.script_id })
      .from(text_gestures)
      .where(inArray(text_gestures.id, gestureIds))
  );
  const existingIds = new Set(gestures.map((g) => g.id));
  const orderedIds = gestureIds.filter((id) => existingIds.has(id));
  if (orderedIds.length === 0) {
    return yield* Effect.fail(BadRequestError.make({ message: 'None of these gestures exist' }));
  }
  if (!commonFontsForScripts(gestures.map((g) => g.script_id)).includes(input.font_family)) {
    return yield* Effect.fail(
      BadRequestError.make({
        message: "Selected font is not allowed for all selected gestures' scripts"
      })
    );
  }
  const [batch] = yield* dbRun('batches.insert', (client) =>
    client
      .insert(agent_batches)
      .values({
        title: input.title,
        user_id: userId,
        model: model.data,
        prompt: input.prompt,
        reference: input.reference,
        font_family: input.font_family,
        reuse_config: input.reuse_config ? normalizeBatchReuseConfig(input.reuse_config) : null,
        parallelism: input.parallelism
      })
      .returning()
  );
  const items = yield* dbRun('batches.insert_items', (client) =>
    client
      .insert(agent_batch_items)
      // gestures without a variant in this font get one when their proposal is accepted
      .values(
        orderedIds.map((id) => ({
          batch_id: batch!.id,
          text_gesture_id: id,
          font_family: input.font_family
        }))
      )
      .returning()
  );
  // A batch whose messages never went out would sit queued forever: drop it (items cascade).
  yield* dispatchItems(
    batch!,
    items.map((item) => item.id)
  ).pipe(
    Effect.tapError(() =>
      Effect.ignore(
        dbRun('batches.drop_undispatched', (client) =>
          client.delete(agent_batches).where(eq(agent_batches.id, batch!.id)).returning()
        )
      )
    )
  );
  return { batch_id: batch!.id, items: items.length };
});

// ---------------------------------------------------------------- run one item

/**
 * Take the item for a run: queued, or "running" for longer than any function lives (its run was
 * killed). QStash delivers at least once, so a duplicate delivery finds nothing to claim.
 */
const claimItem = Effect.fn('batches.claim')(function* (itemId: number) {
  const staleBefore = new Date(Date.now() - STALE_RUN_MS);
  const [item] = yield* dbRun('batches.claim', (client) =>
    client
      .update(agent_batch_items)
      .set({
        status: 'running',
        attempts: sql`${agent_batch_items.attempts} + 1`,
        started_at: sql`now()`,
        finished_at: null,
        error: null
      })
      .where(
        and(
          eq(agent_batch_items.id, itemId),
          or(
            eq(agent_batch_items.status, 'queued'),
            and(
              eq(agent_batch_items.status, 'running'),
              lt(agent_batch_items.started_at, staleBefore)
            )
          )
        )
      )
      .returning()
  );
  return item ?? null;
});

/**
 * A new message per run: a re-run adds a turn to the chat instead of replacing its history
 * (which may hold messages an admin sent since).
 */
const batchMessageId = (itemId: number) => `batch-item-${itemId}-${Date.now()}`;

/** The run's first message: the batch prompt, and the reference it asks for. */
function firstMessage(batch: Batch, item: BatchItem, gesture: { id: number; strokes: number }) {
  const parts: AgentUIMessage['parts'] = [{ type: 'text', text: batch.prompt }];
  // older batches may still say 'sibling' (no longer offered): those trace from the glyph
  const viewGestureId = batch.reference === 'saved' && gesture.strokes > 0 ? gesture.id : null;
  if (viewGestureId !== null) {
    parts.push({
      type: 'data-saved_view',
      data: {
        view_id: `batch-${item.id}`,
        gesture_id: viewGestureId,
        purpose: 'critique',
        marks: []
      }
    });
  }
  return { id: batchMessageId(item.id), role: 'user' as const, parts };
}

const CANCEL_POLL_MS = 5_000;

const lastWords = (messages: AgentUIMessage[]) => {
  const reply = [...messages].reverse().find((message) => message.role === 'assistant');
  const text = reply?.parts
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join(' ')
    .trim();
  return text ? text.slice(0, 600) : 'The agent ended without a reply.';
};

const chatCost = (messages: AgentUIMessage[]) =>
  messages.reduce((sum, message) => sum + (message.metadata?.cost ?? 0), 0);

/** Errors a later attempt may get past (provider, network, database); not bad input. */
const retryable = (error: KnownError) =>
  !['BadRequestError', 'NotFoundError', 'ConflictError', 'ConfigError'].includes(error._tag);

/** What the batch page shows for a failed run. */
const describeError = (error: KnownError): string => {
  switch (error._tag) {
    case 'NotFoundError':
    case 'BadRequestError':
    case 'ConflictError':
    case 'ConfigError':
      return error.message;
    case 'AiProviderError':
      return error.cause instanceof Error ? error.cause.message : 'The model provider failed';
    case 'UnauthorizedError':
      return error.message ?? 'Unauthorized';
    default:
      return `${error._tag} in ${error.operation}`;
  }
};

/**
 * One gesture's run: a focused chat, one agent turn, and its outcome saved on the item. Fails
 * (so QStash redelivers) only when a retry may help and attempts remain; otherwise the item is
 * marked failed and the run answers done.
 */
export const runBatchItem = Effect.fn('batches.run_item')(function* (
  itemId: number,
  /** QStash will redeliver when this run fails */
  redelivered: boolean
) {
  const item = yield* claimItem(itemId);
  if (!item) {
    const current = yield* findItem(itemId);
    // A redelivery right after a run was killed finds it "running" but not yet stale: answer
    // 500 so QStash tries again later, once it can be claimed. A live duplicate ends the same
    // way: by then the item is finished and this skips.
    if (redelivered && current.status === 'running') {
      return yield* Effect.fail(
        QueueError.make({ operation: 'claim_batch_item', cause: new Error('Still running') })
      );
    }
    return { item_id: itemId, status: 'skipped' as const };
  }
  const finish = (status: BatchItemStatus, set: Partial<typeof agent_batch_items.$inferInsert>) =>
    updateItem(item.id, { status, finished_at: new Date(), ...set }).pipe(
      Effect.as({ item_id: item.id, status })
    );

  return yield* Effect.gen(function* () {
    const batch = yield* findBatch(item.batch_id);
    if (batch.cancelled_at) return yield* finish('cancelled', { error: 'The batch was cancelled' });
    if (batch.budget_usd !== null && (yield* batchSpent(batch.id, item.id)) >= batch.budget_usd) {
      return yield* finish('cancelled', { error: 'The batch reached its budget' });
    }

    const gesture = yield* getGestureForAgent(item.text_gesture_id, item.font_family);
    const strokes = gesture.gestures.filter((stroke) => stroke.points.length > 0).length;
    yield* updateItem(item.id, { based_on_revision: savedRevision(gesture) });
    /** Was this font of the gesture saved while the agent ran? Then the proposal is outdated. */
    const savedMeanwhile = getGestureForAgent(gesture.id, item.font_family).pipe(
      Effect.map((latest) => savedRevision(latest) !== savedRevision(gesture))
    );

    const reuseConfig = normalizeBatchReuseConfig(batch.reuse_config);
    // Conservative zero-LLM fast path for Expansions: reuse a saved donor's sign strokes
    // when base integrity, per-sign two-way ink match, and strict evaluateDraft all pass.
    if (
      canTrySignTransfer({
        prompt: batch.prompt,
        reference: batch.reference,
        agentNotes: gesture.agent_notes,
        attempts: item.attempts,
        chatId: item.chat_id,
        reuseConfig: batch.reuse_config
      })
    ) {
      const transferred = yield* trySignTransferForGesture(gesture, reuseConfig).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning('Sign transfer failed; falling back to LLM', {
            gestureId: gesture.id,
            text: gesture.text,
            cause
          }).pipe(Effect.as(null))
        )
      );
      if (transferred) {
        const latestBatch = yield* findBatch(batch.id);
        if (latestBatch.cancelled_at) {
          return yield* finish('cancelled', { error: 'The batch was cancelled' });
        }
        const toolCallId = signTransferToolCallId(transferred.donorId);
        const set = {
          cost: 0,
          proposal: transferred.proposal,
          tool_call_id: toolCallId
        } satisfies Partial<typeof agent_batch_items.$inferInsert>;
        return yield* finish((yield* savedMeanwhile) ? 'superseded' : 'proposed', set);
      }
    }

    // a batch started on a model since removed runs on the Gesture Creator's default
    const model = coerceAgentModelId(batch.model, AGENT_KIND_META.gesture_creator.defaultModel);
    let chatId = item.chat_id;
    if (!chatId) {
      const chat = yield* createAgentChat({
        id: crypto.randomUUID(),
        model,
        agent_kind: 'gesture_creator',
        user_id: batch.user_id,
        focus_gesture_id: gesture.id,
        focus_font_family: item.font_family,
        title: `Batch #${batch.id}: ${focusTitle(gesture)}`
      });
      chatId = chat.id;
      yield* updateItem(item.id, { chat_id: chatId });
    }

    const message = firstMessage(batch, item, { ...gesture, strokes });
    const turn = yield* startAgentTurn({
      chatId,
      message,
      model,
      withClientStream: false,
      endAtProposal: true,
      reuseBase: reuseConfig.reuse_base
    });
    // A cancel while the reply streams stops it (cancelBatch's stop may have landed before the
    // reply started, when there was nothing to stop yet).
    const runId = chatId;
    const watchCancel = setInterval(() => {
      void appRuntime
        .runPromise(
          findBatch(batch.id).pipe(
            Effect.flatMap((latest) => (latest.cancelled_at ? requestChatStop(runId) : Effect.void))
          )
        )
        .catch(() => undefined);
    }, CANCEL_POLL_MS);
    const outcome = yield* Effect.promise(() => turn.done).pipe(
      Effect.ensuring(Effect.sync(() => clearInterval(watchCancel)))
    );
    const messages = yield* loadAgentMessages(chatId);
    const cost = chatCost(messages);

    if (outcome.error) {
      yield* updateItem(item.id, { cost });
      return yield* Effect.fail(
        AiProviderError.make({
          operation: 'batch_run',
          cause: new Error(outcome.error, { cause: outcome.cause })
        })
      );
    }
    if (outcome.aborted) return yield* finish('cancelled', { cost, error: 'Stopped' });

    const found = lastProposalIn(messages);
    // a reused chat may still hold proposals in the font it was drawn in before
    if (!found || found.proposal.font_family !== item.font_family)
      return yield* finish('no_proposal', { cost, error: lastWords(messages) });

    const set = {
      cost,
      proposal: found.proposal,
      tool_call_id: found.toolCallId
    } satisfies Partial<typeof agent_batch_items.$inferInsert>;
    return yield* finish((yield* savedMeanwhile) ? 'superseded' : 'proposed', set);
  }).pipe(
    Effect.catch((error) => {
      const message = describeError(error);
      if (redelivered && retryable(error) && item.attempts <= BATCH_RETRIES) {
        // back in the queue for QStash's next delivery; the error shows until then
        return updateItem(item.id, { status: 'queued', error: message }).pipe(
          Effect.andThen(Effect.fail(error))
        );
      }
      // answered as done, so no boundary reports it
      return reportSwallowedEffect(error, 'batch.item', {
        batch_id: item.batch_id,
        item_id: item.id
      }).pipe(Effect.andThen(finish('failed', { error: message })));
    })
  );
});

/** QStash gave up on a delivery (retries used up, or the function kept dying). */
export const markItemUndeliverable = Effect.fn('batches.mark_undeliverable')(function* (
  itemId: number,
  reason: string
) {
  yield* dbRun('batches.mark_undeliverable', (client) =>
    client
      .update(agent_batch_items)
      .set({ status: 'failed', error: reason, finished_at: new Date() })
      .where(
        and(
          eq(agent_batch_items.id, itemId),
          or(
            eq(agent_batch_items.status, 'queued'),
            // a live run (a duplicate delivery used up the retries) finishes on its own; a
            // dead one shows as stuck once stale
            and(
              eq(agent_batch_items.status, 'running'),
              lt(agent_batch_items.started_at, new Date(Date.now() - STALE_RUN_MS))
            )
          )
        )
      )
      .returning()
  );
});

// ---------------------------------------------------------------- control

/** Rename an existing batch. */
export const renameBatch = Effect.fn('batches.rename')(function* (input: {
  batchId: number;
  title: string;
}) {
  yield* findBatch(input.batchId);
  const [updated] = yield* dbRun('batches.rename', (client) =>
    client
      .update(agent_batches)
      .set({ title: input.title })
      .where(eq(agent_batches.id, input.batchId))
      .returning({ id: agent_batches.id, title: agent_batches.title })
  );
  return updated!;
});

export const cancelBatch = Effect.fn('batches.cancel')(function* (batchId: number) {
  const batch = yield* findBatch(batchId);
  if (batch.cancelled_at) return { cancelled: true as const };
  yield* dbRun('batches.cancel', (client) =>
    client
      .update(agent_batches)
      .set({ cancelled_at: new Date() })
      .where(eq(agent_batches.id, batchId))
      .returning()
  );
  yield* dbRun('batches.cancel_queued', (client) =>
    client
      .update(agent_batch_items)
      .set({ status: 'cancelled', error: 'The batch was cancelled', finished_at: new Date() })
      .where(and(eq(agent_batch_items.batch_id, batchId), eq(agent_batch_items.status, 'queued')))
      .returning()
  );
  const running = yield* dbRun('batches.running_chats', (client) =>
    client
      .select({ chat_id: agent_batch_items.chat_id })
      .from(agent_batch_items)
      .where(and(eq(agent_batch_items.batch_id, batchId), eq(agent_batch_items.status, 'running')))
  );
  yield* Effect.forEach(
    running.flatMap((row) => (row.chat_id ? [row.chat_id] : [])),
    (chatId) => requestChatStop(chatId),
    { concurrency: 8, discard: true }
  );
  const qstash = yield* QStashPublisher;
  // undelivered messages would only find cancelled items; dropping them saves the quota
  if (qstash.enabled) yield* Effect.ignore(qstash.cancelBatch(batchId));
  return { cancelled: true as const };
});

/** Delete a settled batch with its items and their run chats (applied gestures stay). */
export const deleteBatch = Effect.fn('batches.delete')(function* (batchId: number) {
  yield* findBatch(batchId);
  const [counts] = yield* dbRun('batches.delete_counts', (client) =>
    client
      .select({
        queued: sql<number>`count(*) filter (where ${agent_batch_items.status} = 'queued')`.mapWith(
          Number
        ),
        running:
          sql<number>`count(*) filter (where ${agent_batch_items.status} = 'running')`.mapWith(
            Number
          )
      })
      .from(agent_batch_items)
      .where(eq(agent_batch_items.batch_id, batchId))
  );
  if (counts && counts.queued + counts.running > 0) {
    return yield* Effect.fail(
      BadRequestError.make({ message: 'Cancel the batch before deleting it' })
    );
  }
  const items = yield* dbRun('batches.delete_chat_ids', (client) =>
    client
      .select({ chat_id: agent_batch_items.chat_id })
      .from(agent_batch_items)
      .where(eq(agent_batch_items.batch_id, batchId))
  );
  const chatIds = items.flatMap((row) => (row.chat_id ? [row.chat_id] : []));
  // Images attached in the batch's chats, read before anything is deleted: a failure here then
  // leaves the batch in place to retry.
  const imageKeys =
    chatIds.length > 0
      ? yield* dbRun('batches.delete_chat_image_keys', (client) =>
          selectImageKeys(client, inArray(agent_messages.chat_id, chatIds))
        )
      : [];
  // items cascade from the batch; chats are set null on the items, so delete them after
  yield* dbRun('batches.delete', (client) =>
    client.delete(agent_batches).where(eq(agent_batches.id, batchId)).returning()
  );
  if (chatIds.length > 0) {
    // The images go once their rows are gone.
    yield* dbRun('batches.delete_chats', (client) =>
      client.delete(agent_chats).where(inArray(agent_chats.id, chatIds)).returning()
    );
    yield* deleteImagesQuietly(imageKeys);
  }
  const qstash = yield* QStashPublisher;
  // settled batches hold no live messages, but drop any leftovers to save the quota
  if (qstash.enabled) yield* Effect.ignore(qstash.cancelBatch(batchId));
  return { deleted: true as const };
});

/** Run these items again (failed, without a proposal, cancelled, or stuck) in their chats. */
export const rerunItems = Effect.fn('batches.rerun')(function* (input: {
  batchId: number;
  /** Every re-runnable item of the batch when omitted */
  itemIds?: number[];
}) {
  const batch = yield* findBatch(input.batchId);
  const staleBefore = new Date(Date.now() - STALE_RUN_MS);
  const requeued = yield* dbRun('batches.requeue', (client) =>
    client
      .update(agent_batch_items)
      // a fresh cycle: its own QStash retries
      .set({ status: 'queued', error: null, finished_at: null, attempts: 0 })
      .where(
        and(
          eq(agent_batch_items.batch_id, batch.id),
          input.itemIds ? inArray(agent_batch_items.id, input.itemIds) : undefined,
          or(
            inArray(agent_batch_items.status, ['failed', 'no_proposal', 'cancelled']),
            and(
              eq(agent_batch_items.status, 'running'),
              lt(agent_batch_items.started_at, staleBefore)
            ),
            // queued long ago and never run: its message was lost
            and(
              eq(agent_batch_items.status, 'queued'),
              lt(
                sql`coalesce(${agent_batch_items.started_at}, ${agent_batch_items.created_at})`,
                staleBefore
              )
            )
          )
        )
      )
      .returning()
  );
  if (requeued.length > 0 && batch.cancelled_at) {
    yield* dbRun('batches.uncancel', (client) =>
      client
        .update(agent_batches)
        .set({ cancelled_at: null })
        .where(eq(agent_batches.id, batch.id))
        .returning()
    );
  }
  yield* dispatchItems(
    { ...batch, cancelled_at: null },
    requeued.map((row) => row.id)
  );
  return { requeued: requeued.length };
});

// ---------------------------------------------------------------- review

/**
 * Why an item's proposal can no longer be saved as it is: its gesture's variant in the item's
 * font (`current`) is not the version the run was based on. Null when it still is, also when
 * neither exists: accepting then creates the variant.
 */
export function acceptConflict(
  item: Pick<BatchItem, 'based_on_revision' | 'chat_id'>,
  current: Pick<GestureForAgent, 'text' | 'variant_exists' | 'revision'>
): string | null {
  if (item.based_on_revision === savedRevision(current)) return null;
  if (item.based_on_revision === null) {
    return `A variant of ${current.text} for this font was created since this run. Compare before applying.`;
  }
  if (!current.variant_exists) {
    return `${current.text} no longer has a variant in this font. Reject and restore the proposal to add it again.`;
  }
  const saved = `${current.text} was saved again since this run (now v${current.revision}).`;
  return item.chat_id
    ? `${saved} Compare it in the chat before applying.`
    : `${saved} Compare it before applying.`;
}

/**
 * Save the item's proposal to its gesture's variant in the item's font (as a chat proposal would
 * be), creating the variant when there is none. Refused when that variant was saved since the
 * run: the proposal replaced a version that is gone.
 */
export const acceptItem = Effect.fn('batches.accept')(function* (input: {
  itemId: number;
  userId: string;
  /** Refused when the item holds another proposal by now (a steered run replaced it) */
  expectedToolCallId?: string | null;
  /** Show the gesture to learners in this font if it is still a draft */
  setCurrent?: boolean;
}) {
  const item = yield* findItem(input.itemId);
  if (item.status !== 'proposed' || !item.proposal) {
    return yield* Effect.fail(BadRequestError.make({ message: 'Nothing to accept here' }));
  }
  if (input.expectedToolCallId !== undefined && item.tool_call_id !== input.expectedToolCallId) {
    return yield* Effect.fail(
      ConflictError.make({ message: 'A newer proposal just arrived. Look at it, then accept.' })
    );
  }
  if (item.proposal.font_family !== item.font_family) {
    return yield* Effect.fail(
      BadRequestError.make({ message: 'This proposal was drawn in another font than its run' })
    );
  }
  const current = yield* getGestureForAgent(item.text_gesture_id, item.font_family);
  const conflict = acceptConflict(item, current);
  if (conflict) return yield* Effect.fail(ConflictError.make({ message: conflict }));
  const saved = yield* saveProposal({
    proposal: item.proposal,
    chatId: item.chat_id,
    toolCallId: item.tool_call_id,
    userId: input.userId,
    replaceExisting: true,
    expectedRevision: savedRevision(current),
    setCurrentIfNone: input.setCurrent,
    batchItemId: item.id
  });
  yield* updateItem(item.id, {
    status: 'applied',
    applied_revision: saved.revision,
    reviewed_by: input.userId,
    reviewed_at: new Date()
  });
  return {
    applied: true as const,
    revision: saved.revision,
    /** The proposal added this font to the gesture */
    created: saved.created
  };
});

/** Keep the proposal (in the item and its chat) without saving it. */
export const rejectItem = Effect.fn('batches.reject')(function* (input: {
  itemId: number;
  userId: string;
}) {
  const item = yield* findItem(input.itemId);
  if (item.status !== 'proposed') {
    return yield* Effect.fail(BadRequestError.make({ message: 'Nothing to reject here' }));
  }
  yield* updateItem(item.id, {
    status: 'rejected',
    reviewed_by: input.userId,
    reviewed_at: new Date()
  });
  return { rejected: true as const };
});

/**
 * A proposal waiting for review with its strokes in another order, some reversed, split, joined
 * or left out (the review dialog's Fix tab, no agent). It stays to review: Accept still saves it.
 */
export const reorderItemProposal = Effect.fn('batches.reorder_proposal')(function* (input: {
  itemId: number;
  order: readonly StrokeOrderEntry[];
}) {
  const item = yield* findItem(input.itemId);
  if (item.status !== 'proposed' || !item.proposal) {
    return yield* Effect.fail(
      ConflictError.make({ message: 'This proposal was already reviewed or replaced. Reload.' })
    );
  }
  const gestures = applyStrokeOrder(item.proposal.gestures, input.order);
  if (!gestures) {
    return yield* Effect.fail(
      BadRequestError.make({ message: 'That order does not match the proposal. Reload.' })
    );
  }
  if (isIdentityOrder(drawnStrokes(item.proposal.gestures), input.order)) {
    return yield* Effect.fail(BadRequestError.make({ message: 'The order is unchanged' }));
  }
  const summary = item.proposal.summary.includes(REORDERED_NOTE)
    ? item.proposal.summary
    : `${item.proposal.summary} ${REORDERED_NOTE}`.trim();
  const [updated] = yield* dbRun('batches.reorder_proposal', (client) =>
    client
      .update(agent_batch_items)
      .set({ proposal: { ...item.proposal!, gestures, summary } })
      // a run or review that landed meanwhile wins
      .where(and(eq(agent_batch_items.id, item.id), eq(agent_batch_items.status, 'proposed')))
      .returning({ id: agent_batch_items.id })
  );
  if (!updated) {
    return yield* Effect.fail(
      ConflictError.make({ message: 'This proposal was already reviewed or replaced. Reload.' })
    );
  }
  return { reordered: true as const };
});

/**
 * A rejected (or superseded) proposal back on the board, to review again: its strokes were kept
 * in the item. It now builds on the version of its font saved now, so Accept replaces that one (or
 * creates the variant when there is none). A rejected zero-LLM transfer no longer blocks transfers
 * for its gesture.
 */
export const restoreItem = Effect.fn('batches.restore')(function* (input: { itemId: number }) {
  const item = yield* findItem(input.itemId);
  // reviewed without saving: the proposal is still in the item
  const restorable = item.status === 'rejected' || item.status === 'superseded';
  if (!restorable || !item.proposal) {
    return yield* Effect.fail(
      BadRequestError.make({ message: 'Only a rejected or superseded proposal can go back' })
    );
  }
  const [restored] = yield* dbRun('batches.restore', (client) =>
    client
      .update(agent_batch_items)
      .set({
        status: 'proposed',
        reviewed_by: null,
        reviewed_at: null,
        based_on_revision: sql`(
          select ${text_gesture_variants.revision} from ${text_gesture_variants}
          where ${text_gesture_variants.text_gesture_id} = ${agent_batch_items.text_gesture_id}
            and ${text_gesture_variants.font_family} = ${agent_batch_items.font_family}
        )`
      })
      // someone else restored or re-ran it meanwhile: leave it
      .where(and(eq(agent_batch_items.id, item.id), eq(agent_batch_items.status, item.status)))
      .returning({ id: agent_batch_items.id })
  );
  if (!restored) {
    return yield* Effect.fail(
      ConflictError.make({ message: 'This item changed meanwhile. Reload the batch.' })
    );
  }
  return { restored: true as const, batch_id: item.batch_id };
});

// ---------------------------------------------------------------- monitoring

const countsSelect = {
  total: sql<number>`count(*)`.mapWith(Number),
  queued: sql<number>`count(*) filter (where ${agent_batch_items.status} = 'queued')`.mapWith(
    Number
  ),
  running: sql<number>`count(*) filter (where ${agent_batch_items.status} = 'running')`.mapWith(
    Number
  ),
  proposed: sql<number>`count(*) filter (where ${agent_batch_items.status} = 'proposed')`.mapWith(
    Number
  ),
  no_proposal:
    sql<number>`count(*) filter (where ${agent_batch_items.status} = 'no_proposal')`.mapWith(
      Number
    ),
  failed: sql<number>`count(*) filter (where ${agent_batch_items.status} = 'failed')`.mapWith(
    Number
  ),
  applied: sql<number>`count(*) filter (where ${agent_batch_items.status} = 'applied')`.mapWith(
    Number
  ),
  rejected: sql<number>`count(*) filter (where ${agent_batch_items.status} = 'rejected')`.mapWith(
    Number
  ),
  superseded:
    sql<number>`count(*) filter (where ${agent_batch_items.status} = 'superseded')`.mapWith(Number),
  cancelled: sql<number>`count(*) filter (where ${agent_batch_items.status} = 'cancelled')`.mapWith(
    Number
  ),
  cost: sql<number>`coalesce(sum(${agent_batch_items.cost}), 0)`.mapWith(Number),
  /** Mean seconds of the runs that finished */
  avg_seconds: sql<
    number | null
  >`avg(extract(epoch from (${agent_batch_items.finished_at} - ${agent_batch_items.started_at}))) filter (where ${agent_batch_items.finished_at} is not null and ${agent_batch_items.started_at} is not null)`.mapWith(
    (value) => (value === null ? null : Number(value))
  ),
  last_finished_at: sql<Date | null>`max(${agent_batch_items.finished_at})`.mapWith((value) =>
    value === null ? null : new Date(value)
  )
};

const userNames = (ids: string[]) =>
  resolveAuthUserNames(ids).pipe(Effect.orElseSucceed(() => new Map<string, string>()));

/** Every batch, newest first, with its progress. */
export const listBatches = Effect.fn('batches.list')(function* () {
  const rows = yield* dbRun('batches.list', (client) =>
    client
      .select({
        id: agent_batches.id,
        title: agent_batches.title,
        user_id: agent_batches.user_id,
        model: agent_batches.model,
        /** Null only for older batches whose items mixed fonts */
        font_family: agent_batches.font_family,
        parallelism: agent_batches.parallelism,
        budget_usd: agent_batches.budget_usd,
        cancelled_at: agent_batches.cancelled_at,
        created_at: agent_batches.created_at,
        ...countsSelect
      })
      .from(agent_batches)
      .leftJoin(agent_batch_items, eq(agent_batch_items.batch_id, agent_batches.id))
      .groupBy(agent_batches.id)
      .orderBy(desc(agent_batches.created_at))
      .limit(100)
  );
  const batchIds = rows.map((row) => row.id);
  // the akṣaras of each batch (for searching inside batches and the card's preview)
  const itemRows =
    batchIds.length === 0
      ? []
      : yield* dbRun('batches.list_items', (client) =>
          client
            .select({
              batch_id: agent_batch_items.batch_id,
              text_gesture_id: agent_batch_items.text_gesture_id,
              font_family: agent_batch_items.font_family,
              status: agent_batch_items.status,
              text: text_gestures.text,
              text_key: text_gestures.text_key,
              script_id: text_gestures.script_id
            })
            .from(agent_batch_items)
            .innerJoin(text_gestures, eq(text_gestures.id, agent_batch_items.text_gesture_id))
            .where(inArray(agent_batch_items.batch_id, batchIds))
            .orderBy(asc(agent_batch_items.id))
        );
  const itemsByBatch = new Map<number, Omit<(typeof itemRows)[number], 'batch_id'>[]>();
  for (const { batch_id, ...item } of itemRows) {
    const list = itemsByBatch.get(batch_id);
    if (list) list.push(item);
    else itemsByBatch.set(batch_id, [item]);
  }
  const names = yield* userNames([...new Set(rows.map((row) => row.user_id))]);
  return rows.map((row) => ({
    ...row,
    user_name: names.get(row.user_id) ?? null,
    items: itemsByBatch.get(row.id) ?? []
  }));
});

/**
 * A batch with every item's state (no strokes: this is polled while the batch runs). Runs
 * "running" past the longest function life are flagged `stuck`.
 */
export const getBatch = Effect.fn('batches.get')(function* (batchId: number) {
  const batch = yield* findBatch(batchId);
  const [counts] = yield* dbRun('batches.counts', (client) =>
    client
      .select(countsSelect)
      .from(agent_batch_items)
      .where(eq(agent_batch_items.batch_id, batchId))
  );
  const items = yield* dbRun('batches.items', (client) => {
    const lessonOrder = sql<number | null>`(
      select min(${text_lessons.order}) from ${text_lessons}
      where ${text_lessons.text_key} = ${text_gestures.text_key}
        and ${text_lessons.lang_id} = ${DEFAULT_GESTURE_CATEGORY_LANG_ID}
        and ${text_lessons.category_id} = ${gesture_text_key_lesson_category_join.lesson_category_id}
    )`;
    return (
      client
        .select({
          id: agent_batch_items.id,
          text_gesture_id: agent_batch_items.text_gesture_id,
          text: text_gestures.text,
          script_id: text_gestures.script_id,
          font_family: agent_batch_items.font_family,
          status: agent_batch_items.status,
          chat_id: agent_batch_items.chat_id,
          tool_call_id: agent_batch_items.tool_call_id,
          chat_streaming: liveStreaming,
          cost: agent_batch_items.cost,
          error: agent_batch_items.error,
          attempts: agent_batch_items.attempts,
          qstash_message_id: agent_batch_items.qstash_message_id,
          based_on_revision: agent_batch_items.based_on_revision,
          applied_revision: agent_batch_items.applied_revision,
          /** Saved now in the item's font; false until its first proposal is accepted */
          variant_exists: sql<boolean>`${text_gesture_variants.id} is not null`.mapWith(Boolean),
          is_current: sql<boolean>`coalesce(${text_gesture_variants.is_current}, false)`.mapWith(
            Boolean
          ),
          /** No font of the gesture is current: learners do not see it */
          is_draft: isDraft,
          current_revision: text_gesture_variants.revision,
          strokes: savedStrokeCount,
          gesture_updated_at:
            sql<Date>`coalesce(${text_gesture_variants.updated_at}, ${text_gestures.updated_at})`.mapWith(
              text_gestures.updated_at
            ),
          started_at: agent_batch_items.started_at,
          finished_at: agent_batch_items.finished_at,
          reviewed_at: agent_batch_items.reviewed_at,
          category_id: gesture_text_key_lesson_category_join.lesson_category_id,
          category: lesson_categories.name
        })
        .from(agent_batch_items)
        .innerJoin(text_gestures, eq(text_gestures.id, agent_batch_items.text_gesture_id))
        .leftJoin(text_gesture_variants, itemVariant)
        .leftJoin(current_variant, gestureCurrentVariant)
        .leftJoin(agent_chats, eq(agent_chats.id, agent_batch_items.chat_id))
        // categories of the default language (null: uncategorized)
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
        .where(eq(agent_batch_items.batch_id, batchId))
        .orderBy(
          asc(text_gestures.script_id),
          sql`${lesson_categories.order} ASC NULLS LAST`,
          sql`${lessonOrder} ASC NULLS LAST`,
          asc(agent_batch_items.id)
        )
    );
  });
  const names = yield* userNames([batch.user_id]);
  const now = Date.now();
  const c = counts!;
  const remaining = c.queued + c.running;
  return {
    batch: { ...batch, user_name: names.get(batch.user_id) ?? null },
    counts: c,
    /** Rough seconds left: remaining runs / parallelism × mean run time */
    eta_seconds:
      remaining > 0 && c.avg_seconds !== null
        ? Math.round((remaining / batch.parallelism) * c.avg_seconds)
        : null,
    items: items.map((item) => ({
      ...item,
      stuck:
        item.status === 'running' &&
        item.started_at !== null &&
        now - item.started_at.getTime() > STALE_RUN_MS
    }))
  };
});

/** The saved side of a proposal: its gesture in the item's font. */
type BatchProposalCurrent = Pick<
  GestureForAgent,
  | 'text'
  | 'script_id'
  | 'variant_exists'
  | 'is_current'
  | 'is_draft'
  | 'gestures'
  | 'font_family'
  | 'font_size'
  | 'text_center_offset'
> & {
  /** The variant's saved version, or null when the gesture has none in this font */
  revision: number | null;
};

/** Proposals of a batch with the strokes saved now in their font, for the review grid. */
export const listBatchProposals = Effect.fn('batches.proposals')(function* (input: {
  batchId: number;
  itemIds?: number[];
}) {
  const rows = yield* dbRun('batches.proposals', (client) => {
    const lessonOrder = sql<number | null>`(
      select min(${text_lessons.order}) from ${text_lessons}
      where ${text_lessons.text_key} = ${text_gestures.text_key}
        and ${text_lessons.lang_id} = ${DEFAULT_GESTURE_CATEGORY_LANG_ID}
        and ${text_lessons.category_id} = ${gesture_text_key_lesson_category_join.lesson_category_id}
    )`.mapWith((v) => (v === null ? null : Number(v)));
    return (
      client
        .select({
          id: agent_batch_items.id,
          text_gesture_id: agent_batch_items.text_gesture_id,
          font_family: agent_batch_items.font_family,
          status: agent_batch_items.status,
          chat_id: agent_batch_items.chat_id,
          tool_call_id: agent_batch_items.tool_call_id,
          cost: agent_batch_items.cost,
          proposal: agent_batch_items.proposal,
          based_on_revision: agent_batch_items.based_on_revision,
          /** The run's chat is replying (the admin steered it): a newer proposal is on its way */
          replying: sql<boolean>`coalesce(${liveStreaming}, false)`,
          /** Order of the key's chapter in the default language (null: uncategorized) */
          category_order: lesson_categories.order,
          /**
           * Order of the key's lesson in the default language (null: no lesson, or unordered).
           */
          lesson_order: lessonOrder,
          text: text_gestures.text,
          script_id: text_gestures.script_id,
          is_draft: isDraft,
          // all null when the gesture has no variant in the item's font
          variant: {
            revision: text_gesture_variants.revision,
            is_current: text_gesture_variants.is_current,
            gestures: text_gesture_variants.gestures,
            font_size: text_gesture_variants.font_size,
            text_center_offset: text_gesture_variants.text_center_offset
          }
        })
        .from(agent_batch_items)
        .innerJoin(text_gestures, eq(text_gestures.id, agent_batch_items.text_gesture_id))
        .leftJoin(text_gesture_variants, itemVariant)
        .leftJoin(current_variant, gestureCurrentVariant)
        .leftJoin(agent_chats, eq(agent_chats.id, agent_batch_items.chat_id))
        // read-only ordering hints, so the review grid can show series in lesson order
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
        .where(
          and(
            eq(agent_batch_items.batch_id, input.batchId),
            input.itemIds
              ? inArray(agent_batch_items.id, input.itemIds)
              : and(
                  eq(agent_batch_items.status, 'proposed'),
                  sql`${agent_batch_items.proposal} is not null`
                )
          )
        )
        .orderBy(
          asc(text_gestures.script_id),
          sql`${lesson_categories.order} ASC NULLS LAST`,
          sql`${lessonOrder} ASC NULLS LAST`,
          asc(agent_batch_items.id)
        )
        .limit(500)
    );
  });
  return rows.flatMap(({ text, script_id, is_draft, variant, ...row }) => {
    if (!row.proposal) return [];
    const proposal: ProposedGesture = row.proposal;
    // without a variant yet, it is shown empty over the proposal's own glyph
    const current: BatchProposalCurrent = {
      text,
      script_id,
      revision: variant?.revision ?? null,
      variant_exists: variant !== null,
      is_current: variant?.is_current ?? false,
      is_draft,
      gestures: variant?.gestures ?? [],
      font_family: row.font_family,
      font_size: variant?.font_size ?? proposal.font_size,
      text_center_offset: variant?.text_center_offset ?? proposal.text_center_offset
    };
    return [{ ...row, replying: !!row.replying, proposal, current }];
  });
});
