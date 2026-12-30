import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import type { ProposeLessonWordsOutput } from '~/agents/word_creator/schemas';
import { useAgentChatContext } from '../chat/agent_chat_context';
import { useRefreshLesson } from '../lesson_hub/use_refresh_lesson';
import { appliedSummary, revisionToExpect, type ApplyMode, type ApplyPlan } from './proposal_words';

/** A chat's proposed words next to what their lesson has now, and saving the picked ones there. */
export function useApplyWords(
  { lesson_id, lesson_text }: Pick<ProposeLessonWordsOutput, 'lesson_id' | 'lesson_text'>,
  onApplied: () => void
) {
  const trpc = useTRPC();
  const { chatId, lessonEditor } = useAgentChatContext();
  /** The editor beside the chat, when it has this very lesson open */
  const editor = lessonEditor?.lessonId === lesson_id ? lessonEditor : undefined;
  const refreshLesson = useRefreshLesson();
  // edited elsewhere too: a card coming back to view checks again
  const lesson_q = useQuery(
    trpc.agents.get_lesson.queryOptions({ lesson_id }, { staleTime: 10_000, retry: false })
  );
  const lesson = lesson_q.data;

  const apply_mut = useMutation(
    trpc.agents.apply_lesson_words.mutationOptions({
      onSuccess: (result) => {
        toast.success(`Words saved to ${lesson_text}`, { description: appliedSummary(result) });
        refreshLesson(lesson_id, result.revision);
        editor?.onWordsApplied({ lessonId: lesson_id, revision: result.revision });
        onApplied();
      }
    })
  );

  return {
    editor,
    lesson,
    lessonError: lesson_q.error?.message ?? null,
    pending: apply_mut.isPending,
    /** The last save from this card */
    applied: apply_mut.data ?? null,
    error: apply_mut.error?.message ?? null,
    /** The lesson was changed since it was read: `reload` it first */
    conflict: apply_mut.error?.data?.code === 'CONFLICT',
    reloading: lesson_q.isRefetching,
    reload: async () => {
      await Promise.all([lesson_q.refetch(), editor?.onReloadLesson()]);
      apply_mut.reset();
    },
    dismissError: () => {
      if (apply_mut.isError) apply_mut.reset();
    },
    apply: (plan: ApplyPlan, mode: ApplyMode, reuseMedia: boolean) => {
      if (!lesson) return;
      apply_mut.mutate({
        chat_id: chatId,
        lesson_id,
        words: plan.words,
        mode,
        expected_revision: revisionToExpect(lesson.revision, editor?.expectedRevision),
        reuse_cross_lesson_media: reuseMedia
      });
    }
  };
}
