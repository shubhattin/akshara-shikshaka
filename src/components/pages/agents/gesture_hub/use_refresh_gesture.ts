import { useQueryClient } from '@tanstack/react-query';
import { useTRPC } from '~/api/client';

/**
 * After a gesture is saved (a proposal applied, a version restored, a save in the editor, another
 * font made current, or a notes change): refetch everything that shows it — focus bars, proposal cards, the review
 * dialog, history, sidebar badges, batch picker, and batches.
 */
export function useRefreshGesture() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return (gestureId: number) => {
    for (const queryKey of [
      trpc.agents.get_gesture.queryKey({ id: gestureId }),
      trpc.agents.list_revisions.queryKey({ gesture_id: gestureId }),
      trpc.agents.chats_for_gesture.queryKey({ gesture_id: gestureId }),
      trpc.agents.list_chats.queryKey(),
      trpc.agents.sidebar_gestures.queryKey(),
      trpc.agents.batch_picker_gestures.queryKey(),
      trpc.agents.list_mentionable_gestures.queryKey(),
      trpc.agents.list_batches.queryKey()
    ]) {
      void queryClient.invalidateQueries({ queryKey });
    }
    void queryClient.invalidateQueries(trpc.agents.batch_reuse_preview.pathFilter());
    void queryClient.invalidateQueries(trpc.agents.gesture_review.pathFilter());
    void queryClient.invalidateQueries(trpc.agents.get_batch.pathFilter());
    void queryClient.invalidateQueries(trpc.agents.batch_proposals.pathFilter());
    // the gesture list, and previews embedded in replies
    void queryClient.invalidateQueries(trpc.text_gestures.categories.get_gestures.pathFilter());
    void queryClient.invalidateQueries(trpc.text_gestures.get_gesture_previews.pathFilter());
  };
}
