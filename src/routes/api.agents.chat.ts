import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/api/agents/chat')({
  server: {
    handlers: {
      POST: async ({ request }) => (await import('~/api/http/agents_chat')).handleChat(request)
    }
  }
});
