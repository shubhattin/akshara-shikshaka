import { Effect } from 'effect';
import { flushStagedImageJobs } from '~/agents/server/image_openai_batches';
import { decodeQstashPayload, imageBatchFlushPayloadSchema } from '~/effect/qstash';
import { runQstashEffect } from '~/effect/run';
import { verifyQstashRequest } from '~/lib/qstash_verify';

/** QStash has the staged image jobs sent to OpenAI here, a few minutes after they were staged. */
export async function handleImageBatchFlush(request: Request): Promise<Response> {
  const verified = await verifyQstashRequest(request, '/api/agents/image-batch/flush');
  if (!verified.ok) return verified.response;
  return runQstashEffect(
    Effect.gen(function* () {
      yield* decodeQstashPayload(imageBatchFlushPayloadSchema, verified.body);
      const sent = yield* flushStagedImageJobs({ drainAll: true });
      return `Sent ${sent.submitted_jobs} images in ${sent.submitted_batches} OpenAI batches`;
    }),
    { onSuccess: (message) => new Response(message, { status: 200 }) }
  );
}
