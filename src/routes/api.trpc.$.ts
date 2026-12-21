import { createFileRoute } from '@tanstack/react-router';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';

import { appRouter } from '~/api/trpc_router';
import { createContext } from '~/api/context';
import { resolveSiteUrl } from '~/effect/config';
import { sameOriginOnly } from '~/lib/same_origin';

function trpcHandler(request: Request) {
  return fetchRequestHandler({
    endpoint: '/api/trpc',
    req: request,
    router: appRouter,
    createContext: () => createContext()
  });
}

/**
 * Mutations come only from this site's own pages. The auth cookie is `SameSite=None`, so a page
 * on another site could otherwise submit a form here with an admin's cookie (tRPC takes
 * `multipart/form-data` mutations). Queries stay open: they change nothing and a cross-site page
 * can't read their answers.
 */
const mutationHandler = sameOriginOnly(trpcHandler, resolveSiteUrl(process.env));

export const Route = createFileRoute('/api/trpc/$')({
  server: {
    handlers: {
      GET: ({ request }) => trpcHandler(request),
      POST: ({ request }) => mutationHandler(request),
      PATCH: ({ request }) => mutationHandler(request)
    }
  }
});
