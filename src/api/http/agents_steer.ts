import { Effect } from 'effect';
import { z } from 'zod';
import { agent_model_id_schema } from '~/agents/models';
import { draft_edit_schema } from '~/agents/gesture_creator/schemas';
import { prepareSteerGestureRun } from '~/agents/server/gesture_review';
import { startAgentTurn } from '~/agents/server/run_turn';
import { FONT_FAMILIES } from '~/state/font_families';
import { enqueueBackground } from '~/effect/background';
import { reportSwallowedFailure } from '~/effect/posthog_error';
import { runRouteEffect } from '~/effect/run';
import { getServerUserSession$ } from '~/lib/get_auth_from_cookie';
import { resolveSiteUrl } from '~/effect/config';
import { isSameOriginRequest } from '~/lib/same_origin';

const body_schema = z
  .object({
    gesture_id: z.int().positive(),
    /** The font to work in; left out: the batch's, else the chat's, else the one shown */
    font_family: z.enum(FONT_FAMILIES).optional(),
    chat_id: z.string().min(1).max(64).nullable().optional(),
    text: z.string().trim().max(2000).default(''),
    /** An edit of the proposal's draft (the dialog's Fix tab): its base trace is in `chat_id` */
    draft_edit: draft_edit_schema.optional(),
    batch_id: z.int().positive().optional(),
    model: agent_model_id_schema.optional()
  })
  .refine((body) => body.text.length > 0 || body.draft_edit !== undefined, {
    message: 'Send a note or an edited draft'
  });

/**
 * Start a background Gesture Creator turn from the Review Dialog. Lives under `/api/agents/**`
 * so it receives the 800s `maxDuration` in `vite.config.ts` and surfaces validation/conflict
 * errors synchronously before returning.
 */
export async function handleSteer(request: Request): Promise<Response> {
  if (!isSameOriginRequest(request, resolveSiteUrl(process.env))) {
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
        fontFamily: parsed.data.font_family,
        chatId: parsed.data.chat_id,
        text: parsed.data.text,
        draftEdit: parsed.data.draft_edit,
        batchId: parsed.data.batch_id,
        model: parsed.data.model,
        userId: user.id
      });
      const turn = yield* startAgentTurn({
        chatId: prepared.chatId,
        message: prepared.message,
        model: prepared.model,
        withClientStream: false,
        reuseBase: prepared.reuseBase
      });
      yield* enqueueBackground(async () => {
        const outcome = await turn.done;
        if (outcome.error) {
          await reportSwallowedFailure(outcome.cause, 'agents.steer', {
            gesture_id: parsed.data.gesture_id,
            chat_id: prepared.chatId
          });
        }
      });
      return Response.json({ chat_id: prepared.chatId });
    }),
    { onSuccess: (response) => response }
  );
}
