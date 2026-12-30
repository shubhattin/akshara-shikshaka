import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref
} from 'react';
import { useChat } from '@ai-sdk/react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { inferRouterOutputs } from '@trpc/server';
import { DefaultChatTransport } from 'ai';
import { AlertCircleIcon, LibraryBigIcon, RotateCcwIcon } from 'lucide-react';
import { useTRPC } from '~/api/client';
import type { AppRouter } from '~/api/trpc_router';
import { AGENT_KIND_META, type AgentKind } from '~/agents/agent_kinds';
import { coerceAgentModelId, type AgentModelId } from '~/agents/models';
import type { DraftEditData, SavedViewData } from '~/agents/gesture_creator/schemas';
import { countImageAttachments } from '~/agents/image_attachments';
import { totalChatAttachmentChars } from '~/agents/text_attachments';
import type { AgentUIMessage, LessonRefData } from '~/agents/ui_message';
import { Button } from '~/components/ui/button';
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller
} from '~/components/ui/message-scroller';
import { AGENT_MENTIONS, AGENT_SUGGESTIONS, LESSON_SUGGESTIONS } from '../agent_meta';
import { AgentKindIcon } from '../AgentKindIcon';
import { ContextDialog } from '../context/ContextDialog';
import { FocusBar } from '../gesture/FocusBar';
import { SavedViewButton } from '../gesture/SavedViewDialog';
import { hasPendingMessage, takePendingMessage } from '../pending_message';
import { MobileHistoryButton } from '../sidebar/AgentsSidebar';
import { LessonFocusBar } from '../word/LessonFocusBar';
import { AgentChatProvider, type LessonEditorLink } from './agent_chat_context';
import { discardImageUploads } from '../attachments/use_image_attachments';
import { AssistantMessage, ThinkingLine, UserMessage } from './AgentMessage';
import { ChatComposer, type ComposerHandle } from './ChatComposer';
import { ChatCost } from './ChatCost';
import { textMessage, type ComposerMessage } from './composer_message';
import { ModelPicker } from './ModelPicker';
import { QueuedMessages } from './QueuedMessages';
import { useMessageQueue } from './use_message_queue';

export type AgentChatData = inferRouterOutputs<AppRouter>['agents']['get_chat'];

/**
 * A composed message as UI parts: mentions first, then attached images and text files,
 * then the text (left out when the message is only attachments).
 */
const toUserParts = ({
  text,
  refs,
  lessons,
  attachments,
  images
}: ComposerMessage): AgentUIMessage['parts'] => [
  ...refs.map((data) => ({ type: 'data-gesture_ref' as const, data })),
  ...lessons.map((data) => ({ type: 'data-lesson_ref' as const, data })),
  ...images.map((data) => ({ type: 'data-image_attachment' as const, data })),
  ...attachments.map((data) => ({ type: 'data-text_attachment' as const, data })),
  ...(text.trim().length > 0 ? [{ type: 'text' as const, text }] : [])
];

/**
 * The first message of a chat focused on a lesson shows which one. (What the agent reads of it is in
 * the chat's instructions, filled by the server.)
 */
function withFocusLesson(
  message: ComposerMessage,
  lesson: AgentChatData['focus_lesson']
): ComposerMessage {
  if (!lesson) return message;
  const { id, text, lang_id, base_word_script_id, category_name } = lesson;
  const ref: LessonRefData = { id, text, lang_id, base_word_script_id, category_name };
  return { ...message, lessons: [ref] };
}

/** The newest draft of the chat: the last finished trace or admin edit. */
function latestDraftId(messages: AgentUIMessage[]): string | null {
  for (let m = messages.length - 1; m >= 0; m--) {
    const parts = messages[m]!.parts;
    for (let p = parts.length - 1; p >= 0; p--) {
      const part = parts[p]!;
      if (part.type === 'tool-trace_strokes' && part.state === 'output-available') {
        return part.toolCallId;
      }
      if (part.type === 'data-draft_edit') return part.data.edit_id;
    }
  }
  return null;
}

/**
 * A cheap fingerprint of a conversation: the message ids plus how far the last one has got (part
 * count and the size of its last part), enough to tell a newer saved snapshot from the same one.
 */
function conversationKey(messages: AgentUIMessage[]): string {
  const last = messages.at(-1);
  const tail = last
    ? `${last.parts.length}:${JSON.stringify(last.parts.at(-1) ?? null).length}`
    : '';
  return `${messages.map((message) => message.id).join(',')}|${tail}`;
}

function BackgroundReplyNotice({ show }: { show: boolean }) {
  return show ? (
    <p
      role="status"
      className="flex items-center justify-center gap-2 border-b border-border/70 px-3 py-1.5 text-xs text-muted-foreground"
    >
      <span className="size-1.5 animate-pulse rounded-full bg-primary" />
      Replying on the server — steps appear here as they finish.
    </p>
  ) : null;
}

function EmptyChatPrompt({
  agentKind,
  suggestions,
  onSend
}: {
  agentKind: AgentKind;
  suggestions: readonly string[];
  onSend: (message: ComposerMessage) => void;
}) {
  return (
    <div className="mx-auto flex h-full max-w-2xl flex-col items-center justify-center gap-5 px-4 text-center">
      <div className="flex flex-col gap-1">
        <p className="text-lg font-semibold">{AGENT_KIND_META[agentKind].label}</p>
        <p className="text-sm text-muted-foreground">{AGENT_KIND_META[agentKind].description}</p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        {suggestions.map((suggestion) => (
          <Button
            key={suggestion}
            variant="outline"
            size="sm"
            className="h-auto rounded-full py-1.5 whitespace-normal"
            onClick={() => onSend(textMessage(suggestion))}
          >
            {suggestion}
          </Button>
        ))}
      </div>
    </div>
  );
}

/** Scrolls to the bottom and re-engages bottom-following whenever a new turn is sent. */
function ScrollToBottomEffect({ trigger }: { trigger: number }) {
  const { scrollToEnd } = useMessageScroller();
  const handledRef = useRef(0);
  useLayoutEffect(() => {
    if (trigger === 0 || trigger === handledRef.current) return;
    handledRef.current = trigger;
    scrollToEnd({ behavior: 'auto' });
  }, [trigger, scrollToEnd]);
  return null;
}

function ChatTimeline({
  messages,
  busy,
  replying,
  status,
  error,
  scrollToBottomTick,
  onRetry
}: {
  messages: AgentUIMessage[];
  busy: boolean;
  /** The last reply is still being written (here or on the server). */
  replying: boolean;
  status: string;
  error: Error | undefined;
  scrollToBottomTick: number;
  onRetry: () => void;
}) {
  const lastMessage = messages.at(-1);
  return (
    <MessageScrollerProvider autoScroll>
      <ScrollToBottomEffect trigger={scrollToBottomTick} />
      <MessageScroller>
        <MessageScrollerViewport>
          <MessageScrollerContent
            aria-busy={busy}
            className="mx-auto w-full max-w-3xl gap-6 px-4 py-6"
          >
            {messages.map((message) => (
              <MessageScrollerItem key={message.id} messageId={message.id}>
                {message.role === 'user' ? (
                  <UserMessage message={message} />
                ) : (
                  <AssistantMessage
                    message={message}
                    streaming={replying && message === lastMessage}
                  />
                )}
              </MessageScrollerItem>
            ))}
            {status === 'submitted' && lastMessage?.role === 'user' ? (
              <MessageScrollerItem messageId="pending">
                <ThinkingLine />
              </MessageScrollerItem>
            ) : null}
            {error && !replying ? (
              <MessageScrollerItem messageId="error">
                <div className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                  <AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <p className="break-words">{error.message || 'The agent failed to reply.'}</p>
                    <Button size="xs" variant="outline" className="self-start" onClick={onRetry}>
                      <RotateCcwIcon />
                      Retry
                    </Button>
                  </div>
                </div>
              </MessageScrollerItem>
            ) : null}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton />
      </MessageScroller>
    </MessageScrollerProvider>
  );
}

function TimelineSwitch({
  empty,
  messages,
  busy,
  replying,
  status,
  error,
  scrollToBottomTick,
  agentKind,
  suggestions,
  onSend,
  onRetry
}: {
  empty: boolean;
  messages: AgentUIMessage[];
  busy: boolean;
  replying: boolean;
  status: string;
  error: Error | undefined;
  scrollToBottomTick: number;
  agentKind: AgentKind;
  /** Starter prompts of the empty chat */
  suggestions: readonly string[];
  onSend: (message: ComposerMessage) => void;
  onRetry: () => void;
}) {
  return (
    <>
      {empty ? (
        <EmptyChatPrompt agentKind={agentKind} suggestions={suggestions} onSend={onSend} />
      ) : (
        <ChatTimeline
          messages={messages}
          busy={busy}
          replying={replying}
          status={status}
          error={error}
          scrollToBottomTick={scrollToBottomTick}
          onRetry={onRetry}
        />
      )}
    </>
  );
}

const PLACEHOLDERS = {
  general: 'Ask about gestures, lessons, practice…',
  gesture_creator: 'Mention a gesture with @, or tell the agent how to draw…',
  word_creator: 'Mention a lesson with @, or ask for words…'
} as const satisfies Record<AgentKind, string>;

const FOCUSED_PLACEHOLDERS = {
  ...PLACEHOLDERS,
  gesture_creator: 'Tell the agent how to draw it, or what to fix…',
  word_creator: 'Ask for words, or say what to change…'
} as const satisfies Record<AgentKind, string>;

function ComposerBar({
  composerRef,
  replying,
  agentKind,
  focused,
  model,
  extraTools,
  autoFocus,
  priorAttachmentChars,
  priorImageCount,
  onSend,
  onStop,
  onModelChange
}: {
  composerRef: Ref<ComposerHandle>;
  replying: boolean;
  agentKind: AgentKind;
  focused: boolean;
  model: AgentModelId;
  /** More toolbar buttons (a focused chat's "show saved strokes") */
  extraTools?: ReactNode;
  autoFocus: boolean;
  priorAttachmentChars: number;
  priorImageCount: number;
  onSend: (message: ComposerMessage) => void;
  onStop: () => void;
  onModelChange: (model: AgentModelId) => void;
}) {
  return (
    <ChatComposer
      ref={composerRef}
      canQueue
      busy={replying}
      onStop={onStop}
      stopLabel={agentKind === 'gesture_creator' ? 'Cancel attempt' : 'Stop'}
      onSend={onSend}
      mentions={focused ? 'none' : AGENT_MENTIONS[agentKind]}
      priorAttachmentChars={priorAttachmentChars}
      priorImageCount={priorImageCount}
      placeholder={(focused ? FOCUSED_PLACEHOLDERS : PLACEHOLDERS)[agentKind]}
      toolbar={
        <>
          <ModelPicker value={model} onChange={onModelChange} disabled={replying} />
          {extraTools}
        </>
      }
      autoFocus={autoFocus}
    />
  );
}

export function AgentChat({
  data,
  fetchedAt,
  variant = 'page',
  headerStart,
  onGestureSaved,
  lessonEditor
}: {
  data: AgentChatData;
  fetchedAt: number;
  /** `panel`: embedded beside the gesture or lesson editor (compact header, no history drawer) */
  variant?: 'page' | 'panel';
  /** Leading header content in the panel (its back-to-list button) */
  headerStart?: ReactNode;
  onGestureSaved?: (gestureId: number) => void;
  /** The lesson editor beside the panel */
  lessonEditor?: LessonEditorLink;
}) {
  const { chat, focus_lesson: focusLesson } = data;
  const focusGestureId = chat.focus_gesture_id;
  const focusFontFamily = chat.focus_font_family;
  const focused = focusGestureId !== null || focusLesson !== null;
  const panel = variant === 'panel';
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [model, setModel] = useState<AgentModelId>(() =>
    coerceAgentModelId(chat.model, AGENT_KIND_META[chat.agent_kind].defaultModel)
  );
  const [contextOpen, setContextOpen] = useState(false);
  const [scrollToBottomTick, setScrollToBottomTick] = useState(0);

  const transport = useMemo(
    () =>
      new DefaultChatTransport<AgentUIMessage>({
        api: '/api/agents/chat',
        // Only the new message plus the per-request model: history is loaded server-side.
        prepareSendMessagesRequest: ({ id, messages, body }) => ({
          body: { ...body, id, message: messages.at(-1) }
        })
      }),
    []
  );

  const refreshSidebar = () => {
    void queryClient.invalidateQueries({ queryKey: trpc.agents.list_chats.queryKey() });
    void queryClient.invalidateQueries(trpc.agents.list_lesson_chats.pathFilter());
  };

  /**
   * This view streamed the latest reply to its end (or stopped it), so its copy is current. When
   * the stream broke instead, the reply carries on server-side and the saved copy takes over.
   */
  const [ownsReply, setOwnsReply] = useState(() => hasPendingMessage(chat.id));
  /** When this view last sent or finished a reply: older fetches never replace its messages. */
  const localAt = useRef(0);

  const { messages, sendMessage, setMessages, status, stop, error, regenerate } =
    useChat<AgentUIMessage>({
      id: chat.id,
      messages: data.messages,
      transport,
      onFinish: ({ isError, isDisconnect }) => {
        localAt.current = Date.now();
        if (isError || isDisconnect) setOwnsReply(false);
        refreshSidebar();
        // Title + streaming flag land with the save; pick up the fresh chat state.
        void queryClient.invalidateQueries({
          queryKey: trpc.agents.get_chat.queryKey({ id: chat.id })
        });
        // The title is saved as the stream closes; pick it up a moment later too.
        setTimeout(refreshSidebar, 1_500);
      }
    });

  const busy = status === 'submitted' || status === 'streaming';
  /** A reply this view isn't streaming is still running on the server (reload, other tab…). */
  const backgroundReply = !busy && !!chat.streaming && !ownsReply;
  const replying = busy || backgroundReply;

  const markSent = () => {
    localAt.current = Date.now();
    setOwnsReply(true);
    setScrollToBottomTick((tick) => tick + 1);
  };

  useEffect(() => {
    const pending = takePendingMessage(chat.id);
    if (pending) {
      localAt.current = Date.now();
      const parts = toUserParts(withFocusLesson(pending, focusLesson));
      void sendMessage({ parts }, { body: { model } });
    }
  }, [chat.id, focusLesson, model, sendMessage]);

  const sendNow = (message: ComposerMessage) => {
    markSent();
    const first = messages.length === 0;
    const parts = toUserParts(first ? withFocusLesson(message, focusLesson) : message);
    void sendMessage({ parts }, { body: { model } });
  };

  const queue = useMessageQueue({ idle: !replying, status, send: sendNow });
  const composerRef = useRef<ComposerHandle>(null);

  /** The draft editor's edit: sent straight away (its Send waits for the agent to finish). */
  const sendDraftEdit = (edit: DraftEditData, note: string) => {
    if (replying) return;
    queue.resume();
    markSent();
    const parts: AgentUIMessage['parts'] = [{ type: 'data-draft_edit', data: edit }];
    if (note) parts.push({ type: 'text', text: note });
    void sendMessage({ parts }, { body: { model } });
  };

  /** Saved strokes the admin chose to show (focused chats): sent straight away when idle. */
  const sendSavedView = (view: SavedViewData, note: string) => {
    if (replying) return;
    queue.resume();
    markSent();
    const parts: AgentUIMessage['parts'] = [{ type: 'data-saved_view', data: view }];
    if (note) parts.push({ type: 'text', text: note });
    void sendMessage({ parts }, { body: { model } });
  };

  /** Composer / suggestion send: straight out when idle, queued while the agent works. */
  const send = (message: ComposerMessage) => {
    if (replying) return queue.enqueue(message);
    queue.resume();
    sendNow(message);
  };

  const stopOnServer = useMutation(trpc.agents.stop_reply.mutationOptions());

  /** Stop button / Send now: the reply runs on the server, so it is stopped there. */
  const stopReply = async () => {
    queue.pause();
    stopOnServer.mutate({ id: chat.id });
    await stop();
  };

  /** Interrupt the current reply and send a queued message in its place. */
  const sendQueuedNow = async (id: string) => {
    const message = queue.take(id);
    if (!message) return;
    if (replying) await stopReply();
    queue.resume();
    sendNow(message);
  };

  const editQueued = (id: string) => {
    const message = queue.take(id);
    if (message) composerRef.current?.restore(message);
  };

  // The saved conversation moved on without this view streaming it: a reply running server-side
  // after a reload, tab switch or dropped connection (saved after every step), or one that
  // finished elsewhere. Adopt it unless it is older than what this view already shows.
  useEffect(() => {
    if (busy || fetchedAt <= localAt.current) return;
    // Our own reply is still being saved: the stored copy may be a step behind.
    if (data.chat.streaming && ownsReply) return;
    if (conversationKey(data.messages) === conversationKey(messages)) return;
    setMessages(data.messages);
  }, [busy, fetchedAt, data.chat.streaming, data.messages, ownsReply, messages, setMessages]);

  const empty = messages.length === 0 && !busy;
  const latestDraft = useMemo(() => latestDraftId(messages), [messages]);
  // Attached text already in the chat and its queue: the server caps it per chat.
  const sentAttachmentChars = useMemo(() => totalChatAttachmentChars(messages), [messages]);
  const priorAttachmentChars =
    sentAttachmentChars +
    queue.queue.reduce(
      (sum, item) =>
        sum + item.message.attachments.reduce((chars, file) => chars + file.content.length, 0),
      0
    );
  // Images too (the server caps them per chat).
  const sentImageCount = useMemo(() => countImageAttachments(messages), [messages]);
  const priorImageCount =
    sentImageCount + queue.queue.reduce((sum, item) => sum + item.message.images.length, 0);

  /** A queued message thrown away: its uploaded images will never be sent. */
  const removeQueued = (id: string) => {
    const message = queue.take(id);
    if (message) discardImageUploads(message.images);
  };

  return (
    <AgentChatProvider
      value={{
        chatId: chat.id,
        agentKind: chat.agent_kind,
        replying,
        latestDraftId: latestDraft,
        sendDraftEdit,
        focusGestureId,
        sendSavedView,
        onGestureSaved,
        lessonEditor
      }}
    >
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex items-center gap-2 border-b border-border/70 px-3 py-2">
          {panel ? headerStart : <MobileHistoryButton />}
          <AgentKindIcon kind={chat.agent_kind} size="md" />
          <h1 className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
            {chat.title || 'New chat'}
            {panel ? null : (
              <span className="ml-2 text-xs font-normal text-muted-foreground">
                {focused ? 'Focused' : AGENT_KIND_META[chat.agent_kind].label}
              </span>
            )}
          </h1>
          <ChatCost messages={messages} />
          <Button
            variant="outline"
            size={panel ? 'icon-sm' : 'sm'}
            aria-label="Context"
            onClick={() => setContextOpen(true)}
          >
            <LibraryBigIcon />
            {panel ? null : 'Context'}
          </Button>
        </header>
        {focusGestureId === null ? null : (
          <FocusBar
            gestureId={focusGestureId}
            fontFamily={focusFontFamily}
            messages={messages}
            compact={panel}
          />
        )}
        {focusLesson ? (
          <LessonFocusBar lesson={focusLesson} chatId={chat.id} compact={panel} />
        ) : null}
        <BackgroundReplyNotice show={backgroundReply} />

        <div className="relative min-h-0 flex-1">
          <TimelineSwitch
            empty={empty}
            messages={messages}
            busy={busy}
            replying={replying}
            status={status}
            error={error}
            scrollToBottomTick={scrollToBottomTick}
            agentKind={chat.agent_kind}
            suggestions={focusLesson ? LESSON_SUGGESTIONS : AGENT_SUGGESTIONS[chat.agent_kind]}
            onSend={send}
            onRetry={() => {
              queue.resume();
              markSent();
              void regenerate({ body: { model } });
            }}
          />
        </div>

        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 pb-4">
          <QueuedMessages
            queue={queue.queue}
            paused={queue.paused && !replying}
            onEdit={editQueued}
            onSendNow={(id) => void sendQueuedNow(id)}
            onRemove={removeQueued}
          />
          <ComposerBar
            composerRef={composerRef}
            replying={replying}
            agentKind={chat.agent_kind}
            focused={focused}
            extraTools={
              focusGestureId === null ? null : (
                <SavedViewButton
                  gestureId={focusGestureId}
                  fontFamily={focusFontFamily}
                  disabled={replying}
                />
              )
            }
            autoFocus={!panel}
            priorAttachmentChars={priorAttachmentChars}
            priorImageCount={priorImageCount}
            model={model}
            onSend={send}
            onStop={() => void stopReply()}
            onModelChange={setModel}
          />
        </div>
      </div>

      <ContextDialog
        open={contextOpen}
        onOpenChange={setContextOpen}
        agentKind={chat.agent_kind}
        focusGestureId={focusGestureId}
        focusFontFamily={focusFontFamily}
        focusLessonId={chat.focus_lesson_id}
      />
    </AgentChatProvider>
  );
}
