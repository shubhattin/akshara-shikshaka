'use client';

import { useState, type ComponentProps } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useRouter } from '@tanstack/react-router';
import { Provider as JotaiProvider } from 'jotai';
import { RotateCcwIcon, SparklesIcon, TriangleAlertIcon } from 'lucide-react';
import { IoMdArrowRoundBack } from 'react-icons/io';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import { agentPanelFallback, EditorWithPanel } from '~/components/editor/EditorWithPanel';
import type { LessonEditorLink } from '~/components/pages/agents/chat/agent_chat_context';
import type { LessonPanelView } from '~/components/pages/agents/lesson_hub/LessonAgentPanel';
import { useRefreshLesson } from '~/components/pages/agents/lesson_hub/use_refresh_lesson';
import TextLessonAddEdit from '~/components/pages/lesson_add_edit/TextLessonAddEdit';
import { useLessonSession } from '~/components/pages/lesson_add_edit/use_lesson_session';
import { Button } from '~/components/ui/button';
import { deferredComponent, usePreloadWhenIdle } from '~/lib/deferred_component';

// The chat (AI SDK, markdown) weighs more than the editor: downloaded once the editor is up.
const LessonAgentPanel = deferredComponent(
  async () =>
    (await import('~/components/pages/agents/lesson_hub/LessonAgentPanel')).LessonAgentPanel
);

type EditorProps = ComponentProps<typeof TextLessonAddEdit>;

type LessonEditData = EditorProps['text_lesson_info'] & {
  gestures: { text_gesture: EditorProps['gestures_list'][number] }[];
  words: EditorProps['words'];
};

/** The lesson has newer words than the editor, which kept its unsaved edits. */
function NewerWordsBanner({
  revision,
  applied,
  onReload
}: {
  revision: number;
  /** They came from the panel here, not from elsewhere */
  applied: boolean;
  onReload: () => void;
}) {
  return (
    <div
      role="alert"
      className="sticky top-2 z-20 mx-2 mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/50 bg-amber-50 px-3 py-2 text-sm text-amber-900 shadow-sm dark:bg-amber-950 dark:text-amber-200"
    >
      <TriangleAlertIcon className="size-4 shrink-0" />
      <p className="min-w-52 flex-1">
        {applied
          ? `Words saved to the lesson (rev ${revision}).`
          : `The lesson was changed elsewhere (rev ${revision}).`}{' '}
        This editor still has your unsaved edits and cannot save them over it. Reload to see the
        lesson as it is now; that discards your edits.
      </p>
      <Button size="sm" variant="outline" onClick={onReload}>
        <RotateCcwIcon />
        Reload
      </Button>
    </div>
  );
}

export default function LessonEditClient({
  lesson,
  agent
}: {
  lesson: LessonEditData;
  /** The agent panel's view (from the URL), or closed */
  agent: LessonPanelView | undefined;
}) {
  const { gestures, words, ...text_lesson_info } = lesson;
  const { id } = lesson;
  const trpc = useTRPC();
  const router = useRouter();
  const navigate = useNavigate();
  const refreshLesson = useRefreshLesson();
  usePreloadWhenIdle(LessonAgentPanel);
  const session = useLessonSession(lesson.revision);
  /** The newest revision words applied in the panel made */
  const [applied, setApplied] = useState(0);
  const chats_q = useQuery(trpc.agents.list_lesson_chats.queryOptions({ lesson_id: id }));
  const focusedChats = chats_q.data?.filter((chat) => chat.focused).length ?? 0;

  const setAgent = (next: LessonPanelView | undefined) =>
    void navigate({
      to: '/lessons/edit/$id',
      params: { id: String(id) },
      search: { agent: next },
      replace: true,
      resetScroll: false
    });

  const loadLatest = async () => {
    await router.invalidate();
    session.restart();
  };

  /** What the editor holds is on the server, now at `revision` */
  const syncRevision = (revision: number) => {
    session.markSaved(revision);
    refreshLesson(id, revision);
  };

  const editor: LessonEditorLink = {
    lessonId: id,
    expectedRevision: Math.max(lesson.revision, session.held, applied),
    isDirty: session.isDirty,
    onWordsApplied: ({ revision }) => {
      setApplied(revision);
      if (session.isDirty()) {
        toast.warning('The editor still has your unsaved edits, without the new words.', {
          id: 'lesson_newer_words',
          duration: 20_000,
          action: { label: 'Discard & reload', onClick: () => void loadLatest() }
        });
      }
      // a clean editor starts again with the new words; one with edits keeps them (and says so)
      void router.invalidate();
    },
    onReloadLesson: () => router.invalidate()
  };

  return (
    <EditorWithPanel
      panel={
        agent ? (
          <LessonAgentPanel
            fallback={agentPanelFallback}
            view={agent}
            onViewChange={setAgent}
            onClose={() => setAgent(undefined)}
            editor={editor}
          />
        ) : null
      }
      onClose={() => setAgent(undefined)}
      widthKey="lesson_agent_panel_width"
    >
      <div className="pb-28">
        <div className="my-2 mb-4 flex items-center gap-2 px-2">
          <Link to="/lessons" className="flex flex-1 items-center gap-1 text-lg font-semibold">
            <IoMdArrowRoundBack className="inline-block text-xl" />
            Text Lesson List
          </Link>
          {agent ? null : (
            <Button variant="outline" size="sm" onClick={() => setAgent('list')}>
              <SparklesIcon />
              Word Agent
              {chats_q.data?.length ? (
                <span className="rounded bg-muted px-1 text-xs">{chats_q.data.length}</span>
              ) : null}
            </Button>
          )}
        </div>
        {session.outdated ? (
          <NewerWordsBanner
            revision={lesson.revision}
            applied={applied === lesson.revision}
            onReload={() => void loadLatest()}
          />
        ) : null}
        {/* A newer version starts a fresh editor, history included. */}
        <JotaiProvider key={`edit-lesson-${id}-${session.key}`}>
          <TextLessonAddEdit
            gestures_list={gestures.map((gesture) => gesture.text_gesture)}
            words={words}
            text_lesson_info={text_lesson_info}
            onDirtyChange={session.onDirtyChange}
            onSaved={syncRevision}
            onImageRevisionSync={syncRevision}
            onReloadLesson={() => void loadLatest()}
            focusedChats={focusedChats}
          />
        </JotaiProvider>
      </div>
    </EditorWithPanel>
  );
}
