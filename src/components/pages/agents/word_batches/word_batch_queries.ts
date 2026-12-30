import type { QueryClient } from '@tanstack/react-query';
import type { inferRouterOutputs } from '@trpc/server';
import type { useTRPC } from '~/api/client';
import type { AppRouter } from '~/api/trpc_router';

type AgentOutputs = inferRouterOutputs<AppRouter>['agents'];
export type WordBatchRow = AgentOutputs['list_word_batches'][number];
export type WordBatchDetail = AgentOutputs['get_word_batch'];
export type WordBatchItem = WordBatchDetail['items'][number];
export type BulkAccepted = AgentOutputs['bulk_accept_word_batch_items'];
export type WordBatchProposal = AgentOutputs['word_batch_proposals'][number];

type TRPC = ReturnType<typeof useTRPC>;

/** The batch page's query: the proposals come apart, as polling hundreds of them is heavy. */
export const batchInput = (batchId: number) => ({ batch_id: batchId, include_proposals: false });

/** Refetch what a change to the batch shows in: the page, the list, and the lesson picker. */
export function invalidateWordBatch(queryClient: QueryClient, trpc: TRPC, batchId: number) {
  void queryClient.invalidateQueries({ queryKey: trpc.agents.list_word_batches.queryKey() });
  void queryClient.invalidateQueries(trpc.agents.word_batch_picker_lessons.pathFilter());
  return queryClient.invalidateQueries({
    queryKey: trpc.agents.get_word_batch.queryKey(batchInput(batchId))
  });
}

export const invalidateProposals = (queryClient: QueryClient, trpc: TRPC, batchId: number) =>
  queryClient.invalidateQueries({
    queryKey: trpc.agents.word_batch_proposals.queryKey({ batch_id: batchId })
  });

/** After an image of the batch changed: its counts, the pictures on the board, and OpenAI's queue. */
export function invalidateCoupledImages(queryClient: QueryClient, trpc: TRPC, batchId: number) {
  void queryClient.invalidateQueries({
    queryKey: trpc.agents.staged_image_queue_summary.queryKey()
  });
  return Promise.all([
    invalidateWordBatch(queryClient, trpc, batchId),
    invalidateProposals(queryClient, trpc, batchId)
  ]);
}
