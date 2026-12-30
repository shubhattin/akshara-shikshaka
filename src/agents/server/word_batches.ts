import { Effect } from 'effect';
import { and, asc, count, desc, eq, inArray, lt, or, sql } from 'drizzle-orm';
import {
  agent_batches,
  agent_chats,
  agent_messages,
  lesson_categories,
  text_lesson_words,
  text_lessons,
  word_batch_items
} from '~/db/schema';
import { AGENT_KIND_META } from '~/agents/agent_kinds';
import {
  ACTIVE_ITEM_STATUSES,
  AGENT_FUNCTION_MAX_SECONDS,
  BATCH_RETRIES,
  STALE_RUN_MS,
  type BatchItemStatus
} from '~/agents/batch';
import type { FocusLessonContext } from '~/agents/lesson_focus';
import { agent_model_id_schema, coerceAgentModelId, type AgentModelId } from '~/agents/models';
import type { AgentUIMessage } from '~/agents/ui_message';
import {
  DEFAULT_WORD_BATCH_CONFIG,
  word_batch_config_schema,
  type CreateWordBatchInput,
  type WordBatchAcceptWord,
  type WordBatchApplyMode,
  type WordBatchConfig
} from '~/agents/word_batch';
import type { ProposeLessonWordsOutput } from '~/agents/word_creator/schemas';
import { enqueueBackground } from '~/effect/background';
import { dbRun, dbTransaction } from '~/effect/database';
import {
  AiProviderError,
  BadRequestError,
  ConflictError,
  NotFoundError,
  QueueError
} from '~/effect/errors';
import { reportSwallowedEffect } from '~/effect/posthog_error';
import { QStashPublisher } from '~/effect/qstash';
import { DEFAULT_GESTURE_CATEGORY_LANG_ID } from '~/state/lang_list';
import {
  lockLesson,
  prepareLessonWords,
  refreshLessonCache,
  saveWordsToLockedLesson,
  type AppliedLessonWord,
  type NewLessonWord
} from './apply_lesson_words';
import {
  awaitBatchTurn,
  batchItemCounts,
  describeError,
  lastWords,
  retryable,
  userNames
} from './batch_shared';
import {
  createAgentChat,
  findAgentChat,
  isChatStreaming,
  liveStreaming,
  loadAgentMessages,
  requestChatStop,
  selectImageKeys
} from './chat_store';
import { chatCost } from './cost';
import {
  addImageSummaries,
  cancelUnsentCoupledJobs,
  coupledImagesOf,
  coupledImageSummaries,
  dropCoupledJobs,
  lockCoupledJobs,
  pickReadyImages,
  queueAcceptedWordImages,
  queueProposalImages,
  rejectCoupledJobs,
  settleCoupledJobs
} from './coupled_images';
import { deleteImagesQuietly } from './image_attachments';
import { discardImageAssets } from './image_job_assets';
import { healImageQueueInBackground } from './image_openai_batches';
import { crossLessonMatch, loadFocusLesson, selectCrossLessonWords } from './lessons';
import { startAgentTurn } from './run_turn';
import { wordBatchHooks, type ResolvePlaqueAsset, type WordBatchHooks } from './word_batch_hooks';
import { lastWordProposalIn } from './word_batch_settle';

/**
 * Word batches: one Word Creator run per lesson, like gesture batches (`./batches`) do per gesture.
 * Accepting an item saves its words and settles the board in one transaction.
 */

type Batch = typeof agent_batches.$inferSelect;
type Item = typeof word_batch_items.$inferSelect;

const batchMissing = () =>
  NotFoundError.make({ resource: 'agent_batch', message: 'Batch not found' });
const itemMissing = () =>
  NotFoundError.make({ resource: 'word_batch_item', message: 'Batch item not found' });

const findBatch = Effect.fn('word_batches.find')(function* (batchId: number) {
  const [batch] = yield* dbRun('word_batches.find', (client) =>
    client
      .select()
      .from(agent_batches)
      .where(and(eq(agent_batches.id, batchId), eq(agent_batches.kind, 'word')))
      .limit(1)
  );
  if (!batch) return yield* Effect.fail(batchMissing());
  return batch;
});

const findItem = Effect.fn('word_batches.find_item')(function* (itemId: number) {
  const [item] = yield* dbRun('word_batches.find_item', (client) =>
    client.select().from(word_batch_items).where(eq(word_batch_items.id, itemId)).limit(1)
  );
  if (!item) return yield* Effect.fail(itemMissing());
  return item;
});

const updateItem = (itemId: number, set: Partial<typeof word_batch_items.$inferInsert>) =>
  dbRun('word_batches.update_item', (client) =>
    client.update(word_batch_items).set(set).where(eq(word_batch_items.id, itemId))
  );

/** Parsed, as batches from before a setting have none stored for it. */
const configOf = (batch: Pick<Batch, 'word_config'>): WordBatchConfig =>
  word_batch_config_schema.parse(batch.word_config ?? {});

const staleBefore = () => new Date(Date.now() - STALE_RUN_MS);

/**
 * USD the batch has cost so far, counting each other run in flight at the mean cost of the
 * finished ones (a run's cost is only known once it ends).
 */
const wordBatchSpent = Effect.fn('word_batches.spent')(function* (
  batchId: number,
  ownItemId: number
) {
  const { cost, status, finished_at, id } = word_batch_items;
  const [row] = yield* dbRun('word_batches.spent', (client) =>
    client
      .select({
        spent: sql<number>`coalesce(sum(${cost}), 0)`.mapWith(Number),
        mean: sql<number>`coalesce(avg(${cost}) filter (where ${finished_at} is not null and ${cost} > 0), 0)`.mapWith(
          Number
        ),
        running:
          sql<number>`count(*) filter (where ${status} = 'running' and ${id} <> ${ownItemId})`.mapWith(
            Number
          )
      })
      .from(word_batch_items)
      .where(eq(word_batch_items.batch_id, batchId))
  );
  return row ? row.spent + row.mean * row.running : 0;
});

// ---------------------------------------------------------------- dispatch

/** Start runs for these items: through QStash in production, in-process elsewhere. */
const dispatchItems = Effect.fn('word_batches.dispatch')(function* (
  batch: Pick<Batch, 'id' | 'parallelism'>,
  itemIds: readonly number[]
) {
  if (itemIds.length === 0) return;
  const qstash = yield* QStashPublisher;
  if (!qstash.enabled) {
    // Local / preview: QStash cannot reach this server. Run here, `parallelism` at a time.
    yield* enqueueBackground(() =>
      import('~/effect/runtime').then(({ appRuntime }) =>
        appRuntime.runPromise(
          Effect.forEach(itemIds, (itemId) => Effect.ignore(runWordBatchItem(itemId, false)), {
            concurrency: batch.parallelism,
            discard: true
          })
        )
      )
    );
    return;
  }
  const messageIds = yield* qstash.publishWordBatchItems({
    batchId: batch.id,
    items: itemIds.map((itemId) => ({
      itemId,
      // a fresh id per dispatch: a duplicate delivery is caught by the claim in runWordBatchItem
      deduplicationId: `akshara-word-batch-item-${itemId}-${Date.now()}`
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

export const createWordBatch = Effect.fn('word_batches.create')(function* (
  input: CreateWordBatchInput,
  userId: string
) {
  const model = agent_model_id_schema.safeParse(input.model);
  if (!model.success) {
    return yield* Effect.fail(BadRequestError.make({ message: 'Unknown model' }));
  }
  // no public URL to deliver to: refuse before anything is stored
  const qstash = yield* QStashPublisher;
  yield* qstash.ready;
  const lessonIds = [...new Set(input.lesson_ids)];
  const lessons = yield* dbRun('word_batches.create_lessons', (client) =>
    client
      .select({ id: text_lessons.id })
      .from(text_lessons)
      .where(inArray(text_lessons.id, lessonIds))
  );
  const existingIds = new Set(lessons.map(({ id }) => id));
  const orderedIds = lessonIds.filter((id) => existingIds.has(id));
  if (orderedIds.length === 0) {
    return yield* Effect.fail(BadRequestError.make({ message: 'None of these lessons exist' }));
  }
  const { batch, itemIds } = yield* dbTransaction('word_batches.insert', async (tx) => {
    const [inserted] = await tx
      .insert(agent_batches)
      .values({
        kind: 'word',
        title: input.title,
        user_id: userId,
        model: model.data,
        prompt: input.prompt,
        auto_accept: input.auto_accept ?? false,
        word_config: input.word_config ?? DEFAULT_WORD_BATCH_CONFIG,
        parallelism: input.parallelism,
        budget_usd: input.budget_usd ?? null
      })
      .returning({ id: agent_batches.id, parallelism: agent_batches.parallelism });
    const items = await tx
      .insert(word_batch_items)
      .values(orderedIds.map((id) => ({ batch_id: inserted!.id, text_lesson_id: id })))
      .returning({ id: word_batch_items.id });
    return { batch: inserted!, itemIds: items.map(({ id }) => id) };
  });
  // A batch whose messages never went out would sit queued forever: drop it (items cascade).
  yield* dispatchItems(batch, itemIds).pipe(
    Effect.tapError(() =>
      Effect.ignore(
        dbRun('word_batches.drop_undispatched', (client) =>
          client.delete(agent_batches).where(eq(agent_batches.id, batch.id))
        )
      )
    )
  );
  return { batch_id: batch.id, items: itemIds.length };
});

// ---------------------------------------------------------------- run one item

/**
 * Take the item for a run: queued, or "running" for longer than any function lives (its run was
 * killed). QStash delivers at least once, so a duplicate delivery finds nothing to claim.
 */
const claimItem = Effect.fn('word_batches.claim')(function* (itemId: number) {
  const [item] = yield* dbRun('word_batches.claim', (client) =>
    client
      .update(word_batch_items)
      .set({
        status: 'running',
        attempts: sql`${word_batch_items.attempts} + 1`,
        started_at: sql`now()`,
        finished_at: null,
        error: null
      })
      .where(
        and(
          eq(word_batch_items.id, itemId),
          or(
            eq(word_batch_items.status, 'queued'),
            and(
              eq(word_batch_items.status, 'running'),
              lt(word_batch_items.started_at, staleBefore())
            )
          )
        )
      )
      .returning()
  );
  return item ?? null;
});

/** The words accepted when nobody picks: the recommended ones (that the lesson lacks, to append). */
export const recommendedWords = (
  proposal: ProposeLessonWordsOutput,
  mode: WordBatchApplyMode
): WordBatchAcceptWord[] =>
  proposal.words
    .filter((word) => word.recommended && (mode === 'replace' || !word.already_in_lesson))
    .map(({ word, text_en, is_letter_plaque }) => ({ word, text_en, is_letter_plaque }));

/** A new message per run: a re-run adds a turn to the chat instead of replacing its history. */
function runMessage(batch: Batch, item: Item, lesson: FocusLessonContext) {
  const fullList = configOf(batch).apply_mode === 'replace' && lesson.existing_words.length > 0;
  const text = fullList
    ? `${batch.prompt}\n\nPropose a full new list: the words you recommend replace the ones the lesson has now, so include those worth keeping.`
    : batch.prompt;
  return {
    id: `word-batch-item-${item.id}-${Date.now()}`,
    role: 'user' as const,
    parts: [{ type: 'text', text }] satisfies AgentUIMessage['parts']
  };
}

/** The hook's proposal for the lesson, if it has a usable one; a failing hook leaves it to the agent. */
const askDeterministic = (
  hooks: WordBatchHooks,
  lesson: FocusLessonContext,
  wordConfig: WordBatchConfig
) => {
  const { deterministicProposal } = hooks;
  if (!deterministicProposal) return Effect.succeed(null);
  return Effect.tryPromise(() => deterministicProposal(lesson, wordConfig)).pipe(
    Effect.map((made) =>
      made?.proposal.ok && made.proposal.lesson_id === lesson.id && made.proposal.words.length > 0
        ? made
        : null
    ),
    Effect.catch((error) =>
      reportSwallowedEffect(error, 'word_batch.deterministic', { lesson_id: lesson.id }).pipe(
        Effect.as(null)
      )
    )
  );
};

/** One agent turn in the item's focused chat, and what came of it. */
const runAgent = Effect.fn('word_batches.run_agent')(function* (
  batch: Batch,
  item: Item,
  lesson: FocusLessonContext
) {
  // a batch started on a model since removed runs on the Word Creator's default
  const model = coerceAgentModelId(batch.model, AGENT_KIND_META.word_creator.defaultModel);
  let chatId = item.chat_id;
  if (!chatId) {
    const chat = yield* createLessonChat({
      lesson,
      model,
      userId: batch.user_id,
      title: `Batch: ${lesson.text}`
    });
    chatId = chat.id;
    yield* updateItem(item.id, { chat_id: chatId });
  }
  const turn = yield* startAgentTurn({
    chatId,
    message: runMessage(batch, item, lesson),
    model,
    withClientStream: false,
    endAtProposal: true
  });
  const outcome = yield* awaitBatchTurn(turn.done, { batchId: batch.id, chatId });
  const messages = yield* loadAgentMessages(chatId);
  const cost = chatCost(messages);
  if (outcome.error) {
    yield* updateItem(item.id, { cost });
    return yield* Effect.fail(
      AiProviderError.make({
        operation: 'word_batch_run',
        cause: new Error(outcome.error, { cause: outcome.cause })
      })
    );
  }
  return { cost, messages, aborted: outcome.aborted };
});

const createLessonChat = (input: {
  lesson: { id: number };
  model: AgentModelId;
  userId: string;
  title: string;
}) =>
  createAgentChat({
    id: crypto.randomUUID(),
    model: input.model,
    agent_kind: 'word_creator',
    user_id: input.userId,
    focus_lesson_id: input.lesson.id,
    title: input.title
  });

type AutoAcceptOutcome =
  | { status: 'proposed' }
  | { status: 'applied'; words: readonly AppliedLessonWord[] };
const STILL_PROPOSED = { status: 'proposed' as const };

/**
 * Save a finished run's recommended words. The proposal is on the board already, so whatever goes
 * wrong here (the lesson was edited meanwhile, the save failed) just leaves it there to review.
 */
const autoAccept = Effect.fn('word_batches.auto_accept')(function* (
  batch: Batch,
  itemId: number,
  proposal: ProposeLessonWordsOutput,
  hooks: WordBatchHooks
) {
  const words = recommendedWords(proposal, configOf(batch).apply_mode);
  if (!batch.auto_accept || words.length === 0) return STILL_PROPOSED;
  return yield* Effect.gen(function* () {
    // nothing is saved for a batch cancelled while this run went on
    if ((yield* findBatch(batch.id)).cancelled_at) return STILL_PROPOSED;
    // Omit `words` so `acceptWordBatchItem` uses `recommendedWords` and preserves existing meanings on Replace.
    const accepted = yield* acceptWordBatchItem({
      itemId,
      userId: batch.user_id,
      resolvePlaqueAsset: hooks.resolvePlaqueAsset
    });
    return { status: 'applied' as const, words: accepted.words };
  }).pipe(
    Effect.catch((error) =>
      (error._tag === 'ConflictError' || error._tag === 'BadRequestError'
        ? Effect.void
        : reportSwallowedEffect(error, 'word_batch.auto_accept', { item_id: itemId })
      ).pipe(Effect.as(STILL_PROPOSED))
    )
  );
});

/**
 * Have pictures made for a run's words: those just saved to the lesson, or those of the proposal
 * now waiting for a review. The proposal is safe already, so a failure here never costs it.
 */
const queueRunImages = Effect.fn('word_batches.queue_images')(function* (
  batch: Batch,
  item: Pick<Item, 'id' | 'text_lesson_id'>,
  found: { proposal: ProposeLessonWordsOutput; toolCallId: string },
  outcome: AutoAcceptOutcome
) {
  const config = configOf(batch);
  if (config.image_mode !== 'on_proposal') return;
  yield* (
    outcome.status === 'applied'
      ? queueAcceptedWordImages({
          item,
          ...found,
          words: outcome.words,
          transport: config.image_transport
        })
      : queueProposalImages({ batchId: batch.id, item, ...found, config })
  ).pipe(
    Effect.catch((error) =>
      reportSwallowedEffect(error, 'word_batch.queue_images', { item_id: item.id })
    )
  );
});

/**
 * One lesson's run: a proposal without an agent when the hooks have one, else one agent turn in a
 * focused chat; then its outcome saved on the item. Fails (so QStash redelivers) only when a retry
 * may help and attempts remain; otherwise the item is marked failed and the run answers done.
 */
export const runWordBatchItem = Effect.fn('word_batches.run_item')(function* (
  itemId: number,
  /** QStash will redeliver when this run fails */
  fromQstash: boolean,
  hooks: WordBatchHooks = wordBatchHooks
) {
  const item = yield* claimItem(itemId);
  if (!item) {
    const current = yield* findItem(itemId);
    // A redelivery right after a run was killed finds it "running" but not yet stale: fail so
    // QStash tries again later, once it can be claimed.
    if (fromQstash && current.status === 'running') {
      return yield* Effect.fail(
        QueueError.make({ operation: 'claim_word_batch_item', cause: new Error('Still running') })
      );
    }
    return { item_id: itemId, status: 'skipped' as const };
  }
  const finish = (status: BatchItemStatus, set: Partial<typeof word_batch_items.$inferInsert>) =>
    updateItem(item.id, { status, finished_at: new Date(), ...set }).pipe(
      Effect.as({ item_id: item.id, status })
    );

  return yield* Effect.gen(function* () {
    const batch = yield* findBatch(item.batch_id);
    if (batch.cancelled_at) return yield* finish('cancelled', { error: 'The batch was cancelled' });
    if (
      batch.budget_usd !== null &&
      (yield* wordBatchSpent(batch.id, item.id)) >= batch.budget_usd
    ) {
      return yield* finish('cancelled', { error: 'The batch reached its budget' });
    }
    const lesson = yield* loadFocusLesson(item.text_lesson_id);

    // an item with a chat already went to the agent
    const made =
      item.chat_id === null ? yield* askDeterministic(hooks, lesson, configOf(batch)) : null;
    const propose = Effect.fn('word_batches.settle_run')(function* (
      found: { proposal: ProposeLessonWordsOutput; toolCallId: string },
      cost: number
    ) {
      const proposed = yield* finish('proposed', {
        cost,
        proposal: found.proposal,
        tool_call_id: found.toolCallId,
        based_on_revision: lesson.revision
      });
      const outcome = yield* autoAccept(batch, item.id, found.proposal, hooks);
      yield* queueRunImages(batch, item, found, outcome);
      return { ...proposed, status: outcome.status };
    });
    if (made) return yield* propose(made, 0);

    const { cost, messages, aborted } = yield* runAgent(batch, item, lesson);
    if (aborted) return yield* finish('cancelled', { cost, error: 'Stopped' });
    const found = lastWordProposalIn(messages);
    if (!found) return yield* finish('no_proposal', { cost, error: lastWords(messages) });
    if (found.proposal.words.length === 0) {
      // the agent's answer is that there is no word: nothing to review
      return yield* finish('no_proposal', {
        cost,
        error: found.proposal.no_words_reason ?? lastWords(messages)
      });
    }
    return yield* propose(found, cost);
  }).pipe(
    Effect.catch((error) => {
      const message = describeError(error);
      if (fromQstash && retryable(error) && item.attempts <= BATCH_RETRIES) {
        // Back in the queue only if still running and the batch wasn't cancelled meanwhile.
        return dbRun('word_batches.requeue_retry', (client) =>
          client
            .update(word_batch_items)
            .set({ status: 'queued', error: message })
            .where(
              and(
                eq(word_batch_items.id, item.id),
                eq(word_batch_items.status, 'running'),
                sql`exists (select 1 from ${agent_batches} where ${agent_batches.id} = ${word_batch_items.batch_id} and ${agent_batches.cancelled_at} is null)`
              )
            )
        ).pipe(Effect.andThen(Effect.fail(error)));
      }
      // answered as done, so no boundary reports it
      return reportSwallowedEffect(error, 'word_batch.item', {
        batch_id: item.batch_id,
        item_id: item.id
      }).pipe(Effect.andThen(finish('failed', { error: message })));
    })
  );
});

/** QStash gave up on a delivery (retries used up, or the function kept dying). */
export const markWordItemUndeliverable = Effect.fn('word_batches.mark_undeliverable')(function* (
  itemId: number,
  reason: string
) {
  yield* dbRun('word_batches.mark_undeliverable', (client) =>
    client
      .update(word_batch_items)
      .set({ status: 'failed', error: reason, finished_at: new Date() })
      .where(
        and(
          eq(word_batch_items.id, itemId),
          or(
            eq(word_batch_items.status, 'queued'),
            // a live run finishes on its own; a dead one shows as stuck once stale
            and(
              eq(word_batch_items.status, 'running'),
              lt(word_batch_items.started_at, staleBefore())
            )
          )
        )
      )
  );
});

// ---------------------------------------------------------------- review

export type AcceptWordBatchItemInput = {
  itemId: number;
  userId: string;
  /** The words the admin picked, in order; the recommended ones when left out */
  words?: readonly WordBatchAcceptWord[];
  /** Left out: as the batch was set up */
  mode?: WordBatchApplyMode;
  reuseCrossLessonMedia?: boolean;
  /** Save although the lesson was edited since the run */
  forceOverrideRevision?: boolean;
  /** Latest `text_lessons.revision` the admin reviewed; checked under the lock even when forcing */
  expectedRevision?: number;
  /** Refused when the item holds another proposal by now (a steered run replaced it) */
  expectedToolCallId?: string | null;
  resolvePlaqueAsset?: ResolvePlaqueAsset;
};

/** Why the item cannot be accepted as it is now, if it cannot. */
function acceptRefusal(
  item: Pick<Item, 'status' | 'tool_call_id' | 'based_on_revision'>,
  lesson: { text: string; revision: number },
  expected: { toolCallId: string | null; force: boolean; revision?: number }
): BadRequestError | ConflictError | null {
  if (item.status !== 'proposed')
    return BadRequestError.make({ message: 'Nothing to accept here' });
  if (item.tool_call_id !== expected.toolCallId) {
    return ConflictError.make({
      message: 'A newer proposal just arrived. Look at it, then accept.'
    });
  }
  if (expected.revision !== undefined && expected.revision !== lesson.revision) {
    return ConflictError.make({
      message: `The words of ${lesson.text} were edited again just now. Compare once more, then accept.`
    });
  }
  if (!expected.force && item.based_on_revision !== lesson.revision) {
    return ConflictError.make({
      message: `The words of ${lesson.text} were edited since this run. Compare before applying.`
    });
  }
  return null;
}

const PLAQUE_WORD_SUFFIX = '-कारः';

/** The words as they are saved, letter plaques with their picture. */
const wordsWithPlaques = Effect.fn('word_batches.resolve_plaques')(function* (
  picked: readonly WordBatchAcceptWord[],
  akshara: string,
  resolve: ResolvePlaqueAsset | undefined
) {
  const words = yield* prepareLessonWords(picked);
  return yield* Effect.forEach(words, (word, index) =>
    resolve && picked[index]?.is_letter_plaque && word.word.endsWith(PLAQUE_WORD_SUFFIX)
      ? resolve({ ...word, akshara }).pipe(
          Effect.map((asset): NewLessonWord => ({ ...word, image_id: asset?.id ?? null }))
        )
      : Effect.succeed<NewLessonWord>(word)
  );
});

/**
 * Save an item's words to its lesson and settle the board, all in one transaction: the lesson's
 * words and revision, the chat's link, this item with the pictures made for it, and the lesson's
 * other waiting proposals. Refused when the lesson was edited since the run, unless forced.
 */
export const acceptWordBatchItem = Effect.fn('word_batches.accept')(function* (
  input: AcceptWordBatchItemInput
) {
  const [row] = yield* dbRun('word_batches.accept_item', (client) =>
    client
      .select({
        text_lesson_id: word_batch_items.text_lesson_id,
        status: word_batch_items.status,
        tool_call_id: word_batch_items.tool_call_id,
        based_on_revision: word_batch_items.based_on_revision,
        proposal: word_batch_items.proposal,
        word_config: agent_batches.word_config,
        lesson_text: text_lessons.text,
        lesson_revision: text_lessons.revision
      })
      .from(word_batch_items)
      .innerJoin(agent_batches, eq(agent_batches.id, word_batch_items.batch_id))
      .innerJoin(text_lessons, eq(text_lessons.id, word_batch_items.text_lesson_id))
      .where(eq(word_batch_items.id, input.itemId))
      .limit(1)
  );
  if (!row) return yield* Effect.fail(itemMissing());
  if (!row.proposal) {
    return yield* Effect.fail(BadRequestError.make({ message: 'Nothing to accept here' }));
  }
  const lessonId = row.text_lesson_id;
  const config = configOf(row);
  const mode = input.mode ?? config.apply_mode;
  const expected = {
    toolCallId:
      input.expectedToolCallId === undefined ? row.tool_call_id : input.expectedToolCallId,
    force: input.forceOverrideRevision ?? false,
    revision: input.expectedRevision
  };
  // the same check as under the lock below, before any plaque is drawn for nothing
  const refused = acceptRefusal(
    row,
    { text: row.lesson_text, revision: row.lesson_revision },
    expected
  );
  if (refused) return yield* Effect.fail(refused);

  // pictures first: no lock is held while they are drawn and uploaded
  const picks = input.words ?? recommendedWords(row.proposal, mode);
  const words = yield* wordsWithPlaques(
    picks,
    row.lesson_text,
    input.resolvePlaqueAsset ?? wordBatchHooks.resolvePlaqueAsset
  );

  const outcome = yield* dbTransaction('word_batches.accept', async (tx) => {
    const lesson = await lockLesson(tx, lessonId);
    const [item] = await tx
      .select({
        status: word_batch_items.status,
        tool_call_id: word_batch_items.tool_call_id,
        based_on_revision: word_batch_items.based_on_revision,
        chat_id: word_batch_items.chat_id
      })
      .from(word_batch_items)
      .where(eq(word_batch_items.id, input.itemId))
      .for('update');
    if (!lesson || !item) return { ok: false as const, error: itemMissing() };
    const error = acceptRefusal(
      item,
      { text: row.lesson_text, revision: lesson.revision },
      expected
    );
    if (error) return { ok: false as const, error };
    const jobs = await lockCoupledJobs(tx, [input.itemId]);
    const images = pickReadyImages(jobs, words, picks, item.tool_call_id);
    const saved = await saveWordsToLockedLesson(tx, lesson, {
      words: words.map((word, index) => ({
        ...word,
        image_id: images[index]?.assetId ?? word.image_id
      })),
      mode,
      reuseCrossLessonMedia: input.reuseCrossLessonMedia ?? config.reuse_cross_lesson_media,
      // Bulk & auto-accept don't send explicit edits: keep existing hand-written meanings on Replace.
      preserveExistingMeanings: input.words === undefined,
      chatId: item.chat_id ?? undefined,
      userId: input.userId,
      batchItemId: input.itemId
    });
    if (!saved.ok) return saved;
    const coupled = await settleCoupledJobs(tx, {
      jobs,
      accepted: words.map((word, index) => ({
        word,
        pick: picks[index] ?? {},
        image: images[index] ?? null
      })),
      saved: saved.result.words,
      toolCallId: item.tool_call_id,
      userId: input.userId
    });
    return { ok: true as const, result: { ...saved.result, words: coupled.words }, coupled };
  });
  if (!outcome.ok) return yield* Effect.fail(outcome.error);
  yield* refreshLessonCache(lessonId);
  yield* discardImageAssets(outcome.coupled.discardAssetIds);
  return {
    item_id: input.itemId,
    ...outcome.result,
    /** Pictures made for the words: saved with them, and still being made for them */
    attached_images: outcome.coupled.attached,
    pending_images: outcome.coupled.pending
  };
});

type NotAccepted = { item_id: number; reason: string };

/**
 * Accept the recommended words of several items, one after the other. An item that cannot be
 * accepted is reported and never stops the rest.
 */
export const bulkAcceptWordBatchItems = Effect.fn('word_batches.bulk_accept')(function* (input: {
  batchId: number;
  /** Every item waiting for review when left out */
  itemIds?: readonly number[];
  /** Optional per-item proposal ids the board rendered; a steered replacement becomes a conflict */
  items?: readonly { item_id: number; expected_tool_call_id: string | null }[];
  userId: string;
  resolvePlaqueAsset?: ResolvePlaqueAsset;
}) {
  yield* findBatch(input.batchId);
  const expectedByItem = new Map<number, string | null>(
    (input.items ?? []).map(({ item_id, expected_tool_call_id }) => [
      item_id,
      expected_tool_call_id
    ])
  );
  const requestedIds = input.items ? input.items.map(({ item_id }) => item_id) : input.itemIds;
  const rows = yield* dbRun('word_batches.bulk_items', (client) =>
    client
      .select({ id: word_batch_items.id })
      .from(word_batch_items)
      .where(
        and(
          eq(word_batch_items.batch_id, input.batchId),
          requestedIds
            ? inArray(word_batch_items.id, [...requestedIds])
            : eq(word_batch_items.status, 'proposed')
        )
      )
      .orderBy(asc(word_batch_items.id))
  );
  const found = new Set(rows.map(({ id }) => id));
  const accepted: { item_id: number; lesson_id: number; revision: number; added_count: number }[] =
    [];
  const conflicts: NotAccepted[] = [];
  const skipped: NotAccepted[] = [...new Set(requestedIds ?? [])]
    .filter((id) => !found.has(id))
    .map((id) => ({ item_id: id, reason: 'Not an item of this batch' }));
  for (const { id } of rows) {
    yield* acceptWordBatchItem({
      itemId: id,
      userId: input.userId,
      expectedToolCallId: expectedByItem.has(id) ? expectedByItem.get(id) : undefined,
      resolvePlaqueAsset: input.resolvePlaqueAsset
    }).pipe(
      Effect.map(({ item_id, lesson_id, revision, added_count }) => {
        accepted.push({ item_id, lesson_id, revision, added_count });
      }),
      Effect.catch((error) => {
        const reason = describeError(error);
        if (error._tag === 'ConflictError') conflicts.push({ item_id: id, reason });
        else skipped.push({ item_id: id, reason });
        return retryable(error)
          ? reportSwallowedEffect(error, 'word_batch.bulk_accept', { item_id: id })
          : Effect.void;
      })
    );
  }
  return { accepted, skipped, conflicts };
});

/** Keep the proposal (in the item and its chat) without saving it; the pictures made for it go. */
export const rejectWordBatchItem = Effect.fn('word_batches.reject')(function* (input: {
  itemId: number;
  userId: string;
}) {
  const discardAssetIds = yield* dbTransaction('word_batches.reject', async (tx) => {
    const [rejected] = await tx
      .update(word_batch_items)
      .set({ status: 'rejected', reviewed_by: input.userId, reviewed_at: new Date() })
      .where(and(eq(word_batch_items.id, input.itemId), eq(word_batch_items.status, 'proposed')))
      .returning({ id: word_batch_items.id });
    if (!rejected) return null;
    return await rejectCoupledJobs(tx, { itemIds: [rejected.id], userId: input.userId });
  });
  if (!discardAssetIds) {
    yield* findItem(input.itemId);
    return yield* Effect.fail(BadRequestError.make({ message: 'Nothing to reject here' }));
  }
  yield* discardImageAssets(discardAssetIds);
  return { rejected: true as const };
});

/**
 * A rejected or superseded proposal back on the board. It now counts as made for the lesson as it
 * is saved now, so it can be accepted again.
 */
export const restoreWordBatchItem = Effect.fn('word_batches.restore')(function* (input: {
  itemId: number;
}) {
  const [restored] = yield* dbRun('word_batches.restore', (client) =>
    client
      .update(word_batch_items)
      .set({
        status: 'proposed',
        reviewed_by: null,
        reviewed_at: null,
        based_on_revision: sql`(
          select ${text_lessons.revision} from ${text_lessons}
          where ${text_lessons.id} = ${word_batch_items.text_lesson_id}
        )`
      })
      .where(
        and(
          eq(word_batch_items.id, input.itemId),
          inArray(word_batch_items.status, ['rejected', 'superseded']),
          sql`${word_batch_items.proposal} is not null`
        )
      )
      .returning({ batch_id: word_batch_items.batch_id })
  );
  if (!restored) {
    yield* findItem(input.itemId);
    return yield* Effect.fail(
      BadRequestError.make({ message: 'Only a rejected or superseded proposal can go back' })
    );
  }
  return { restored: true as const, batch_id: restored.batch_id };
});

// ---------------------------------------------------------------- steering

/** The proposal under review, for a chat that did not make it. */
const describeProposal = (proposal: ProposeLessonWordsOutput) =>
  [
    'The proposal under review:',
    ...proposal.words.map(
      ({ word, text_en, recommended }) =>
        `- ${word} = ${text_en}${recommended ? ' (recommended)' : ''}`
    )
  ].join('\n');

/**
 * Get an item's chat ready for a note from the review dialog. An item without one (its proposal
 * was made without an agent, or the chat was deleted) gets a new focused chat, told what was
 * proposed. When the agent proposes again, the item follows (`followNewWordChatProposal`).
 */
export const prepareSteerWordBatchItem = Effect.fn('word_batches.prepare_steer')(function* (input: {
  itemId: number;
  text: string;
  model?: AgentModelId;
  userId: string;
}) {
  const text = input.text.trim();
  if (!text) return yield* Effect.fail(BadRequestError.make({ message: 'Nothing to send' }));
  const item = yield* findItem(input.itemId);
  if (ACTIVE_ITEM_STATUSES.some((status) => status === item.status)) {
    return yield* Effect.fail(
      ConflictError.make({
        message: 'This lesson is still queued or running in the batch. Wait for it to finish.'
      })
    );
  }
  const chat = item.chat_id ? yield* findAgentChat(item.chat_id) : null;
  if (chat && isChatStreaming(chat)) {
    return yield* Effect.fail(
      ConflictError.make({
        message: 'This chat is already replying. Wait for it to finish or stop it in the chat.'
      })
    );
  }
  const { defaultModel } = AGENT_KIND_META.word_creator;
  let model = input.model ?? (chat ? coerceAgentModelId(chat.model, defaultModel) : undefined);
  let chatId = chat?.id;
  let note = text;
  if (!chatId) {
    const batch = yield* findBatch(item.batch_id);
    model ??= coerceAgentModelId(batch.model, defaultModel);
    const [lesson] = yield* dbRun('word_batches.steer_lesson', (client) =>
      client
        .select({ id: text_lessons.id, text: text_lessons.text })
        .from(text_lessons)
        .where(eq(text_lessons.id, item.text_lesson_id))
        .limit(1)
    );
    if (!lesson) return yield* Effect.fail(itemMissing());
    const created = yield* createLessonChat({
      lesson,
      model,
      userId: input.userId,
      title: `Batch: ${lesson.text}`
    });
    chatId = created.id;
    const newChatId = chatId;
    const [linked] = yield* dbRun('word_batches.steer_link', (client) =>
      client
        .update(word_batch_items)
        .set({ chat_id: newChatId })
        // another admin may have steered it, or run it again, just now
        .where(
          and(
            eq(word_batch_items.id, item.id),
            sql`${word_batch_items.chat_id} is null`,
            eq(word_batch_items.status, item.status)
          )
        )
        .returning({ id: word_batch_items.id })
    );
    if (!linked) {
      yield* dbRun('word_batches.steer_drop_chat', (client) =>
        client.delete(agent_chats).where(eq(agent_chats.id, newChatId))
      );
      return yield* Effect.fail(
        ConflictError.make({ message: 'This item changed meanwhile. Reload the batch.' })
      );
    }
    if (item.proposal) note = `${describeProposal(item.proposal)}\n\n${text}`;
  }
  return {
    chatId,
    model: model ?? defaultModel,
    message: {
      id: crypto.randomUUID(),
      role: 'user' as const,
      parts: [{ type: 'text', text: note }] satisfies AgentUIMessage['parts']
    }
  };
});

// ---------------------------------------------------------------- control

export const renameWordBatch = Effect.fn('word_batches.rename')(function* (input: {
  batchId: number;
  title: string;
}) {
  const [updated] = yield* dbRun('word_batches.rename', (client) =>
    client
      .update(agent_batches)
      .set({ title: input.title })
      .where(and(eq(agent_batches.id, input.batchId), eq(agent_batches.kind, 'word')))
      .returning({ id: agent_batches.id, title: agent_batches.title })
  );
  if (!updated) return yield* Effect.fail(batchMissing());
  return updated;
});

export const cancelWordBatch = Effect.fn('word_batches.cancel')(function* (batchId: number) {
  const batch = yield* findBatch(batchId);
  const running = yield* dbTransaction('word_batches.cancel', async (tx) => {
    if (!batch.cancelled_at) {
      await tx
        .update(agent_batches)
        .set({ cancelled_at: new Date() })
        .where(eq(agent_batches.id, batchId));
    }
    // Always sweep queued items (even on a repeat cancel) in case a retry raced the first cancel.
    await tx
      .update(word_batch_items)
      .set({ status: 'cancelled', error: 'The batch was cancelled', finished_at: new Date() })
      .where(and(eq(word_batch_items.batch_id, batchId), eq(word_batch_items.status, 'queued')));
    await cancelUnsentCoupledJobs(tx, batchId);
    return await tx
      .select({ chat_id: word_batch_items.chat_id })
      .from(word_batch_items)
      .where(and(eq(word_batch_items.batch_id, batchId), eq(word_batch_items.status, 'running')));
  });
  yield* Effect.forEach(
    running.flatMap(({ chat_id }) => chat_id ?? []),
    (chatId) => requestChatStop(chatId),
    { concurrency: 8, discard: true }
  );
  const qstash = yield* QStashPublisher;
  // undelivered messages would only find cancelled items; dropping them saves the quota
  if (qstash.enabled) yield* Effect.ignore(qstash.cancelWordBatch(batchId));
  return { cancelled: true as const };
});

/** Delete a settled batch with its items and their run chats (applied words stay). */
export const deleteWordBatch = Effect.fn('word_batches.delete')(function* (batchId: number) {
  const batch = yield* findBatch(batchId);
  const outcome = yield* dbTransaction('word_batches.delete', async (tx) => {
    // locked, so no re-run queues an item in between
    const items = await tx
      .select({
        status: word_batch_items.status,
        chat_id: word_batch_items.chat_id,
        id: word_batch_items.id
      })
      .from(word_batch_items)
      .where(eq(word_batch_items.batch_id, batchId))
      .for('update');
    if (items.some(({ status }) => status === 'queued' || status === 'running')) {
      return { ok: false as const };
    }
    const chatIds = items.flatMap(({ chat_id }) => chat_id ?? []);
    // images attached in the chats, read while their messages are still there
    const imageKeys =
      chatIds.length === 0
        ? []
        : await selectImageKeys(tx, inArray(agent_messages.chat_id, chatIds));
    const discardAssetIds = await dropCoupledJobs(tx, {
      itemIds: items.map(({ id }) => id),
      userId: batch.user_id
    });
    await tx.delete(agent_batches).where(eq(agent_batches.id, batchId));
    if (chatIds.length > 0) await tx.delete(agent_chats).where(inArray(agent_chats.id, chatIds));
    return { ok: true as const, imageKeys, discardAssetIds };
  });
  if (!outcome.ok) {
    return yield* Effect.fail(
      BadRequestError.make({ message: 'Cancel the batch before deleting it' })
    );
  }
  yield* deleteImagesQuietly(outcome.imageKeys);
  yield* discardImageAssets(outcome.discardAssetIds);
  return { deleted: true as const };
});

/** Run these items again (failed, without a proposal, cancelled, or stuck) in their chats. */
export const rerunWordBatchItems = Effect.fn('word_batches.rerun')(function* (input: {
  batchId: number;
  /** Every re-runnable item of the batch when omitted */
  itemIds?: readonly number[];
}) {
  const batch = yield* findBatch(input.batchId);
  const stale = staleBefore();
  const requeued = yield* dbTransaction('word_batches.requeue', async (tx) => {
    const rows = await tx
      .update(word_batch_items)
      // a fresh cycle: its own QStash retries
      .set({ status: 'queued', error: null, finished_at: null, attempts: 0 })
      .where(
        and(
          eq(word_batch_items.batch_id, batch.id),
          input.itemIds ? inArray(word_batch_items.id, [...input.itemIds]) : undefined,
          or(
            inArray(word_batch_items.status, ['failed', 'no_proposal', 'cancelled']),
            and(eq(word_batch_items.status, 'running'), lt(word_batch_items.started_at, stale)),
            // queued long ago and never run: its message was lost
            and(
              eq(word_batch_items.status, 'queued'),
              sql`coalesce(${word_batch_items.started_at}, ${word_batch_items.created_at}) < ${stale.toISOString()}`
            )
          )
        )
      )
      .returning({ id: word_batch_items.id });
    if (rows.length > 0 && batch.cancelled_at) {
      await tx
        .update(agent_batches)
        .set({ cancelled_at: null })
        .where(eq(agent_batches.id, batch.id));
    }
    return rows;
  });
  yield* dispatchItems(
    batch,
    requeued.map(({ id }) => id)
  );
  return { requeued: requeued.length };
});

// ---------------------------------------------------------------- monitoring

const countsSelect = batchItemCounts(word_batch_items);

const existingWordCount = sql<number>`(
  select count(*) from ${text_lesson_words}
  where ${text_lesson_words.text_lesson_id} = ${text_lessons.id}
)`.mapWith(Number);

/** Lessons as the site lists them: by category, then their place in it. */
const lessonOrder = [
  sql`${lesson_categories.order} ASC NULLS LAST`,
  sql`${text_lessons.order} ASC NULLS LAST`,
  asc(text_lessons.id)
];

function groupBy<K, T>(rows: readonly T[], keyOf: (row: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

/** Every word batch, newest first, with its progress and the lessons it runs for. */
export const listWordBatches = Effect.fn('word_batches.list')(function* () {
  const rows = yield* dbRun('word_batches.list', (client) =>
    client
      .select({
        id: agent_batches.id,
        title: agent_batches.title,
        user_id: agent_batches.user_id,
        model: agent_batches.model,
        parallelism: agent_batches.parallelism,
        budget_usd: agent_batches.budget_usd,
        auto_accept: agent_batches.auto_accept,
        word_config: agent_batches.word_config,
        cancelled_at: agent_batches.cancelled_at,
        created_at: agent_batches.created_at,
        ...countsSelect
      })
      .from(agent_batches)
      .leftJoin(word_batch_items, eq(word_batch_items.batch_id, agent_batches.id))
      .where(eq(agent_batches.kind, 'word'))
      .groupBy(agent_batches.id)
      .orderBy(desc(agent_batches.created_at))
      .limit(100)
  );
  const batchIds = rows.map(({ id }) => id);
  const itemRows =
    batchIds.length === 0
      ? []
      : yield* dbRun('word_batches.list_items', (client) =>
          client
            .select({
              batch_id: word_batch_items.batch_id,
              id: word_batch_items.id,
              text_lesson_id: word_batch_items.text_lesson_id,
              status: word_batch_items.status,
              text: text_lessons.text,
              text_key: text_lessons.text_key
            })
            .from(word_batch_items)
            .innerJoin(text_lessons, eq(text_lessons.id, word_batch_items.text_lesson_id))
            .where(inArray(word_batch_items.batch_id, batchIds))
            .orderBy(asc(word_batch_items.id))
        );
  const imagesOf = yield* coupledImageSummaries(batchIds);
  const itemsByBatch = groupBy(itemRows, ({ batch_id }) => batch_id);
  const names = yield* userNames([...new Set(rows.map(({ user_id }) => user_id))]);
  return rows.map((row) => {
    const items = (itemsByBatch.get(row.id) ?? []).map(({ batch_id: _batch, ...item }) => ({
      ...item,
      image_summary: imagesOf(item.id)
    }));
    return {
      ...row,
      word_config: configOf(row),
      user_name: names.get(row.user_id) ?? null,
      /** Pictures made for the proposed words, over all items */
      image_summary: addImageSummaries(items.map(({ image_summary }) => image_summary)),
      items
    };
  });
});

const nfc = (word: string) => word.trim().normalize('NFC');

type ProposedItem = {
  id: number;
  text_lesson_id: number;
  lesson_text: string;
  lang_id: number;
  status: BatchItemStatus;
  proposal: ProposeLessonWordsOutput;
};

/**
 * Proposals as things stand now, not as they did when each was made: whether a word is in the
 * lesson, the other lesson having it (with the media accepting would reuse), and the other lessons
 * of the batch still proposing it. Runs of a batch cannot see each other's words, so this is where
 * their collisions show.
 */
const withLiveWords = Effect.fn('word_batches.live_words')(function* (
  items: readonly ProposedItem[],
  /** Every proposal of the batch still waiting, whichever `items` are asked for */
  waiting: readonly ProposedItem[]
) {
  if (items.length === 0) return [];
  const wordsByLang = new Map<number, Set<string>>();
  for (const { lang_id, proposal } of items) {
    const words = wordsByLang.get(lang_id) ?? new Set();
    for (const { word } of proposal.words) words.add(nfc(word));
    wordsByLang.set(lang_id, words);
  }
  const [lessonWords, sameWords] = yield* Effect.all(
    [
      dbRun('word_batches.lesson_words', (client) =>
        client
          .select({
            lesson_id: text_lesson_words.text_lesson_id,
            id: text_lesson_words.id,
            word: text_lesson_words.word,
            text_en: text_lesson_words.text_en,
            image_id: text_lesson_words.image_id,
            audio_id: text_lesson_words.audio_id
          })
          .from(text_lesson_words)
          .where(
            inArray(text_lesson_words.text_lesson_id, [
              ...new Set(items.map(({ text_lesson_id }) => text_lesson_id))
            ])
          )
          .orderBy(asc(text_lesson_words.order), asc(text_lesson_words.id))
      ),
      Effect.forEach([...wordsByLang], ([langId, words]) =>
        words.size === 0
          ? Effect.succeed([])
          : dbRun('word_batches.same_words', (client) =>
              selectCrossLessonWords(client, { langId, words: [...words] })
            ).pipe(Effect.map((rows) => rows.map((row) => ({ ...row, lang_id: langId }))))
      ).pipe(Effect.map((rows) => rows.flat()))
    ],
    { concurrency: 'unbounded' }
  );
  const wordKey = (langId: number, word: string) => `${langId}:${nfc(word)}`;
  const wordsByLesson = groupBy(lessonWords, ({ lesson_id }) => lesson_id);
  const sameByWord = groupBy(sameWords, ({ lang_id, word }) => wordKey(lang_id, word));
  const proposedBy = groupBy(
    waiting.flatMap(({ id, text_lesson_id, lesson_text, lang_id, proposal }) =>
      proposal.words.map(({ word, recommended }) => ({
        key: wordKey(lang_id, word),
        item: { item_id: id, lesson_id: text_lesson_id, lesson_text, recommended }
      }))
    ),
    ({ key }) => key
  );
  return items.map(({ id, text_lesson_id, lang_id, proposal }) => {
    const existing_words = (wordsByLesson.get(text_lesson_id) ?? []).map(
      ({ lesson_id: _lesson, ...word }) => word
    );
    const inLesson = new Set(existing_words.map(({ word }) => nfc(word)));
    return {
      id,
      existing_words,
      proposal: {
        ...proposal,
        words: proposal.words.map((word) => {
          const key = wordKey(lang_id, word.word);
          const elsewhere = (sameByWord.get(key) ?? []).filter(
            ({ lesson_id }) => lesson_id !== text_lesson_id
          );
          return {
            ...word,
            already_in_lesson: inLesson.has(nfc(word.word)),
            cross_lesson_match: crossLessonMatch(elsewhere, word),
            /** Other items of the batch, still to review, proposing the same word */
            also_proposed_in: (proposedBy.get(key) ?? []).flatMap(({ item }) =>
              item.item_id === id ? [] : [item]
            )
          };
        })
      }
    };
  });
});

const selectProposals = Effect.fn('word_batches.select_proposals')(function* (batchId: number) {
  const rows = yield* dbRun('word_batches.proposals', (client) =>
    client
      .select({
        id: word_batch_items.id,
        text_lesson_id: word_batch_items.text_lesson_id,
        lesson_text: text_lessons.text,
        lang_id: text_lessons.lang_id,
        base_word_script_id: text_lessons.base_word_script_id,
        status: word_batch_items.status,
        chat_id: word_batch_items.chat_id,
        tool_call_id: word_batch_items.tool_call_id,
        cost: word_batch_items.cost,
        based_on_revision: word_batch_items.based_on_revision,
        /** The lesson's revision now; accepting is refused when it is not `based_on_revision` */
        current_revision: text_lessons.revision,
        category_id: text_lessons.category_id,
        category: lesson_categories.name,
        /** The run's chat is replying (the admin steered it): a newer proposal is on its way */
        replying: sql<boolean>`coalesce(${liveStreaming}, false)`.mapWith(Boolean),
        proposal: word_batch_items.proposal
      })
      .from(word_batch_items)
      .innerJoin(text_lessons, eq(text_lessons.id, word_batch_items.text_lesson_id))
      .leftJoin(lesson_categories, eq(lesson_categories.id, text_lessons.category_id))
      .leftJoin(agent_chats, eq(agent_chats.id, word_batch_items.chat_id))
      .where(
        and(eq(word_batch_items.batch_id, batchId), sql`${word_batch_items.proposal} is not null`)
      )
      .orderBy(...lessonOrder)
  );
  return rows.flatMap(({ proposal, ...row }) => (proposal ? [{ ...row, proposal }] : []));
});

/**
 * Proposals of a batch with what each lesson has now, in lesson order: those waiting for review, or
 * the items asked for (whatever their status).
 */
export const listWordBatchProposals = Effect.fn('word_batches.list_proposals')(function* (input: {
  batchId: number;
  itemIds?: readonly number[];
}) {
  const all = yield* selectProposals(input.batchId);
  const waiting = all.filter(({ status }) => status === 'proposed');
  const wanted = input.itemIds ? new Set(input.itemIds) : null;
  const items = wanted ? all.filter(({ id }) => wanted.has(id)) : waiting;
  const live = new Map((yield* withLiveWords(items, waiting)).map((item) => [item.id, item]));
  const imagesOf = yield* coupledImagesOf(items.map(({ id }) => id));
  return items.flatMap((item) => {
    const words = live.get(item.id);
    if (!words) return [];
    return [
      {
        ...item,
        proposal: words.proposal,
        existing_words: words.existing_words,
        /** Pictures made for the item's words, newest first: a word may have several */
        coupled_images: imagesOf(item.id)
      }
    ];
  });
});

/**
 * A batch with every item's state and proposal (as things stand now), in lesson order. Runs
 * "running" past the longest function life are flagged `stuck`.
 */
export const getWordBatch = Effect.fn('word_batches.get')(function* (
  batchId: number,
  /** Off to poll the progress of a running batch without its proposals */
  { includeProposals = true }: { includeProposals?: boolean } = {}
) {
  const batch = yield* findBatch(batchId);
  const [countRows, items, proposals] = yield* Effect.all(
    [
      dbRun('word_batches.counts', (client) =>
        client
          .select(countsSelect)
          .from(word_batch_items)
          .where(eq(word_batch_items.batch_id, batchId))
      ),
      dbRun('word_batches.items', (client) =>
        client
          .select({
            id: word_batch_items.id,
            text_lesson_id: word_batch_items.text_lesson_id,
            text: text_lessons.text,
            text_key: text_lessons.text_key,
            lang_id: text_lessons.lang_id,
            base_word_script_id: text_lessons.base_word_script_id,
            category_id: text_lessons.category_id,
            category: lesson_categories.name,
            status: word_batch_items.status,
            chat_id: word_batch_items.chat_id,
            tool_call_id: word_batch_items.tool_call_id,
            chat_streaming: sql<boolean>`coalesce(${liveStreaming}, false)`.mapWith(Boolean),
            cost: word_batch_items.cost,
            error: word_batch_items.error,
            attempts: word_batch_items.attempts,
            qstash_message_id: word_batch_items.qstash_message_id,
            based_on_revision: word_batch_items.based_on_revision,
            applied_revision: word_batch_items.applied_revision,
            applied_word_ids: word_batch_items.applied_word_ids,
            /** The lesson's revision now; accepting is refused when it is not `based_on_revision` */
            current_revision: text_lessons.revision,
            existing_word_count: existingWordCount,
            started_at: word_batch_items.started_at,
            finished_at: word_batch_items.finished_at,
            reviewed_at: word_batch_items.reviewed_at
          })
          .from(word_batch_items)
          .innerJoin(text_lessons, eq(text_lessons.id, word_batch_items.text_lesson_id))
          .leftJoin(lesson_categories, eq(lesson_categories.id, text_lessons.category_id))
          .leftJoin(agent_chats, eq(agent_chats.id, word_batch_items.chat_id))
          .where(eq(word_batch_items.batch_id, batchId))
          .orderBy(...lessonOrder)
      ),
      includeProposals
        ? selectProposals(batchId).pipe(
            Effect.flatMap((all) =>
              withLiveWords(
                all,
                all.filter(({ status }) => status === 'proposed')
              )
            )
          )
        : Effect.succeed([])
    ],
    { concurrency: 'unbounded' }
  );
  const names = yield* userNames([batch.user_id]);
  const imagesOf = yield* coupledImageSummaries([batchId]);
  const imageSummary = addImageSummaries(items.map(({ id }) => imagesOf(id)));
  if (imageSummary.active > 0) yield* healImageQueueInBackground();
  const proposalOf = new Map(proposals.map(({ id, proposal }) => [id, proposal]));
  const counts = countRows[0]!;
  const remaining = counts.queued + counts.running;
  const stale = staleBefore();
  return {
    batch: {
      ...batch,
      word_config: configOf(batch),
      user_name: names.get(batch.user_id) ?? null,
      /** Pictures made for the proposed words, over all items */
      image_summary: imageSummary
    },
    counts,
    /** Rough seconds left: remaining runs / parallelism × mean run time */
    eta_seconds:
      remaining > 0 && counts.avg_seconds !== null
        ? Math.round((remaining / batch.parallelism) * counts.avg_seconds)
        : null,
    items: items.map((item) => ({
      ...item,
      /** The lesson was edited since the run: accept only by overriding, after a look */
      revision_conflict:
        item.status === 'proposed' && item.based_on_revision !== item.current_revision,
      stuck: item.status === 'running' && item.started_at !== null && item.started_at < stale,
      proposal: proposalOf.get(item.id) ?? null,
      image_summary: imagesOf(item.id)
    }))
  };
});

// ---------------------------------------------------------------- picker

/** Every lesson of a language with what its words have, for the Start Word Batch dialog. */
export const listWordBatchPickerLessons = Effect.fn('word_batches.picker')(function* (
  input: { langId?: number } = {}
) {
  const langId = input.langId ?? DEFAULT_GESTURE_CATEGORY_LANG_ID;
  const [lessons, openItems] = yield* Effect.all(
    [
      dbRun('word_batches.picker_lessons', (client) =>
        client
          .select({
            id: text_lessons.id,
            text: text_lessons.text,
            text_key: text_lessons.text_key,
            category_id: text_lessons.category_id,
            category_name: lesson_categories.name,
            order: text_lessons.order,
            revision: text_lessons.revision,
            word_count: count(text_lesson_words.id),
            words_with_image: count(text_lesson_words.image_id),
            words_with_audio: count(text_lesson_words.audio_id)
          })
          .from(text_lessons)
          .leftJoin(lesson_categories, eq(lesson_categories.id, text_lessons.category_id))
          .leftJoin(text_lesson_words, eq(text_lesson_words.text_lesson_id, text_lessons.id))
          .where(eq(text_lessons.lang_id, langId))
          .groupBy(text_lessons.id, lesson_categories.id)
          .orderBy(...lessonOrder)
      ),
      dbRun('word_batches.picker_open_items', (client) =>
        client
          .select({
            text_lesson_id: word_batch_items.text_lesson_id,
            id: word_batch_items.id,
            batch_id: word_batch_items.batch_id,
            batch_title: agent_batches.title,
            status: word_batch_items.status
          })
          .from(word_batch_items)
          .innerJoin(agent_batches, eq(agent_batches.id, word_batch_items.batch_id))
          .innerJoin(text_lessons, eq(text_lessons.id, word_batch_items.text_lesson_id))
          .where(
            and(
              eq(text_lessons.lang_id, langId),
              inArray(word_batch_items.status, [...ACTIVE_ITEM_STATUSES, 'proposed'])
            )
          )
          .orderBy(asc(word_batch_items.id))
      )
    ],
    { concurrency: 'unbounded' }
  );
  // the newest item wins
  const open = new Map(openItems.map(({ text_lesson_id, ...item }) => [text_lesson_id, item]));
  return lessons.map((lesson) => ({
    ...lesson,
    /** Queued, running or waiting for review in a batch already */
    active_batch_item: open.get(lesson.id) ?? null
  }));
});
