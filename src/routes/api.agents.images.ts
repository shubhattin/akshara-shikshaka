import { createFileRoute } from '@tanstack/react-router';
import { MAX_STORED_IMAGE_BYTES } from '~/agents/image_attachments';
import {
  agentImageUrl,
  discardAgentImage,
  uploadAgentImage
} from '~/agents/server/image_attachments';
import { runRouteEffect } from '~/effect/run';
import { getServerUserSession$ } from '~/lib/get_auth_from_cookie';
import { resolveSiteUrl } from '~/effect/config';
import { isSameOriginRequest } from '~/lib/same_origin';

/** Room for the multipart envelope around an image at the stored-size cap. */
const MAX_UPLOAD_BODY_BYTES = MAX_STORED_IMAGE_BYTES + 64 * 1024;

/** Admin-only (the chat route's guard); mutations also refuse cross-site requests. */
async function guard(request: Request, mutation: boolean): Promise<Response | null> {
  if (mutation && !isSameOriginRequest(request, resolveSiteUrl(process.env))) {
    return new Response('Cross-site request rejected', { status: 403 });
  }
  const session = await getServerUserSession$();
  if (session?.user?.role !== 'admin') return new Response('Forbidden', { status: 403 });
  return null;
}

/** Upload an image the browser resized (multipart `image`) → `{ key, mediaType, size }`. */
async function handleUpload(request: Request): Promise<Response> {
  const refused = await guard(request, true);
  if (refused) return refused;
  const length = Number(request.headers.get('content-length') ?? 0);
  if (length > MAX_UPLOAD_BODY_BYTES) {
    return Response.json({ error: 'Image is too large' }, { status: 413 });
  }
  const form = await request.formData().catch(() => null);
  const image = form?.get('image');
  if (!(image instanceof Blob) || image.size === 0) {
    return Response.json({ error: 'No image' }, { status: 400 });
  }
  return runRouteEffect(uploadAgentImage(image));
}

/** Throw away an unsent upload (`?key=`): deleted only while it is still pending. */
async function handleDiscard(request: Request): Promise<Response> {
  const refused = await guard(request, true);
  if (refused) return refused;
  const key = new URL(request.url).searchParams.get('key');
  return runRouteEffect(discardAgentImage(key));
}

/** Show an image (`?key=`): redirects to a short-lived signed URL. */
async function handleDisplay(request: Request): Promise<Response> {
  const refused = await guard(request, false);
  if (refused) return refused;
  const key = new URL(request.url).searchParams.get('key');
  return runRouteEffect(agentImageUrl(key), {
    onSuccess: (url) =>
      new Response(null, {
        status: 302,
        // the signed URL lives 10 minutes: let the browser reuse the redirect for a while
        headers: { Location: url, 'Cache-Control': 'private, max-age=300' }
      })
  });
}

export const Route = createFileRoute('/api/agents/images')({
  server: {
    handlers: {
      POST: ({ request }) => handleUpload(request),
      DELETE: ({ request }) => handleDiscard(request),
      GET: ({ request }) => handleDisplay(request)
    }
  }
});
