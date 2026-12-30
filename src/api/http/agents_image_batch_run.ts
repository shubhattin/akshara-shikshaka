import { Effect } from 'effect';
import { runInstantImageJob } from '~/agents/server/image_instant';
import { decodeQstashPayload, imageJobPayloadSchema } from '~/effect/qstash';
import { runQstashEffect } from '~/effect/run';
import { verifyQstashRequest } from '~/lib/qstash_verify';

/** QStash delivers one instant image job here and waits for its picture (like `handleBatchRun`). */
export async function handleImageBatchRun(request: Request): Promise<Response> {
  const verified = await verifyQstashRequest(request, '/api/agents/image-batch/run');
  if (!verified.ok) return verified.response;
  const retried = Number(request.headers.get('upstash-retried') ?? '0');
  return runQstashEffect(
    Effect.gen(function* () {
      const { job_id } = yield* decodeQstashPayload(imageJobPayloadSchema, verified.body);
      const result = yield* runInstantImageJob(job_id, true);
      return `Image job ${job_id}: ${result.status} (delivery ${retried + 1})`;
    }),
    { onSuccess: (message) => new Response(message, { status: 200 }) }
  );
}
