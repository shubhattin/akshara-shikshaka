import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import type { ImageTransport, WordImageJobStatus } from '~/agents/image_batch';
import { useRefreshLesson } from '../lesson_hub/use_refresh_lesson';
import {
  invalidateImageJobs,
  invalidateLessonImages,
  type ImageBatchDetail,
  type ImageJob
} from './image_batch_queries';
import { withJob } from './image_review';

type PendingAction = 'approve' | 'reject' | 'regenerate';

/** Images approved at once by "Approve all": each locks and saves its lesson. */
const APPROVE_PARALLELISM = 4;

/** Away from the review dialog's buttons, which toasts at the bottom would cover. */
const TOAST = { position: 'top-left' } as const;

const applied = (job: ImageJob): ImageJob => ({
  ...job,
  status: 'applied',
  error: null,
  error_code: null,
  reviewed_at: new Date(),
  replaced_image_id: job.current_image_id === job.image_asset_id ? null : job.current_image_id,
  replaced_image_s3_key:
    job.current_image_id === job.image_asset_id ? null : job.current_image_s3_key,
  current_image_id: job.image_asset_id,
  current_image_s3_key: job.image_s3_key
});

const rejected = (job: ImageJob): ImageJob => {
  const wasOnWord = job.status === 'applied' && job.current_image_id === job.image_asset_id;
  return {
    ...job,
    status: 'rejected',
    reviewed_at: new Date(),
    image_asset_id: null,
    image_s3_key: null,
    current_image_id: wasOnWord ? job.replaced_image_id : job.current_image_id,
    current_image_s3_key: wasOnWord ? job.replaced_image_s3_key : job.current_image_s3_key
  };
};

export type SettledImage = {
  jobId: number;
  /** The state it was in before */
  from: WordImageJobStatus;
  statusOf: (jobId: number) => WordImageJobStatus | undefined;
};

/**
 * Approve, reject (or take back) and regenerate images of a batch. An image shows its new state the
 * moment its save answers; several can be on their way at once.
 */
export function useImageJobActions(batchId: number, onSettled: (settled: SettledImage) => void) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const refreshLesson = useRefreshLesson();
  const batchKey = trpc.agents.get_image_batch.queryKey({ batch_id: batchId });
  const [pending, setPending] = useState<ReadonlyMap<number, PendingAction>>(new Map());
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null);

  const begin = (jobId: number, action: PendingAction) =>
    setPending((prev) => new Map(prev).set(jobId, action));
  const end = (jobId: number) =>
    setPending((prev) => {
      const next = new Map(prev);
      next.delete(jobId);
      return next;
    });

  const batchNow = () => queryClient.getQueryData(batchKey);
  const wordOf = (jobId: number) =>
    batchNow()?.jobs.find((job) => job.id === jobId)?.word_snapshot ?? 'the word';
  const settle = (jobId: number, change: (job: ImageJob) => ImageJob) => {
    const from = batchNow()?.jobs.find((job) => job.id === jobId)?.status;
    queryClient.setQueryData(
      batchKey,
      (batch) => batch && withJob<ImageJob, ImageBatchDetail>(batch, jobId, change)
    );
    invalidateImageJobs(queryClient, trpc);
    const statuses = new Map(batchNow()?.jobs.map((job) => [job.id, job.status]));
    if (from) onSettled({ jobId, from, statusOf: (id) => statuses.get(id) });
  };
  /** It may have failed because what is shown here is out of date. */
  const failed = (error: { message: string }) => {
    toast.error(error.message, TOAST);
    invalidateImageJobs(queryClient, trpc);
  };

  const { mutate: sendApprove } = useMutation(
    trpc.agents.approve_image_job.mutationOptions({
      onMutate: ({ job_id }) => begin(job_id, 'approve'),
      onSuccess: ({ lesson_id, revision }, { job_id }) => {
        toast.success(`Applied the image of ${wordOf(job_id)}`, { ...TOAST, duration: 2000 });
        refreshLesson(lesson_id, revision);
        settle(job_id, applied);
      },
      onError: failed,
      onSettled: (_result, _error, { job_id }) => end(job_id)
    })
  );
  const { mutate: sendRegenerate } = useMutation(
    trpc.agents.regenerate_image_job.mutationOptions({
      onMutate: ({ job_id }) => begin(job_id, 'regenerate'),
      onSuccess: ({ job_id, status, transport }, { prompt }) => {
        toast.success(`Making a new image of ${wordOf(job_id)}`, {
          ...TOAST,
          description:
            transport === 'instant'
              ? 'Ready in about a minute'
              : 'It goes out with the next OpenAI batch'
        });
        settle(job_id, (job) => ({
          ...job,
          status,
          transport,
          prompt_snapshot: prompt ?? job.prompt_snapshot,
          stuck: false,
          image_asset_id: null,
          image_s3_key: null,
          error: null,
          error_code: null,
          reviewed_at: null
        }));
      },
      onError: failed,
      onSettled: (_result, _error, { job_id }) => end(job_id)
    })
  );
  const { mutate: sendReject } = useMutation(
    trpc.agents.reject_image_job.mutationOptions({
      onMutate: ({ job_id }) => begin(job_id, 'reject'),
      onSuccess: ({ reverted }, { job_id, revert_if_applied }) => {
        const word = wordOf(job_id);
        toast.success(reverted ? `Took the image off ${word}` : `Rejected the image of ${word}`, {
          ...TOAST,
          description:
            revert_if_applied && !reverted
              ? 'The word had another image by now, which stays'
              : undefined,
          action: { label: 'Regenerate', onClick: () => sendRegenerate({ job_id }) }
        });
        if (reverted) invalidateLessonImages(queryClient, trpc);
        settle(job_id, rejected);
      },
      onError: failed,
      onSettled: (_result, _error, { job_id }) => end(job_id)
    })
  );
  const { mutateAsync: sendOneOfMany } = useMutation(
    trpc.agents.approve_image_job.mutationOptions()
  );

  /** Approve these, a few at a time; one that fails does not hold up the others. */
  const approveAll = async (jobIds: readonly number[]) => {
    const waiting = [...jobIds];
    const errors: string[] = [];
    let done = 0;
    setBulk({ done, total: jobIds.length });
    const worker = async () => {
      for (let jobId = waiting.shift(); jobId !== undefined; jobId = waiting.shift()) {
        try {
          await sendOneOfMany({ job_id: jobId });
        } catch (error) {
          errors.push(error instanceof Error ? error.message : 'The request failed');
        }
        setBulk({ done: ++done, total: jobIds.length });
      }
    };
    await Promise.all(Array.from({ length: APPROVE_PARALLELISM }, worker));
    setBulk(null);
    invalidateImageJobs(queryClient, trpc);
    invalidateLessonImages(queryClient, trpc);
    const summary = `Applied ${jobIds.length - errors.length} of ${jobIds.length} images`;
    if (errors.length > 0) toast.warning(summary, { description: errors[0] });
    else toast.success(summary);
  };

  return {
    pendingOf: (jobId: number): PendingAction | undefined => pending.get(jobId),
    bulk,
    approve: (jobId: number) => sendApprove({ job_id: jobId }),
    /** Turn an image down; one that is on its word is taken off it */
    reject: (job: Pick<ImageJob, 'id' | 'status'>) =>
      sendReject({ job_id: job.id, revert_if_applied: job.status === 'applied' }),
    regenerate: (jobId: number, input: { transport: ImageTransport; prompt?: string }) =>
      sendRegenerate({ job_id: jobId, ...input }),
    approveAll
  };
}

export type ImageJobActions = ReturnType<typeof useImageJobActions>;
