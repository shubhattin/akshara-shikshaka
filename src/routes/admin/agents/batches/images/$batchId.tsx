import { createFileRoute, notFound } from '@tanstack/react-router';
import { ImageBatchPage } from '~/components/pages/agents/image_batches/ImageBatchPage';

export const Route = createFileRoute('/admin/agents/batches/images/$batchId')({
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
  return <ImageBatchPage key={batchId} batchId={Number(batchId)} />;
}
