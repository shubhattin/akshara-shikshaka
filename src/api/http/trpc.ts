import { fetchRequestHandler } from '@trpc/server/adapters/fetch';

import { waitUntil } from '@vercel/functions';
import { appRouter } from '~/api/trpc_router';
import { createContext } from '~/api/context';
import { resolveSiteUrl } from '~/effect/config';
import { reportSwallowedFailure, wasReported } from '~/effect/posthog_error';
import { sameOriginOnly } from '~/lib/same_origin';

export function handleTrpc(request: Request) {
  return fetchRequestHandler({
    endpoint: '/api/trpc',
    req: request,
    router: appRouter,
    createContext: () => createContext(),
    // what `runTrpcEffect` never saw: the context, plain resolver code, the response's encoding
    onError: ({ error }) => {
      if (error.code !== 'INTERNAL_SERVER_ERROR' || wasReported(error)) return;
      waitUntil(reportSwallowedFailure(error.cause ?? error, 'trpc'));
    }
  });
}

/**
 * Mutations come only from this site's own pages. The auth cookie is `SameSite=None`, so a page
 * on another site could otherwise submit a form here with an admin's cookie (tRPC takes
 * `multipart/form-data` mutations). Queries stay open: they change nothing and a cross-site page
 * can't read their answers.
 */
export const handleTrpcMutation = sameOriginOnly(handleTrpc, resolveSiteUrl(process.env));
