import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/api/agents/image-batch/run')({
  server: {
    handlers: {
      POST: async ({ request }) =>
        (await import('~/api/http/agents_image_batch_run')).handleImageBatchRun(request)
    }
  }
});
