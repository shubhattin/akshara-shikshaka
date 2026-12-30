import { Effect } from 'effect';
import { reportSwallowedEffect } from '~/effect/posthog_error';
import { dispatchInstantImageJobs } from './image_instant';
import type { DispatchableImageJob } from './image_jobs';
import { flushStagedImageJobs } from './image_openai_batches';

/**
 * Send stored jobs on their way: instant ones to the queue, staged ones to OpenAI once there are
 * enough of them. The jobs are saved already and tell what went wrong themselves, so this never
 * fails. Returns the OpenAI batches sent.
 */
export const dispatchImageJobs = Effect.fn('image_jobs.dispatch')(function* (
  jobs: readonly DispatchableImageJob[],
  /** Send this image batch's staged jobs now, however few */
  { drainBatchId }: { drainBatchId?: number } = {}
) {
  const instant = jobs.filter(({ transport }) => transport === 'instant');
  yield* Effect.forEach(
    new Set(instant.map(({ batch_id }) => batch_id)),
    (batchId) =>
      dispatchInstantImageJobs(
        instant.flatMap(({ id, batch_id }) => (batch_id === batchId ? [id] : [])),
        batchId
      ),
    { discard: true }
  ).pipe(Effect.catch((error) => reportSwallowedEffect(error, 'image_jobs.dispatch_instant')));
  if (instant.length === jobs.length) return { submitted_batches: 0 };
  const { submitted_batches } = yield* flushStagedImageJobs(
    drainBatchId === undefined ? {} : { batchId: drainBatchId, drainAll: true }
  ).pipe(
    // still staged: the next flush takes them
    Effect.catch((error) =>
      reportSwallowedEffect(error, 'image_jobs.dispatch_staged').pipe(
        Effect.as({ submitted_batches: 0 })
      )
    )
  );
  return { submitted_batches };
});
