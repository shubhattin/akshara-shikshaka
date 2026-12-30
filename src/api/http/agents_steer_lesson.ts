import { Effect } from 'effect';
import { z } from 'zod';
import { agent_model_id_schema } from '~/agents/models';
import { startAgentTurn } from '~/agents/server/run_turn';
import { prepareSteerWordBatchItem } from '~/agents/server/word_batches';
import { enqueueBackground } from '~/effect/background';
import { resolveSiteUrl } from '~/effect/config';
import { reportSwallowedFailure } from '~/effect/posthog_error';
import { runRouteEffect } from '~/effect/run';
import { getServerUserSession$ } from '~/lib/get_auth_from_cookie';
import { isSameOriginRequest } from '~/lib/same_origin';

const body_schema = z.object({
  /** The word batch item under review */
  item_id: z.int().positive(),
  /** What the agent should change */
  text: z.string().trim().min(1).max(2000),
  /** Left out: the chat's model, else the batch's */
  model: agent_model_id_schema.optional()
});

/**
 * Start a background Word Creator turn from the lesson review dialog. Its next proposal replaces
 * the item's on the board. Under `/api/agents/**` for the 800s `maxDuration` (see `handleSteer`).
 */
export async function handleSteerLesson(request: Request): Promise<Response> {
  if (!isSameOriginRequest(request, resolveSiteUrl(process.env))) {
    return new Response('Cross-site request rejected', { status: 403 });
  }
  const session = await getServerUserSession$();
  const user = session?.user;
  if (user?.role !== 'admin') return new Response('Forbidden', { status: 403 });

  const parsed = body_schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: 'Invalid request' }, { status: 400 });
  const { item_id, text, model } = parsed.data;

  return runRouteEffect(
    Effect.gen(function* () {
      const prepared = yield* prepareSteerWordBatchItem({
        itemId: item_id,
        text,
        model,
        userId: user.id
      });
      const turn = yield* startAgentTurn({
        chatId: prepared.chatId,
        message: prepared.message,
        model: prepared.model,
        withClientStream: false
      });
      yield* enqueueBackground(async () => {
        const outcome = await turn.done;
        if (outcome.error) {
          await reportSwallowedFailure(outcome.cause, 'agents.steer_lesson', {
            item_id,
            chat_id: prepared.chatId
          });
        }
      });
      return Response.json({ chat_id: prepared.chatId });
    }),
    { onSuccess: (response) => response }
  );
}
