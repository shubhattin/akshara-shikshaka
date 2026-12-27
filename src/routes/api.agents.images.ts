import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/api/agents/images')({
  server: {
    handlers: {
      POST: async ({ request }) => (await import('~/api/http/agents_images')).handleUpload(request),
      DELETE: async ({ request }) =>
        (await import('~/api/http/agents_images')).handleDiscard(request),
      GET: async ({ request }) => (await import('~/api/http/agents_images')).handleDisplay(request)
    }
  }
});
