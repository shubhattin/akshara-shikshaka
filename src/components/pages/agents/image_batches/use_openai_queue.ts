import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import { OPENAI_BATCH_STATUS_META } from '~/agents/image_batch';
import { imageCount } from './image_batch_filters';
import { invalidateImageJobs, invalidateLessonImages } from './image_batch_queries';

/** What waits to be sent to OpenAI, and what is there now; asked again while there is anything. */
export function useOpenAiQueue() {
  const trpc = useTRPC();
  return useQuery(
    trpc.agents.staged_image_queue_summary.queryOptions(undefined, {
      staleTime: 5000,
      refetchInterval: ({ state: { data } }) =>
        data && (data.staged_count > 0 || data.active_openai_batches.length > 0) ? 10_000 : false
    })
  );
}

/** Send staged images to OpenAI now, and look at an OpenAI batch before its next automatic check. */
export function useOpenAiQueueActions() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const flush_mut = useMutation(
    trpc.agents.flush_staged_image_jobs.mutationOptions({
      onSuccess: ({ submitted_jobs, submitted_batches }) => {
        if (submitted_jobs === 0) {
          toast.warning('Nothing was sent to OpenAI', {
            description: 'The images were sent already, or OpenAI did not accept them just now.'
          });
          return;
        }
        const batches = submitted_batches === 1 ? '' : ` in ${submitted_batches} batches`;
        toast.success(`Sent ${imageCount(submitted_jobs)} to OpenAI${batches}`);
      },
      onError: (error) => toast.error(error.message),
      onSettled: () => invalidateImageJobs(queryClient, trpc)
    })
  );
  const poll_mut = useMutation(
    trpc.agents.poll_openai_batch.mutationOptions({
      onSuccess: ({ status, openai_status, completed, failed }) => {
        const { label, hint } = OPENAI_BATCH_STATUS_META[openai_status ?? status];
        const counts = [`${completed} done`, failed > 0 && `${failed} failed`].filter(Boolean);
        toast.info(`OpenAI batch: ${label}`, { description: `${hint} (${counts.join(', ')})` });
        invalidateLessonImages(queryClient, trpc);
      },
      onError: (error) => toast.error(error.message),
      onSettled: () => invalidateImageJobs(queryClient, trpc)
    })
  );

  return {
    /** Of one image batch, or everything staged */
    flush: (batchId?: number) =>
      flush_mut.mutate(batchId === undefined ? {} : { batch_id: batchId }),
    flushing: flush_mut.isPending,
    check: (localBatchId: string) => poll_mut.mutate({ local_batch_id: localBatchId }),
    /** The OpenAI batch being looked at */
    checking: poll_mut.isPending ? (poll_mut.variables?.local_batch_id ?? null) : null
  };
}

export type OpenAiQueueActions = ReturnType<typeof useOpenAiQueueActions>;
