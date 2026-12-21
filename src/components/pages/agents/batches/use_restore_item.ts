import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import { invalidateBatch } from './batch_invalidate';

/** Bring a rejected (or superseded) proposal back to the batch's Review Board. */
export function useRestoreItem() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const restore_mut = useMutation(trpc.agents.restore_batch_item.mutationOptions());
  const restore = (itemId: number, text: string) =>
    restore_mut.mutate(
      { item_id: itemId },
      {
        onSuccess: (result) => {
          toast.success(`${text} is back to review`);
          invalidateBatch(queryClient, trpc, result.batch_id);
        },
        onError: (error) => toast.error(error.message)
      }
    );
  return { restore, pending: restore_mut.isPending, pendingId: restore_mut.variables?.item_id };
}
