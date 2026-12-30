import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeftIcon, XIcon } from 'lucide-react';
import { useTRPC } from '~/api/client';
import { AGENT_KIND_META } from '~/agents/agent_kinds';
import type { AgentModelId } from '~/agents/models';
import { Button } from '~/components/ui/button';
import { Skeleton } from '~/components/ui/skeleton';
import { LESSON_SUGGESTIONS } from '../agent_meta';
import type { LessonEditorLink } from '../chat/agent_chat_context';
import { ChatComposer } from '../chat/ChatComposer';
import { textMessage, type ComposerMessage } from '../chat/composer_message';
import { ModelPicker } from '../chat/ModelPicker';
import { ChatPage } from '../ChatPage';
import { GestureChats } from '../gesture_hub/GestureChats';
import { useStartChat } from '../use_start_chat';
import { WordCountPill } from '../word/LessonPill';

/** What the panel shows: the lesson's chats, or one chat. */
export type LessonPanelView = 'list' | `chat:${string}`;

const CHAT_PREFIX = 'chat:';

/** Start a Word Creator chat on the lesson: a suggestion, or the admin's own words. */
function NewFocusedLessonChat({
  lessonId,
  onCreated
}: {
  lessonId: number;
  onCreated: (chatId: string) => void;
}) {
  const [model, setModel] = useState<AgentModelId>(AGENT_KIND_META.word_creator.defaultModel);
  const { start, pending } = useStartChat(onCreated);
  const send = (message: ComposerMessage) =>
    start({ agentKind: 'word_creator', model, focusLessonId: lessonId, message });
  return (
    <div className="flex flex-col gap-2">
      <ChatComposer
        busy={pending}
        mentions="none"
        onSend={send}
        placeholder="New chat: say which words you want…"
        toolbar={<ModelPicker value={model} onChange={setModel} />}
      />
      <div className="flex flex-wrap gap-1.5">
        <Button
          size="sm"
          disabled={pending}
          onClick={() => send(textMessage(LESSON_SUGGESTIONS[0]))}
        >
          Find words
        </Button>
        {LESSON_SUGGESTIONS.slice(1).map((suggestion) => (
          <Button
            key={suggestion}
            size="sm"
            variant="outline"
            disabled={pending}
            className="h-auto py-1 text-left whitespace-normal"
            onClick={() => send(textMessage(suggestion))}
          >
            {suggestion}
          </Button>
        ))}
      </div>
    </div>
  );
}

/**
 * The Word Creator beside the lesson editor: this lesson's chats and new ones. Words applied here
 * reach the editor through `editor`; saves made in the editor refresh what is shown here.
 */
export function LessonAgentPanel({
  view,
  onViewChange,
  onClose,
  editor
}: {
  view: LessonPanelView;
  onViewChange: (view: LessonPanelView) => void;
  onClose: () => void;
  editor: LessonEditorLink;
}) {
  const { lessonId } = editor;
  const trpc = useTRPC();
  const chatId = view === 'list' ? null : view.slice(CHAT_PREFIX.length);
  const lesson_q = useQuery(trpc.agents.get_lesson.queryOptions({ lesson_id: lessonId }));
  const chats_q = useQuery(
    trpc.agents.list_lesson_chats.queryOptions(
      { lesson_id: lessonId },
      {
        refetchInterval: (query) => (query.state.data?.some((c) => c.streaming) ? 3000 : false)
      }
    )
  );
  const lesson = lesson_q.data;

  if (chatId) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <ChatPage
          key={chatId}
          chatId={chatId}
          variant="panel"
          lessonEditor={editor}
          headerStart={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Back to this lesson’s chats"
              onClick={() => onViewChange('list')}
            >
              <ArrowLeftIcon />
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-2 border-b border-border/70 px-3 py-2">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
          Word Agent
          {lesson ? (
            <span className="ml-1.5 font-normal text-muted-foreground">
              {lesson.text} · {lesson.category_name ?? 'Uncategorised'}
            </span>
          ) : null}
        </h2>
        {lesson ? <WordCountPill count={lesson.existing_words.length} /> : null}
        <Button variant="ghost" size="icon-sm" aria-label="Close the panel" onClick={onClose}>
          <XIcon />
        </Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3 py-3">
        <NewFocusedLessonChat
          lessonId={lessonId}
          onCreated={(id) => onViewChange(`${CHAT_PREFIX}${id}`)}
        />
        {chats_q.data ? (
          <GestureChats
            subject="lesson"
            chats={chats_q.data.map((chat) => ({
              ...chat,
              focus_font_family: null,
              user_name: null
            }))}
            renderLink={(chat, content, className) => (
              <button
                type="button"
                className={className}
                onClick={() => onViewChange(`${CHAT_PREFIX}${chat.id}`)}
              >
                {content}
              </button>
            )}
          />
        ) : chats_q.isError ? (
          <p className="text-sm text-destructive">{chats_q.error.message}</p>
        ) : (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        )}
      </div>
    </div>
  );
}
