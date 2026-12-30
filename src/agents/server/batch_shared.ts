import { Effect } from 'effect';
import { eq, sql } from 'drizzle-orm';
import { agent_batches, type agent_batch_items, type word_batch_items } from '~/db/schema';
import type { AgentUIMessage } from '~/agents/ui_message';
import { dbRun } from '~/effect/database';
import type { KnownError } from '~/effect/errors';
import { appRuntime } from '~/effect/runtime';
import { resolveAuthUserNames } from '~/lib/auth_users.server';
import { requestChatStop } from './chat_store';
import type { TurnOutcome } from './run_turn';

/** What gesture batches (`./batches`) and word batches (`./word_batches`) have in common. */

const CANCEL_POLL_MS = 5_000;

/**
 * Wait for a run's reply to end and be saved. A cancel while it streams stops it (the stop of the
 * cancel itself may have landed before the reply started, when there was nothing to stop yet).
 */
export const awaitBatchTurn = (
  done: Promise<TurnOutcome>,
  { batchId, chatId }: { batchId: number; chatId: string }
) => {
  const stopIfCancelled = Effect.gen(function* () {
    const [batch] = yield* dbRun('batches.is_cancelled', (client) =>
      client
        .select({ cancelled_at: agent_batches.cancelled_at })
        .from(agent_batches)
        .where(eq(agent_batches.id, batchId))
        .limit(1)
    );
    if (batch?.cancelled_at) yield* requestChatStop(chatId);
  });
  const timer = setInterval(() => {
    void appRuntime.runPromise(stopIfCancelled).catch(() => undefined);
  }, CANCEL_POLL_MS);
  return Effect.promise(() => done).pipe(Effect.ensuring(Effect.sync(() => clearInterval(timer))));
};

/** The agent's closing text, shown when a run ends without a proposal. */
export const lastWords = (messages: readonly AgentUIMessage[]) => {
  const reply = [...messages].reverse().find((message) => message.role === 'assistant');
  const text = reply?.parts
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join(' ')
    .trim();
  return text ? text.slice(0, 600) : 'The agent ended without a reply.';
};

/** Errors a later attempt may get past (provider, network, database); not bad input. */
export const retryable = (error: KnownError) =>
  !['BadRequestError', 'NotFoundError', 'ConflictError', 'ConfigError'].includes(error._tag);

/** What the batch page shows for a failed run. */
export const describeError = (error: KnownError): string => {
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

/** Select columns counting a batch's items by status, with what they cost and how long they took. */
export const batchItemCounts = (items: typeof agent_batch_items | typeof word_batch_items) => {
  const withStatus = (status: (typeof items.$inferSelect)['status']) =>
    sql<number>`count(*) filter (where ${items.status} = ${sql.raw(`'${status}'`)})`.mapWith(
      Number
    );
  return {
    /** `count(id)`: a batch left-joined to no items has 0 */
    total: sql<number>`count(${items.id})`.mapWith(Number),
    queued: withStatus('queued'),
    running: withStatus('running'),
    proposed: withStatus('proposed'),
    no_proposal: withStatus('no_proposal'),
    failed: withStatus('failed'),
    applied: withStatus('applied'),
    rejected: withStatus('rejected'),
    superseded: withStatus('superseded'),
    cancelled: withStatus('cancelled'),
    cost: sql<number>`coalesce(sum(${items.cost}), 0)`.mapWith(Number),
    /** Mean seconds of the runs that finished */
    avg_seconds: sql<
      number | null
    >`avg(extract(epoch from (${items.finished_at} - ${items.started_at}))) filter (where ${items.finished_at} is not null and ${items.started_at} is not null)`.mapWith(
      (value) => (value === null ? null : Number(value))
    ),
    last_finished_at: sql<Date | null>`max(${items.finished_at})`.mapWith((value) =>
      value === null ? null : new Date(value)
    )
  };
};

/** Display names by user id; empty when they cannot be looked up. */
export const userNames = (ids: string[]) =>
  resolveAuthUserNames(ids).pipe(Effect.orElseSucceed(() => new Map<string, string>()));
