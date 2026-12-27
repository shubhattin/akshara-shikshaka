import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/api/agents/transcribe')({
  server: {
    handlers: {
      POST: async ({ request }) =>
        (await import('~/api/http/agents_transcribe')).handleTranscribe(request)
    }
  }
});
