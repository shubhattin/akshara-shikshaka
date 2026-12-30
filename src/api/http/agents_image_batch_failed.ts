import { Effect } from 'effect';
import { markImageJobUndeliverable } from '~/agents/server/image_instant';
import { BadRequestError, QueueError } from '~/effect/errors';
import { reportSwallowedEffect } from '~/effect/posthog_error';
import { decodeQstashPayload, failureCallbackSchema, imageJobPayloadSchema } from '~/effect/qstash';
import { runQstashEffect } from '~/effect/run';
import { verifyQstashRequest } from '~/lib/qstash_verify';

const decodeBase64 = (value: string | undefined) =>
  value ? Buffer.from(value, 'base64').toString('utf8') : '';

/** Instant image jobs' failure callback: `handleFailedDelivery`, whose messages name an item. */
export async function handleImageBatchFailed(request: Request): Promise<Response> {
  const verified = await verifyQstashRequest(request, '/api/agents/image-batch/failed');
  if (!verified.ok) return verified.response;
  return runQstashEffect(
    Effect.gen(function* () {
      const failure = yield* decodeQstashPayload(failureCallbackSchema, verified.body);
      // the original message's body: which job it was for
      const { job_id } = yield* Effect.try({
        try: () => JSON.parse(decodeBase64(failure.sourceBody)),
        catch: () => BadRequestError.make({ message: 'Unreadable source message' })
      }).pipe(Effect.flatMap((source) => decodeQstashPayload(imageJobPayloadSchema, source)));
      const last = decodeBase64(failure.body).slice(0, 300);
      const reason = `Gave up after retries (last answer ${failure.status ?? '?'}${last ? `: ${last}` : ''})`;
      // a killed function (timeout, out of memory) reports nothing itself
      yield* reportSwallowedEffect(
        QueueError.make({ operation: 'deliver_image_job', cause: new Error(reason) }),
        'qstash',
        { job_id }
      );
      yield* markImageJobUndeliverable(job_id, reason);
      return `Image job ${job_id} marked failed`;
    }),
    { onSuccess: (message) => new Response(message, { status: 200 }) }
  );
}
