import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeftIcon, XIcon } from 'lucide-react';
import { useTRPC } from '~/api/client';
import { AGENT_KIND_META } from '~/agents/agent_kinds';
import type { AgentModelId } from '~/agents/models';
import { Button } from '~/components/ui/button';
import { Skeleton } from '~/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '~/components/ui/tabs';
import type { FontFamily } from '~/state/font_families';
import { fontLabel } from '~/state/font_scripts';
import { ChatComposer } from '../chat/ChatComposer';
import { ModelPicker } from '../chat/ModelPicker';
import { ChatPage } from '../ChatPage';
import { useStartChat } from '../use_start_chat';
import { GestureChats } from './GestureChats';
import { GestureHistory } from './GestureHistory';
import { AgentNotesEditor } from './GestureReview';

/** What the panel shows: the chat list, one chat, the history, or the agent notes. */
export type AgentPanelView = 'list' | 'history' | 'review' | `chat:${string}`;

export const panelChatId = (view: AgentPanelView) =>
  view.startsWith('chat:') ? view.slice('chat:'.length) : null;

function NewFocusedChat({
  gestureId,
  fontFamily,
  onCreated
}: {
  gestureId: number;
  fontFamily: FontFamily;
  onCreated: (chatId: string) => void;
}) {
  const [model, setModel] = useState<AgentModelId>(AGENT_KIND_META.gesture_creator.defaultModel);
  const { start, pending } = useStartChat(onCreated);
  return (
    <ChatComposer
      busy={pending}
      mentions={false}
      onSend={(message) =>
        start({
          agentKind: 'gesture_creator',
          model,
          focusGestureId: gestureId,
          focusFontFamily: fontFamily,
          message
        })
      }
      placeholder="New focused chat: say how to draw it, or “Trace it”…"
      toolbar={<ModelPicker value={model} onChange={setModel} />}
    />
  );
}

/**
 * The agents beside the gesture editor: this gesture's chats, the version history of the font in
 * the editor (new chats draw it too), and agent notes.
 * Saves made here reload the editor (`onGestureSaved`); saves made in the editor refresh the panel.
 */
export function GestureAgentPanel({
  gestureId,
  fontFamily,
  view,
  onViewChange,
  onClose,
  onGestureSaved
}: {
  gestureId: number;
  /** The font in the editor; left out, the gesture's current one */
  fontFamily?: FontFamily;
  view: AgentPanelView;
  onViewChange: (view: AgentPanelView) => void;
  onClose: () => void;
  onGestureSaved: (gestureId: number) => void;
}) {
  const trpc = useTRPC();
  const chatId = panelChatId(view);
  const review_q = useQuery(
    trpc.agents.gesture_review.queryOptions(
      { gesture_id: gestureId, font_family: fontFamily },
      {
        refetchInterval: (query) =>
          query.state.data?.chats.some((c) => c.streaming) ? 3000 : false
      }
    )
  );
  const gesture = review_q.data?.gesture;

  if (chatId) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <ChatPage
          key={chatId}
          chatId={chatId}
          variant="panel"
          onGestureSaved={onGestureSaved}
          headerStart={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Back to this gesture’s chats"
              onClick={() => onViewChange('list')}
            >
              <ArrowLeftIcon />
            </Button>
          }
        />
      </div>
    );
  }

  const tab = view === 'history' || view === 'review' ? view : 'list';
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-2 border-b border-border/70 px-3 py-2">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
          Agents
          {gesture ? (
            <span className="ml-1.5 font-normal text-muted-foreground">
              {gesture.text} · {fontLabel(gesture.font_family)} ·{' '}
              {gesture.variant_exists ? `v${gesture.revision}` : 'new'}
            </span>
          ) : null}
        </h2>
        <Button variant="ghost" size="icon-sm" aria-label="Close the panel" onClick={onClose}>
          <XIcon />
        </Button>
      </header>
      <Tabs
        value={tab}
        onValueChange={(value) =>
          onViewChange(value === 'history' || value === 'review' ? value : 'list')
        }
        className="flex min-h-0 flex-1 flex-col"
      >
        <TabsList className="mx-3 mt-2 w-[calc(100%-1.5rem)]">
          <TabsTrigger value="list">Chats</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
          <TabsTrigger value="review">Notes</TabsTrigger>
        </TabsList>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
          {!review_q.data || !gesture ? (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : (
            <>
              <TabsContent value="list" className="flex flex-col gap-3">
                <NewFocusedChat
                  gestureId={gestureId}
                  fontFamily={gesture.font_family}
                  onCreated={(id) => onViewChange(`chat:${id}`)}
                />
                <GestureChats
                  chats={review_q.data.chats}
                  renderLink={(chat, content, className) => (
                    <button
                      type="button"
                      className={className}
                      onClick={() => onViewChange(`chat:${chat.id}`)}
                    >
                      {content}
                    </button>
                  )}
                />
              </TabsContent>
              <TabsContent value="history">
                <GestureHistory
                  gestureId={gestureId}
                  fontFamily={gesture.font_family}
                  text={gesture.text}
                  externalLinks
                  onRestored={onGestureSaved}
                />
              </TabsContent>
              <TabsContent value="review" className="flex flex-col gap-4">
                <AgentNotesEditor gestureId={gestureId} notes={gesture.agent_notes} />
              </TabsContent>
            </>
          )}
        </div>
      </Tabs>
    </div>
  );
}
