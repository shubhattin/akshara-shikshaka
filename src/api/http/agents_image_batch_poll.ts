import { Effect } from 'effect';
import { pollOpenAiBatch } from '~/agents/server/image_openai_batches';
import { decodeQstashPayload, imageBatchPollPayloadSchema } from '~/effect/qstash';
import { runQstashEffect } from '~/effect/run';
import { verifyQstashRequest } from '~/lib/qstash_verify';

/** QStash asks here, every so often, how one OpenAI image batch is doing. */
export async function handleImageBatchPoll(request: Request): Promise<Response> {
  const verified = await verifyQstashRequest(request, '/api/agents/image-batch/poll');
  if (!verified.ok) return verified.response;
  return runQstashEffect(
    Effect.gen(function* () {
      const { local_batch_id, poll_attempt } = yield* decodeQstashPayload(
        imageBatchPollPayloadSchema,
        verified.body
      );
      const { status, completed, failed } = yield* pollOpenAiBatch(local_batch_id, poll_attempt);
      return `OpenAI batch ${local_batch_id}: ${status}, ${completed} made, ${failed} failed (poll ${poll_attempt})`;
    }),
    { onSuccess: (message) => new Response(message, { status: 200 }) }
  );
}
