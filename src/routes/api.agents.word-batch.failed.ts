import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/api/agents/word-batch/failed')({
  server: {
    handlers: {
      POST: async ({ request }) =>
        (await import('~/api/http/agents_word_batch_failed')).handleWordBatchFailed(request)
    }
  }
});
