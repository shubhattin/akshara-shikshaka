import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/api/agents/steer')({
  server: {
    handlers: {
      POST: async ({ request }) => (await import('~/api/http/agents_steer')).handleSteer(request)
    }
  }
});
