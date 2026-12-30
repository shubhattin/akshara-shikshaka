import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { inferRouterOutputs } from '@trpc/server';
import { CrosshairIcon, ExternalLinkIcon } from 'lucide-react';
import { useTRPC } from '~/api/client';
import type { AppRouter } from '~/api/trpc_router';
import { Button } from '~/components/ui/button';
import { WordCountPill } from './LessonPill';

type FocusLesson = NonNullable<inferRouterOutputs<AppRouter>['agents']['get_chat']['focus_lesson']>;

/** The strip under a focused chat's header: the lesson it finds words for, and its editor. */
export function LessonFocusBar({
  lesson,
  chatId,
  compact
}: {
  lesson: FocusLesson;
  chatId: string;
  /** Beside the lesson's own editor: no link to it */
  compact: boolean;
}) {
  const trpc = useTRPC();
  const lesson_q = useQuery(trpc.agents.get_lesson.queryOptions({ lesson_id: lesson.id }));
  return (
    <div className="flex items-center gap-x-3 border-b border-border/70 bg-muted/20 px-3 py-1.5">
      <CrosshairIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
      <span className="flex min-w-0 items-baseline gap-1.5 text-sm">
        <span className="shrink-0 text-lg leading-none font-semibold">{lesson.text}</span>
        <span className="truncate text-xs text-muted-foreground">
          {lesson.category_name ?? 'Uncategorised'} · lesson #{lesson.id}
        </span>
      </span>
      {lesson_q.data ? <WordCountPill count={lesson_q.data.existing_words.length} /> : null}
      {compact ? null : (
        <Button
          variant="ghost"
          size="xs"
          nativeButton={false}
          className="ml-auto"
          render={
            <Link
              to="/lessons/edit/$id"
              params={{ id: String(lesson.id) }}
              // the chat goes on beside the editor
              search={{ agent: `chat:${chatId}` }}
              target="_blank"
            />
          }
        >
          Editor
          <ExternalLinkIcon />
        </Button>
      )}
    </div>
  );
}
