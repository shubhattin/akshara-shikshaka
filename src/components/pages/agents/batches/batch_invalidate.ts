import type { QueryClient } from '@tanstack/react-query';
import { useTRPC } from '~/api/client';

type TRPC = ReturnType<typeof useTRPC>;

/**
 * Refetch everything a batch review changes: the batch, the list, proposals, the batch picker,
 * the sidebar's badges, and the reviewed gestures (their strokes and history).
 */
export function invalidateBatch(queryClient: QueryClient, trpc: TRPC, batchId: number) {
  void queryClient.invalidateQueries({
    queryKey: trpc.agents.get_batch.queryKey({ batch_id: batchId })
  });
  void queryClient.invalidateQueries({ queryKey: trpc.agents.list_batches.queryKey() });
  void queryClient.invalidateQueries({
    queryKey: trpc.agents.batch_proposals.queryKey({ batch_id: batchId })
  });
  void queryClient.invalidateQueries({ queryKey: trpc.agents.batch_picker_gestures.queryKey() });
  void queryClient.invalidateQueries({ queryKey: trpc.agents.sidebar_gestures.queryKey() });
  for (const filter of [
    trpc.agents.batch_reuse_preview.pathFilter(),
    trpc.agents.get_gesture.pathFilter(),
    trpc.agents.list_revisions.pathFilter(),
    trpc.agents.gesture_review.pathFilter(),
    trpc.agents.chats_for_gesture.pathFilter()
  ]) {
    void queryClient.invalidateQueries(filter);
  }
}
