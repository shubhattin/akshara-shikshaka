import { createFileRoute } from '@tanstack/react-router';
import { Effect } from 'effect';
import { z } from 'zod';
import { agent_model_id_schema } from '~/agents/models';
import { prepareSteerGestureRun } from '~/agents/server/gesture_review';
import { startAgentTurn } from '~/agents/server/run_turn';
import { enqueueBackground } from '~/effect/background';
import { runRouteEffect } from '~/effect/run';
import { getServerUserSession$ } from '~/lib/get_auth_from_cookie';
import { isSameOriginRequest } from '~/lib/same_origin';

const body_schema = z.object({
  gesture_id: z.int().positive(),
  chat_id: z.string().min(1).max(64).nullable().optional(),
  text: z.string().trim().min(1).max(2000),
  model: agent_model_id_schema.optional()
});

/**
 * Start a background Gesture Creator turn from the Review Dialog. Lives under `/api/agents/**`
 * so it receives the 800s `maxDuration` in `vite.config.ts` and surfaces validation/conflict
 * errors synchronously before returning.
 */
async function handleSteer(request: Request): Promise<Response> {
  if (!isSameOriginRequest(request)) {
    return new Response('Cross-site request rejected', { status: 403 });
  }
  const session = await getServerUserSession$();
  const user = session?.user;
  if (user?.role !== 'admin') return new Response('Forbidden', { status: 403 });

  const parsed = body_schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: 'Invalid request' }, { status: 400 });

  return runRouteEffect(
    Effect.gen(function* () {
      const prepared = yield* prepareSteerGestureRun({
        gestureId: parsed.data.gesture_id,
        chatId: parsed.data.chat_id,
        text: parsed.data.text,
        model: parsed.data.model,
        userId: user.id
      });
      const turn = yield* startAgentTurn({
        chatId: prepared.chatId,
        message: prepared.message,
        model: prepared.model,
        withClientStream: false
      });
      yield* enqueueBackground(() =>
        turn.done.then((outcome) => {
          if (outcome.error) {
            console.error('[agents.steer] turn failed', {
              gestureId: parsed.data.gesture_id,
              chatId: prepared.chatId,
              error: outcome.error
            });
          }
        })
      );
      return Response.json({ chat_id: prepared.chatId });
    }),
    { onSuccess: (response) => response }
  );
}

export const Route = createFileRoute('/api/agents/steer')({
  server: {
    handlers: {
      POST: ({ request }) => handleSteer(request)
    }
  }
});
