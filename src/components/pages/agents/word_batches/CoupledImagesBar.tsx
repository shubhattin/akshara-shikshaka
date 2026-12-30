import { useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowUpRightIcon, ImageIcon, RefreshCwIcon, SendIcon } from 'lucide-react';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import { IMAGE_BATCH_POLL_NOTICE } from '~/agents/image_batch';
import { Button } from '~/components/ui/button';
import { Spinner } from '~/components/ui/spinner';
import { cn } from '~/lib/utils';
import { imageModeLabel } from './coupled_image';
import { ImageSummaryText } from './WordImageStatusPill';
import {
  invalidateCoupledImages,
  invalidateProposals,
  type WordBatchDetail
} from './word_batch_queries';

const images = (count: number) => `${count} ${count === 1 ? 'image' : 'images'}`;

/** OpenAI's queue, which every batch shares: send what waits, and look at what was sent. */
function OpenAiQueue({ batchId }: { batchId: number }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const queue_q = useQuery(
    trpc.agents.staged_image_queue_summary.queryOptions(undefined, {
      staleTime: 5000,
      refetchInterval: 15_000
    })
  );
  // Images going from staged to sent change no count of the batch, only this queue: their labels on
  // the board follow it.
  const sent = queue_q.data?.active_openai_batches.map(({ id }) => id).join('|');
  const sentBefore = useRef(sent);
  useEffect(() => {
    const before = sentBefore.current;
    sentBefore.current = sent;
    if (before !== undefined && sent !== before) {
      void invalidateProposals(queryClient, trpc, batchId);
    }
  }, [sent, batchId, queryClient, trpc]);
  const refresh = () => invalidateCoupledImages(queryClient, trpc, batchId);
  const flush_mut = useMutation(
    trpc.agents.flush_staged_image_jobs.mutationOptions({
      onSuccess: ({ submitted_jobs }) => {
        if (submitted_jobs > 0) toast.success(`Sent ${images(submitted_jobs)} to OpenAI`);
        else
          toast.warning('Nothing was sent', {
            description: 'Staged images go out by themselves in a few minutes.'
          });
        return refresh();
      },
      onError: (error) => {
        toast.error(error.message);
        return refresh();
      }
    })
  );
  const poll_mut = useMutation(trpc.agents.poll_openai_batch.mutationOptions());
  const { mutateAsync: poll } = poll_mut;
  const check_mut = useMutation({
    mutationFn: (localBatchIds: readonly string[]) =>
      Promise.all(localBatchIds.map((local_batch_id) => poll({ local_batch_id }))),
    onSuccess: (results) => {
      const completed = results.reduce((sum, result) => sum + result.completed, 0);
      toast.success(
        completed > 0 ? `OpenAI has ${images(completed)} done` : 'OpenAI has no image done yet'
      );
    },
    onError: (error) => toast.error(error.message),
    onSettled: refresh
  });

  if (!queue_q.data) return null;
  const { staged_count, active_openai_batches } = queue_q.data;
  const going = active_openai_batches.length;
  return (
    <>
      {staged_count > 0 ? (
        <Button
          size="xs"
          variant="outline"
          disabled={flush_mut.isPending}
          title={`Sends the ${images(staged_count)} staged in all batches now, instead of waiting for more`}
          onClick={() => flush_mut.mutate({})}
        >
          {flush_mut.isPending ? <Spinner className="size-3" /> : <SendIcon />}
          Send staged images now ({staged_count})
        </Button>
      ) : null}
      {going > 0 ? (
        <Button
          size="xs"
          variant="ghost"
          disabled={check_mut.isPending}
          title={IMAGE_BATCH_POLL_NOTICE}
          onClick={() => check_mut.mutate(active_openai_batches.map(({ id }) => id))}
        >
          <RefreshCwIcon className={cn(check_mut.isPending && 'motion-safe:animate-spin')} />
          Check {going} OpenAI {going === 1 ? 'batch' : 'batches'}
        </Button>
      ) : null}
    </>
  );
}

/** The pictures of a word batch: how many wait, come and are saved, and OpenAI's queue meanwhile. */
export function CoupledImagesBar({ batch }: Pick<WordBatchDetail, 'batch'>) {
  const { image_summary: summary, word_config: config } = batch;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-border/60 pt-2 text-xs text-muted-foreground tabular-nums">
      <p title={`Images with words: ${imageModeLabel(config)}`}>
        <ImageIcon className="mr-1.5 mb-0.5 inline size-3.5" aria-hidden />
        <span className="font-medium text-foreground">Images</span>{' '}
        <ImageSummaryText summary={summary} transport={config.image_transport} />
      </p>
      <span className="flex-1" />
      {summary.active > 0 ? <OpenAiQueue batchId={batch.id} /> : null}
      <Link
        to="/admin/agents/batches"
        search={{ kind: 'images' }}
        className="inline-flex items-center gap-0.5 rounded-sm underline decoration-dotted underline-offset-2 outline-none hover:text-primary focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        Image batches
        <ArrowUpRightIcon className="size-3" aria-hidden />
      </Link>
    </div>
  );
}
