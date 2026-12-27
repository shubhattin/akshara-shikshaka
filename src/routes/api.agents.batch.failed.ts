import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/api/agents/batch/failed')({
  server: {
    handlers: {
      POST: async ({ request }) =>
        (await import('~/api/http/agents_batch_failed')).handleBatchFailed(request)
    }
  }
});
