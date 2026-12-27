import { createFileRoute } from '@tanstack/react-router';
import { NewChatPanel } from '~/components/pages/agents/NewChatPanel';
import { parseInteger } from '~/lib/parse_integer';

type NewChatSearch = {
  /** Start a chat focused on this gesture (from its hub or the editor) */
  focus?: number;
};

const parseNewChatSearch = (search: { focus?: unknown }): NewChatSearch => ({
  focus: parseInteger(search.focus, 1)
});

export const Route = createFileRoute('/admin/agents/')({
  validateSearch: parseNewChatSearch,
  component: RouteComponent
});

function RouteComponent() {
  const { focus } = Route.useSearch();
  return <NewChatPanel key={focus ?? 'free'} initialFocusId={focus} />;
}
