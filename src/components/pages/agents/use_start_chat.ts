import { useMutation, useQueryClient } from '@tanstack/react-query';
import { nanoid } from 'nanoid';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import type { AgentKind } from '~/agents/agent_kinds';
import type { AgentModelId } from '~/agents/models';
import type { FontFamily } from '~/state/font_families';
import type { ComposerMessage } from './chat/composer_message';
import { setPendingMessage } from './pending_message';

export type StartChatInput = {
  agentKind: AgentKind;
  model: AgentModelId;
  /** A focused chat on this gesture */
  focusGestureId?: number;
  /** The font a focused chat draws; left out, the gesture's current one */
  focusFontFamily?: FontFamily;
  /** A focused Word Creator chat on this lesson */
  focusLessonId?: number;
  message: ComposerMessage;
};

/**
 * Create a chat and leave its first message for the chat view, which sends it once mounted (the
 * reply streams on the chat's own id). `onCreated` opens it: a route, or the editor's panel.
 */
export function useStartChat(onCreated: (chatId: string) => void) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const create_mut = useMutation(
    trpc.agents.create_chat.mutationOptions({
      onSuccess: (chat) => {
        void queryClient.invalidateQueries({ queryKey: trpc.agents.list_chats.queryKey() });
        if (chat.focus_gesture_id !== null) {
          void queryClient.invalidateQueries(trpc.agents.gesture_review.pathFilter());
          void queryClient.invalidateQueries({
            queryKey: trpc.agents.sidebar_gestures.queryKey()
          });
        }
        if (chat.focus_lesson_id !== null) {
          void queryClient.invalidateQueries({
            queryKey: trpc.agents.list_lesson_chats.queryKey({ lesson_id: chat.focus_lesson_id })
          });
        }
        onCreated(chat.id);
      },
      onError: (error) => toast.error(error.message)
    })
  );

  /** A focused chat's agent is the one that works on what it is focused on. */
  const start = ({
    agentKind,
    model,
    focusGestureId,
    focusFontFamily,
    focusLessonId,
    message
  }: StartChatInput) => {
    const id = nanoid(16);
    setPendingMessage(id, message);
    create_mut.mutate({
      id,
      model,
      agent_kind:
        focusGestureId !== undefined
          ? 'gesture_creator'
          : focusLessonId !== undefined
            ? 'word_creator'
            : agentKind,
      focus_gesture_id: focusGestureId,
      focus_font_family: focusGestureId === undefined ? undefined : focusFontFamily,
      focus_lesson_id: focusLessonId
    });
  };

  return { start, pending: create_mut.isPending };
}
