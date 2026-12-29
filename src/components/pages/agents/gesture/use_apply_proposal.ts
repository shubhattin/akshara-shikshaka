import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import type { ProposedGesture } from '~/agents/gesture_creator/schemas';
import { fontLabel } from '~/state/font_scripts';
import type { Gesture } from '~/tools/stroke_data/types';
import { useAgentChatContext } from '../chat/agent_chat_context';
import { useRefreshGesture } from '../gesture_hub/use_refresh_gesture';
import { usePublishDrafts } from '../review/PublishDraftsToggle';
import { acceptEffect, expectedRevisionOf } from '../review/variant_state';
import { useGestureInFont } from './use_gesture_in_font';

const savedStrokesOf = (gestures: Gesture[]) =>
  [...gestures].sort((a, b) => a.index - b.index).filter((g) => g.points.length > 0);

/**
 * A chat's proposal next to what its gesture has saved in the same font, and saving it there. A
 * font the gesture does not have yet is added with the proposal's own glyph.
 */
export function useApplyProposal({
  proposal,
  toolCallId,
  enabled,
  staleTime,
  onApplied
}: {
  proposal: ProposedGesture;
  toolCallId: string;
  enabled?: boolean;
  staleTime?: number;
  onApplied?: () => void;
}) {
  const trpc = useTRPC();
  const { chatId, onGestureSaved } = useAgentChatContext();
  const refreshGesture = useRefreshGesture();
  const [publishDrafts] = usePublishDrafts();
  const current_q = useGestureInFont(proposal.gesture_id, proposal.font_family, {
    enabled,
    staleTime
  });
  const current =
    !current_q.isPlaceholderData && current_q.data?.font_family === proposal.font_family
      ? current_q.data
      : undefined;
  const saved = current ? savedStrokesOf(current.gestures) : [];
  const hasSaved = saved.length > 0;

  const apply_mut = useMutation(
    trpc.agents.apply_gesture.mutationOptions({
      onSuccess: () => {
        toast.success(`Saved ${proposal.text}`);
        refreshGesture(proposal.gesture_id);
        onGestureSaved?.(proposal.gesture_id);
        onApplied?.();
      },
      onError: (error) => {
        toast.error(error.message);
        // it may have failed because what is shown here is out of date
        refreshGesture(proposal.gesture_id);
      }
    })
  );

  return {
    current,
    loading: current_q.isPending,
    saved,
    hasSaved,
    /** Accepting adds this font to the gesture */
    addsFont: current ? !current.variant_exists : false,
    isDraft: current?.is_draft ?? false,
    /** The saved glyph moved since the strokes were drawn over it */
    glyphChanged:
      !!current &&
      current.variant_exists &&
      (current.font_size !== proposal.font_size ||
        current.text_center_offset[0] !== proposal.text_center_offset[0] ||
        current.text_center_offset[1] !== proposal.text_center_offset[1]),
    actionLabel: hasSaved ? 'Replace & save' : 'Accept & save',
    addsFontText: `Will add ${fontLabel(proposal.font_family)} variant`,
    effect: current ? acceptEffect(current, publishDrafts) : '',
    pending: apply_mut.isPending,
    apply: () => {
      if (!current) return;
      apply_mut.mutate({
        chat_id: chatId,
        tool_call_id: toolCallId,
        replace_existing: hasSaved,
        expected_revision: expectedRevisionOf(current),
        set_current: publishDrafts
      });
    }
  };
}
