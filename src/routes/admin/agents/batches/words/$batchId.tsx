import { createFileRoute, notFound } from '@tanstack/react-router';
import { WordBatchPage } from '~/components/pages/agents/word_batches/WordBatchPage';

export const Route = createFileRoute('/admin/agents/batches/words/$batchId')({
  params: {
    parse: ({ batchId }) => {
      const id = Number(batchId);
      if (!Number.isInteger(id) || id <= 0) throw notFound();
      return { batchId: String(id) };
    }
  },
  component: RouteComponent
});

function RouteComponent() {
  const { batchId } = Route.useParams();
  return <WordBatchPage key={batchId} batchId={Number(batchId)} />;
}
