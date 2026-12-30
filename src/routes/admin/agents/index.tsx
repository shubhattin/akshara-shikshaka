import { createFileRoute } from '@tanstack/react-router';
import { NewChatPanel } from '~/components/pages/agents/NewChatPanel';
import { parseInteger } from '~/lib/parse_integer';

type NewChatSearch = {
  /** Start a chat focused on this gesture (from its hub or the editor) */
  focus?: number;
  /** Start a Word Creator chat focused on this lesson */
  focusLesson?: number;
};

const parseNewChatSearch = (search: { focus?: unknown; focusLesson?: unknown }): NewChatSearch => ({
  focus: parseInteger(search.focus, 1),
  focusLesson: parseInteger(search.focusLesson, 1)
});

export const Route = createFileRoute('/admin/agents/')({
  validateSearch: parseNewChatSearch,
  component: RouteComponent
});

function RouteComponent() {
  const { focus, focusLesson } = Route.useSearch();
  return (
    <NewChatPanel
      key={`${focus ?? ''}:${focusLesson ?? ''}`}
      initialFocusId={focus}
      initialFocusLessonId={focusLesson}
    />
  );
}
