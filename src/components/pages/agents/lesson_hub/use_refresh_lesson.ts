import { useQueryClient } from '@tanstack/react-query';
import { useTRPC } from '~/api/client';

/**
 * After a lesson's words are saved (a proposal applied, or a save in the editor): refetch everything
 * that shows them — proposal cards, focus bars, pickers, the lesson lists and the agent's context.
 */
export function useRefreshLesson() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return (lessonId: number, revision: number) => {
    const lessonKey = trpc.agents.get_lesson.queryKey({ lesson_id: lessonId });
    // at once, so that a second save before the refetch is not taken for a conflict
    queryClient.setQueryData(lessonKey, (lesson) => lesson && { ...lesson, revision });
    void queryClient.invalidateQueries({ queryKey: lessonKey });
    void queryClient.invalidateQueries({
      queryKey: trpc.agents.list_lesson_chats.queryKey({ lesson_id: lessonId })
    });
    void queryClient.invalidateQueries(trpc.agents.list_lessons_for_picker.pathFilter());
    void queryClient.invalidateQueries(trpc.agents.get_context.pathFilter());
    void queryClient.invalidateQueries(trpc.text_lessons.pathFilter());
  };
}
