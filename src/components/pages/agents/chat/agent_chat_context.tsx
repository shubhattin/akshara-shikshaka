import { createContext, useContext, type ReactNode } from 'react';
import type { AgentKind } from '~/agents/agent_kinds';
import type { DraftEditData, SavedViewData } from '~/agents/gesture_creator/schemas';

/**
 * The lesson editor a chat panel sits beside, for applying proposed words without the two getting
 * in each other's way.
 */
export type LessonEditorLink = {
  lessonId: number;
  /** The newest lesson revision the editor knows of (loaded, saved, or applied from the panel) */
  expectedRevision: number;
  /** Whether the editor beside this panel currently has unsaved manual edits */
  isDirty: () => boolean;
  /** Words were saved to the lesson, now at `revision` */
  onWordsApplied: (saved: { lessonId: number; revision: number }) => void;
  /** Read the lesson again (it was changed elsewhere); unsaved edits in the editor stay */
  onReloadLesson: () => Promise<void>;
};

/** What message parts need to know about the chat they sit in (proposal cards, harness steps). */
export type AgentChatContextValue = {
  chatId: string;
  agentKind: AgentKind;
  /** The agent is still replying (streaming here or running on the server). */
  replying: boolean;
  /** The chat's newest draft (trace call id or edit id): the one the draft editor opens. */
  latestDraftId: string | null;
  /** Send the admin's draft edit, with an optional note, as a new message. */
  sendDraftEdit: (edit: DraftEditData, note: string) => void;
  /** A focused chat's gesture (null in free chats) */
  focusGestureId: number | null;
  /** Show the agent saved strokes (focused chats), with an optional note, as a new message. */
  sendSavedView: (view: SavedViewData, note: string) => void;
  /** A proposal from this chat was saved to its gesture (the editor's panel reloads the editor). */
  onGestureSaved?: (gestureId: number) => void;
  /** Only in the lesson editor's panel */
  lessonEditor?: LessonEditorLink;
};

const AgentChatContext = createContext<AgentChatContextValue | null>(null);

export function AgentChatProvider({
  value,
  children
}: {
  value: AgentChatContextValue;
  children: ReactNode;
}) {
  return <AgentChatContext.Provider value={value}>{children}</AgentChatContext.Provider>;
}

/** The chat around a component that also works outside one (e.g. the review dialog's Fix tab). */
export function useOptionalAgentChatContext(): AgentChatContextValue | null {
  return useContext(AgentChatContext);
}

export function useAgentChatContext(): AgentChatContextValue {
  const value = useContext(AgentChatContext);
  if (!value) throw new Error('useAgentChatContext must be used inside <AgentChatProvider>');
  return value;
}
