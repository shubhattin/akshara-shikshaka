import { useState } from 'react';
import { AgentKindIcon } from '../AgentKindIcon';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import {
  ArrowLeftIcon,
  BookOpenIcon,
  ImageIcon,
  LayersIcon,
  MoreHorizontalIcon,
  PanelLeftIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  SparklesIcon,
  SplineIcon,
  Trash2Icon
} from 'lucide-react';
import { useTRPC } from '~/api/client';
import { Button } from '~/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '~/components/ui/dropdown-menu';
import { InputGroup, InputGroupAddon, InputGroupInput } from '~/components/ui/input-group';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '~/components/ui/sheet';
import { Skeleton } from '~/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '~/components/ui/tabs';
import type { AgentKind } from '~/agents/agent_kinds';
import { useStoredValue } from '~/hooks/use_stored_value';
import { cn } from '~/lib/utils';
import { fontLabel } from '~/state/font_scripts';
import { get_script_from_id } from '~/state/lang_list';
import { FontPill } from '../gesture_hub/FontPill';
import { useReviewDialog } from '../review/ReviewDialogContext';
import { LessonPill } from '../word/LessonPill';
import { DeleteChatDialog, RenameChatDialog } from './ChatActionsDialogs';
import { groupChatsByDate } from './chat_groups';
import { freeChats, type SidebarChat } from './gesture_groups';
import { GestureTree } from './GestureTree';
import { hasActiveBatchRun } from './sidebar_tree';

type ChatRef = { id: string; title: string };

type ListedChat = SidebarChat & {
  agent_kind: AgentKind;
  /** The lesson a focused Word Creator chat works on */
  focus_lesson_id: number | null;
  focus_lesson_text: string | null;
  focus_lesson_category: string | null;
};

type SidebarTab = 'gestures' | 'chats';

const TAB_KEY = 'agents_sidebar_tab';

/** One chat in the sidebar: its link, a pulse while it replies, and rename / delete. */
function ChatRow({
  chat,
  active,
  onNavigate,
  onRename,
  onDelete,
  showKind = true
}: {
  chat: ListedChat;
  active: boolean;
  onNavigate?: () => void;
  onRename: (chat: ChatRef) => void;
  onDelete: (chat: ChatRef) => void;
  showKind?: boolean;
}) {
  return (
    <li className="group/chat relative">
      <Link
        to="/admin/agents/$chatId"
        params={{ chatId: chat.id }}
        onClick={onNavigate}
        className={cn(
          'flex items-center gap-2 rounded-lg py-1.5 pr-8 pl-2 text-sm no-underline transition-colors',
          active
            ? 'bg-muted font-medium text-foreground'
            : 'text-foreground/80 hover:bg-muted/60 hover:text-foreground'
        )}
      >
        {showKind ? <AgentKindIcon kind={chat.agent_kind} /> : null}
        <span className="min-w-0 flex-1 truncate">{chat.title || 'New chat'}</span>
        {chat.focus_font_family ? (
          <FontPill font={chat.focus_font_family} short className="px-1 text-[10px]" />
        ) : null}
        {chat.focus_lesson_text ? (
          <LessonPill text={chat.focus_lesson_text} category={chat.focus_lesson_category} />
        ) : null}
        {chat.streaming ? (
          <span
            title="Replying in the background"
            className="size-1.5 shrink-0 animate-pulse rounded-full bg-primary"
          />
        ) : null}
      </Link>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Actions for ${chat.title || 'chat'}`}
              className="absolute top-1/2 right-1 -translate-y-1/2 opacity-0 group-hover/chat:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 pointer-coarse:opacity-100"
            />
          }
        >
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-36">
          <DropdownMenuItem onClick={() => onRename(chat)}>
            <PencilIcon />
            Rename
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => onDelete(chat)}>
            <Trash2Icon />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

function matchesSearch(chat: ListedChat, needle: string) {
  if (!needle) return true;
  const script =
    chat.focus_script_id === null ? '' : (get_script_from_id(chat.focus_script_id) ?? '');
  const font = chat.focus_font_family ? fontLabel(chat.focus_font_family) : '';
  return [
    chat.title || 'new chat',
    chat.focus_text ?? '',
    chat.focus_text_key ?? '',
    script,
    font,
    chat.focus_lesson_text ?? '',
    chat.focus_lesson_category ?? ''
  ]
    .join(' ')
    .toLowerCase()
    .includes(needle);
}

const parseTab = (stored: string | null): SidebarTab | null =>
  stored === 'gestures' || stored === 'chats' ? stored : null;

function ChatHistory({ onNavigate }: { onNavigate?: () => void }) {
  const trpc = useTRPC();
  const params = useParams({ strict: false });
  const queryClient = useQueryClient();
  const { openNewBatch, openNewWordBatch, openNewImageBatch, activeGestureId } = useReviewDialog();

  const chats_q = useQuery(
    trpc.agents.list_chats.queryOptions(undefined, {
      refetchInterval: (query) => (query.state.data?.some((chat) => chat.streaming) ? 3000 : false)
    })
  );
  const anyStreaming = chats_q.data?.some((chat) => chat.streaming) ?? false;
  const gestures_q = useQuery(
    trpc.agents.sidebar_gestures.queryOptions(undefined, {
      refetchInterval: (query) =>
        anyStreaming || query.state.data?.gestures.some(hasActiveBatchRun) ? 5000 : false
    })
  );
  const refreshing = chats_q.isFetching || gestures_q.isFetching;
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: trpc.agents.list_chats.queryKey() });
    void queryClient.invalidateQueries({ queryKey: trpc.agents.sidebar_gestures.queryKey() });
    void queryClient.invalidateQueries({ queryKey: trpc.agents.list_batches.queryKey() });
    void queryClient.invalidateQueries({ queryKey: trpc.agents.list_word_batches.queryKey() });
    void queryClient.invalidateQueries({ queryKey: trpc.agents.list_image_batches.queryKey() });
    void queryClient.invalidateQueries({
      queryKey: trpc.agents.staged_image_queue_summary.queryKey()
    });
  };
  const [search, setSearch] = useState('');
  const [renaming, setRenaming] = useState<ChatRef | null>(null);
  const [deleting, setDeleting] = useState<ChatRef | null>(null);

  const all: ListedChat[] = chats_q.data ?? [];
  const activeChat = all.find((chat) => chat.id === params.chatId);
  const [storedTab, storeTab] = useStoredValue(TAB_KEY);
  const pickedTab = parseTab(storedTab);
  const tab: SidebarTab =
    pickedTab ??
    (activeChat?.focus_gesture_id != null || activeGestureId !== null ? 'gestures' : 'chats');
  const pickTab = (next: SidebarTab) => storeTab(next);

  const needle = search.trim().toLowerCase();
  const chats = all.filter((chat) => matchesSearch(chat, needle));
  const free = needle ? chats : freeChats(chats);
  const rowProps = { onNavigate, onRename: setRenaming, onDelete: setDeleting };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-2 px-3 pb-2">
        <div className="-ml-1 flex items-center gap-0.5">
          <Button
            render={<Link to="/admin" />}
            nativeButton={false}
            variant="ghost"
            size="sm"
            className="mr-auto justify-start text-muted-foreground"
          >
            <ArrowLeftIcon />
            Admin
          </Button>
          <Button
            render={<Link to="/lessons" />}
            nativeButton={false}
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            title="Lessons"
          >
            <BookOpenIcon />
            Lessons
          </Button>
          <Button
            render={<Link to="/gestures" />}
            nativeButton={false}
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            title="Gestures"
          >
            <SplineIcon />
            Gestures
          </Button>
        </div>
        <div className="flex gap-1.5">
          <Button
            render={<Link to="/admin/agents" onClick={onNavigate} />}
            nativeButton={false}
            variant="outline"
            size="sm"
            className="flex-1 justify-start"
          >
            <PlusIcon />
            Chat
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="sm" title="Start a new batch run" />}>
              <SparklesIcon />
              Batch
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuItem
                onClick={() => {
                  onNavigate?.();
                  openNewBatch();
                }}
              >
                <SplineIcon />
                Trace gestures
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  onNavigate?.();
                  openNewWordBatch();
                }}
              >
                <BookOpenIcon />
                Find lesson words
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  onNavigate?.();
                  openNewImageBatch();
                }}
              >
                <ImageIcon />
                Generate word images
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            render={<Link to="/admin/agents/batches" onClick={onNavigate} />}
            nativeButton={false}
            variant="outline"
            size="icon-sm"
            aria-label="Batches"
            title="Batches"
          >
            <LayersIcon />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Refresh"
            title="Refresh chats, gestures and batches"
            onClick={refresh}
          >
            <RefreshCwIcon className={cn(refreshing && 'animate-spin')} />
          </Button>
        </div>
        <InputGroup className="h-8">
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
            placeholder="Search chats, gestures, lessons"
            aria-label="Search chats, gestures and lessons"
          />
        </InputGroup>
        <Tabs
          value={tab}
          onValueChange={(value) => pickTab(value === 'chats' ? 'chats' : 'gestures')}
        >
          <TabsList className="w-full">
            <TabsTrigger value="gestures">Gestures</TabsTrigger>
            <TabsTrigger value="chats">Chats</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      <nav aria-label="Chat history" className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {chats_q.isPending ? (
          <div className="flex flex-col gap-1.5 px-1">
            {Array.from({ length: 6 }, (_, index) => (
              <Skeleton key={index} className="h-8 w-full" />
            ))}
          </div>
        ) : tab === 'gestures' ? (
          gestures_q.data ? (
            <GestureTree
              gestures={gestures_q.data.gestures}
              categories={gestures_q.data.categories}
              chats={all}
              needle={needle}
              activeChatId={params.chatId}
              activeGestureId={activeGestureId}
              activeBatchId={params.batchId ? Number(params.batchId) : undefined}
              onNavigate={onNavigate}
              renderChat={(chat) => {
                const listed = all.find((c) => c.id === chat.id);
                return listed ? (
                  <ChatRow
                    key={listed.id}
                    chat={listed}
                    active={listed.id === params.chatId}
                    showKind={false}
                    {...rowProps}
                  />
                ) : null;
              }}
            />
          ) : (
            <div className="flex flex-col gap-1.5 px-1">
              {Array.from({ length: 6 }, (_, index) => (
                <Skeleton key={index} className="h-8 w-full" />
              ))}
            </div>
          )
        ) : free.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-muted-foreground">
            {needle ? 'No chats match.' : 'No chats yet.'}
          </p>
        ) : (
          groupChatsByDate(free).map((group) => (
            <section key={group.label} className="mb-3">
              <h2 className="px-2 pb-1 text-xs font-medium text-muted-foreground">{group.label}</h2>
              <ul className="flex flex-col gap-0.5">
                {group.chats.map((chat) => (
                  <ChatRow
                    key={chat.id}
                    chat={chat}
                    active={params.chatId === chat.id}
                    {...rowProps}
                  />
                ))}
              </ul>
            </section>
          ))
        )}
      </nav>

      {renaming ? (
        <RenameChatDialog key={renaming.id} chat={renaming} onClose={() => setRenaming(null)} />
      ) : null}
      <DeleteChatDialog chat={deleting} onClose={() => setDeleting(null)} />
    </div>
  );
}

/** Chat history beside the conversation (md and up). */
export function AgentsSidebar() {
  return (
    <aside className="hidden w-80 shrink-0 flex-col border-r border-border/70 bg-muted/20 pt-3 md:flex">
      <ChatHistory />
    </aside>
  );
}

/**
 * Opens the chat history in a sheet on small screens. A base-ui sheet (not the vaul drawer) so the
 * row menus and the rename/delete dialogs nest inside it: vaul's modal layer made the portaled
 * base-ui popups unclickable and dismissed itself on any tap in them.
 */
export function MobileHistoryButton() {
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger
        render={
          <Button variant="ghost" size="icon-sm" aria-label="Chat history" className="md:hidden" />
        }
      >
        <PanelLeftIcon />
      </SheetTrigger>
      <SheetContent side="left" className="gap-0 pt-3">
        <SheetTitle className="px-4 pb-2 text-sm font-semibold">Chats</SheetTitle>
        <ChatHistory onNavigate={() => setOpen(false)} />
      </SheetContent>
    </Sheet>
  );
}
