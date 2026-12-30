import { createFileRoute } from '@tanstack/react-router';
import { BatchesPage } from '~/components/pages/agents/batches/BatchesPage';
import { parseBatchTab, type BatchTab } from '~/components/pages/agents/batches/batch_kind';

type BatchesSearch = {
  /** What the batches make; left out, the kind looked at last */
  kind?: BatchTab;
};

const parseBatchesSearch = (search: { kind?: unknown }): BatchesSearch => ({
  kind: parseBatchTab(search.kind)
});

export const Route = createFileRoute('/admin/agents/batches/')({
  validateSearch: parseBatchesSearch,
  component: RouteComponent
});

function RouteComponent() {
  const { kind } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <BatchesPage
      kind={kind}
      onKindChange={(next) => void navigate({ search: { kind: next }, replace: true })}
    />
  );
}
