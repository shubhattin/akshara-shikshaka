import { Effect } from 'effect';
import { markItemUndeliverable } from '~/agents/server/batches';
import type { Database } from '~/effect/database';
import {
  batchItemPayloadSchema,
  decodeQstashPayload,
  failureCallbackSchema,
  type QstashPath
} from '~/effect/qstash';
import { BadRequestError, QueueError, type DatabaseError } from '~/effect/errors';
import { reportSwallowedEffect } from '~/effect/posthog_error';
import { runQstashEffect } from '~/effect/run';
import { verifyQstashRequest } from '~/lib/qstash_verify';

const decodeBase64 = (value: string | undefined) => {
  if (!value) return '';
  try {
    return Buffer.from(value, 'base64').toString('utf8');
  } catch {
    return '';
  }
};

/** Gesture batches' failure callback. */
export const handleBatchFailed = (request: Request): Promise<Response> =>
  handleFailedDelivery(request, '/api/agents/batch/failed', markItemUndeliverable);

/**
 * QStash's failure callback: a batch item's delivery used up its retries (the run kept failing
 * or its function kept dying). The item is marked failed with the last response.
 */
export async function handleFailedDelivery(
  request: Request,
  path: QstashPath,
  markUndeliverable: (
    itemId: number,
    reason: string
  ) => Effect.Effect<void, DatabaseError, Database>
): Promise<Response> {
  const verified = await verifyQstashRequest(request, path);
  if (!verified.ok) return verified.response;
  return runQstashEffect(
    Effect.gen(function* () {
      const failure = yield* decodeQstashPayload(failureCallbackSchema, verified.body);
      // the original message's body: which item it was for
      const { item_id } = yield* Effect.try({
        try: () => JSON.parse(decodeBase64(failure.sourceBody)),
        catch: () => BadRequestError.make({ message: 'Unreadable source message' })
      }).pipe(Effect.flatMap((source) => decodeQstashPayload(batchItemPayloadSchema, source)));
      const last = decodeBase64(failure.body).slice(0, 300);
      const reason = `Gave up after retries (last answer ${failure.status ?? '?'}${last ? `: ${last}` : ''})`;
      // a killed function (timeout, out of memory) reports nothing itself
      yield* reportSwallowedEffect(
        QueueError.make({ operation: 'deliver_batch_item', cause: new Error(reason) }),
        'qstash',
        { item_id }
      );
      yield* markUndeliverable(item_id, reason);
      return `Item ${item_id} marked failed`;
    }),
    { onSuccess: (message) => new Response(message, { status: 200 }) }
  );
}
