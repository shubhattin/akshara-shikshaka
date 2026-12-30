import { Effect } from 'effect';
import { runWordBatchItem } from '~/agents/server/word_batches';
import { batchItemPayloadSchema, decodeQstashPayload } from '~/effect/qstash';
import { runQstashEffect } from '~/effect/run';
import { verifyQstashRequest } from '~/lib/qstash_verify';

/** QStash delivers one word batch item here and waits for its run (like `handleBatchRun`). */
export async function handleWordBatchRun(request: Request): Promise<Response> {
  const verified = await verifyQstashRequest(request, '/api/agents/word-batch/run');
  if (!verified.ok) return verified.response;
  const retried = Number(request.headers.get('upstash-retried') ?? '0');
  return runQstashEffect(
    Effect.gen(function* () {
      const { item_id } = yield* decodeQstashPayload(batchItemPayloadSchema, verified.body);
      const result = yield* runWordBatchItem(item_id, true);
      return `Word item ${item_id}: ${result.status} (delivery ${retried + 1})`;
    }),
    { onSuccess: (message) => new Response(message, { status: 200 }) }
  );
}
