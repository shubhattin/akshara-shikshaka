import { z } from 'zod';
import { Effect } from 'effect';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  agent_chat_gestures,
  agent_chats,
  agent_messages,
  lesson_gestures,
  text_gesture_revisions,
  text_gestures
} from '~/db/schema';
import { dbRun, dbTransaction, type DbTransaction } from '~/effect/database';
import { NotFoundError, BadRequestError, ConflictError } from '~/effect/errors';
import { CACHE, invalidateAndRefreshCache } from '~/util/cache.server/cache_loaders';
import { type FontFamily } from '~/state/font_list';
import { GestureSchema } from '~/tools/stroke_data/schemas';
import { t, protectedAdminProcedure, publicProcedure } from '~/api/trpc_init';
import { runTrpcEffect } from '~/effect/run';
import { fontAllowedForScript, isScriptDisplayed, parseFontFamily } from '~/state/font_scripts';
import {
  attach_text_key_to_lesson_categories,
  gesture_categories_router
} from './gesture_categories';
import { settleBatchItemsOnSave } from '~/agents/server/batch_settle';
import { selectImageKeys } from '~/agents/server/chat_store';
import { deleteImagesQuietly } from '~/agents/server/image_attachments';

type Gesture = z.infer<typeof GestureSchema>;

const connect_gestures_to_text_lessons = async (
  textKey: string,
  text_gesture_id: number,
  dbConn: DbTransaction
) => {
  const lessons = await dbConn.query.text_lessons.findMany({
    columns: { id: true },
    where: (tbl, { eq }) => eq(tbl.text_key, textKey)
  });
  if (lessons.length === 0) return;
  await dbConn.insert(lesson_gestures).values(
    lessons.map((lesson) => ({
      text_gesture_id,
      text_lesson_id: lesson.id
    }))
  );
};

export const addTextGestureData = Effect.fn('addTextGestureData')(function* (input: {
  text: string;
  textKey: string;
  gestures: Gesture[];
  scriptID: number;
  fontFamily: string;
  fontSize: number;
  textCenterOffset: [number, number];
  userId: string;
}) {
  const fontFamily = parseFontFamily(input.fontFamily);
  if (!fontFamily || !fontAllowedForScript(fontFamily, input.scriptID)) {
    return yield* Effect.fail(
      BadRequestError.make({ message: `Invalid font family for this script: ${input.fontFamily}` })
    );
  }

  const textKey = input.textKey.trim();

  const result = yield* dbTransaction('add_text_gesture', async (tx) => {
    const existingText = await tx.query.text_gestures.findFirst({
      where: (tbl, { and, eq }) => and(eq(tbl.text, input.text), eq(tbl.script_id, input.scriptID)),
      columns: { id: true }
    });

    if (existingText) {
      return { success: false as const, err_code: 'text_already_exists' as const };
    }

    const [inserted] = await tx
      .insert(text_gestures)
      .values({
        text: input.text,
        text_key: textKey,
        gestures: input.gestures,
        script_id: input.scriptID,
        font_family: fontFamily,
        font_size: input.fontSize,
        text_center_offset: input.textCenterOffset
      })
      .returning();

    await tx.insert(text_gesture_revisions).values({
      text_gesture_id: inserted.id,
      revision_no: inserted.revision,
      gestures: inserted.gestures,
      font_family: inserted.font_family,
      font_size: inserted.font_size,
      text_center_offset: inserted.text_center_offset,
      source: 'manual',
      user_id: input.userId
    });
    await connect_gestures_to_text_lessons(textKey, inserted.id, tx);
    await attach_text_key_to_lesson_categories(textKey, tx);
    return { success: true as const, id: inserted.id, uuid: inserted.uuid };
  });

  if (!result.success) return result;

  yield* invalidateAndRefreshCache({
    cache: CACHE.gestures.gesture_data,
    params: {
      gesture_id: result.id,
      gesture_uuid: result.uuid
    }
  });
  return result;
});

/** Who saved a version and why; written with every save as a `text_gesture_revisions` row. */
export type GestureSaveProvenance =
  | { source: 'manual'; userId: string }
  // a batch proposal whose chat was deleted since still records where it came from: nowhere
  | {
      source: 'agent';
      userId: string;
      chatId: string | null;
      toolCallId: string | null;
      /** Set when saving a batch item directly (lets zero-LLM transfers settle atomically). */
      batchItemId?: number;
    }
  | { source: 'revert'; userId: string; revertedFrom: number };

type GestureSaveInput = {
  id: number;
  uuid: string;
  gestures: Gesture[];
  fontFamily: FontFamily;
  fontSize: number;
  textCenterOffset: [number, number];
  expectedRevision: number;
  provenance: GestureSaveProvenance;
};

type GestureSaveOutcome =
  | { ok: true; revision: number }
  | { ok: false; reason: 'conflict'; revision: number }
  | { ok: false; reason: 'missing' }
  | { ok: false; reason: 'font' };

/**
 * One gesture save inside a transaction: updates the gesture when it is still at
 * `expectedRevision`, bumps its revision and records the new version.
 */
async function saveGestureInTx(
  tx: DbTransaction,
  input: GestureSaveInput
): Promise<GestureSaveOutcome> {
  const { provenance } = input;
  const match = and(eq(text_gestures.uuid, input.uuid), eq(text_gestures.id, input.id));
  const [gesture] = await tx
    .select({ script_id: text_gestures.script_id })
    .from(text_gestures)
    .where(match)
    .limit(1);
  if (!gesture) return { ok: false, reason: 'missing' };
  // a stale client or an old proposal may still carry another script's font
  if (!fontAllowedForScript(input.fontFamily, gesture.script_id))
    return { ok: false, reason: 'font' };
  const [row] = await tx
    .update(text_gestures)
    .set({
      gestures: input.gestures,
      font_family: input.fontFamily,
      font_size: input.fontSize,
      text_center_offset: input.textCenterOffset,
      revision: sql`${text_gestures.revision} + 1`,
      updated_at: new Date()
    })
    .where(and(match, eq(text_gestures.revision, input.expectedRevision)))
    .returning();
  if (!row) {
    const [current] = await tx
      .select({ revision: text_gestures.revision })
      .from(text_gestures)
      .where(match)
      .limit(1);
    return current
      ? { ok: false, reason: 'conflict', revision: current.revision }
      : { ok: false, reason: 'missing' };
  }
  await tx.insert(text_gesture_revisions).values({
    text_gesture_id: input.id,
    revision_no: row.revision,
    gestures: input.gestures,
    font_family: input.fontFamily,
    font_size: input.fontSize,
    text_center_offset: input.textCenterOffset,
    source: provenance.source,
    user_id: provenance.userId,
    chat_id: provenance.source === 'agent' ? provenance.chatId : null,
    tool_call_id: provenance.source === 'agent' ? provenance.toolCallId : null,
    reverted_from: provenance.source === 'revert' ? provenance.revertedFrom : null
  });
  const chatId = provenance.source === 'agent' ? provenance.chatId : null;
  if (chatId !== null) {
    await tx
      .insert(agent_chat_gestures)
      .values({ chat_id: chatId, text_gesture_id: input.id, applied_at: new Date() })
      .onConflictDoUpdate({
        target: [agent_chat_gestures.chat_id, agent_chat_gestures.text_gesture_id],
        set: { applied_at: new Date() }
      });
  }
  await settleBatchItemsOnSave(tx, {
    gestureId: input.id,
    revision: row.revision,
    userId: provenance.userId,
    chatId,
    batchItemId: provenance.source === 'agent' ? provenance.batchItemId : undefined
  });
  return { ok: true, revision: row.revision };
}

const refreshGestureCache = (gesture: { id: number; uuid: string }) =>
  invalidateAndRefreshCache({
    cache: CACHE.gestures.gesture_data,
    params: { gesture_id: gesture.id, gesture_uuid: gesture.uuid }
  });

/**
 * The one write path for a gesture's strokes and glyph: updates the gesture, bumps its revision
 * and records the new version. `expectedRevision` is the version the save is based on: a save
 * based on an older version fails with a conflict instead of overwriting the newer one.
 */
export const editTextGestureData = Effect.fn('editTextGestureData')(function* (
  input: Omit<GestureSaveInput, 'fontFamily'> & { fontFamily: string }
) {
  const fontFamily = parseFontFamily(input.fontFamily);
  if (!fontFamily) {
    return yield* Effect.fail(
      BadRequestError.make({ message: `Invalid font family: ${input.fontFamily}` })
    );
  }
  const outcome = yield* dbTransaction('edit_text_gesture', (tx) =>
    saveGestureInTx(tx, { ...input, fontFamily })
  );

  if (!outcome.ok) {
    switch (outcome.reason) {
      case 'conflict':
        return yield* Effect.fail(
          ConflictError.make({
            message: `This gesture was saved again since you opened it (now version ${outcome.revision}). Reload to see the latest version.`
          })
        );
      case 'font':
        return yield* Effect.fail(
          BadRequestError.make({
            message: `${input.fontFamily} is not one of this gesture's script fonts. Reload the page and save again.`
          })
        );
      case 'missing':
        return yield* Effect.fail(
          NotFoundError.make({ resource: 'text_gesture', message: 'Text gesture not found' })
        );
    }
  }

  yield* refreshGestureCache(input);
  return { updated: true as const, revision: outcome.revision };
});

export const deleteTextGestureData = Effect.fn('deleteTextGestureData')(function* (input: {
  id: number;
  uuid: string;
  script_id: number;
}) {
  const outcome = yield* dbTransaction('delete_text_gesture', async (tx) => {
    const data = await tx.query.text_gestures.findFirst({
      where: (table, { eq }) =>
        and(
          eq(table.id, input.id),
          eq(table.uuid, input.uuid),
          eq(table.script_id, input.script_id)
        ),
      columns: { id: true, text_key: true },
      with: {
        lessons: {
          columns: { text_lesson_id: true }
        }
      }
    });

    if (!data) {
      return { ok: false as const };
    }

    // Chats focused on the gesture cascade with it: their attached images go too (below).
    const imageKeys = await selectImageKeys(
      tx,
      inArray(
        agent_messages.chat_id,
        tx
          .select({ id: agent_chats.id })
          .from(agent_chats)
          .where(eq(agent_chats.focus_gesture_id, data.id))
      )
    );

    await tx
      .delete(text_gestures)
      .where(and(eq(text_gestures.uuid, input.uuid), eq(text_gestures.id, input.id)));

    return { ok: true as const, lessons: data.lessons, imageKeys };
  });

  if (!outcome.ok) {
    return yield* Effect.fail(
      NotFoundError.make({ resource: 'text_gesture', message: 'Text gesture not found' })
    );
  }

  yield* deleteImagesQuietly(outcome.imageKeys);

  if (outcome.lessons.length > 0) {
    yield* Effect.forEach(
      outcome.lessons,
      ({ text_lesson_id }) =>
        invalidateAndRefreshCache({
          cache: CACHE.lessons.text_lesson_info,
          params: { lesson_id: text_lesson_id }
        }),
      { concurrency: 4 }
    );
  }

  yield* CACHE.gestures.gesture_data.delete({
    gesture_id: input.id,
    gesture_uuid: input.uuid
  });

  return { deleted: true as const };
});

export const getTextGestureData = Effect.fn('getTextGestureData')(function* (input: {
  id: number;
  uuid: string;
}) {
  return yield* CACHE.gestures.gesture_data.get({
    gesture_id: input.id,
    gesture_uuid: input.uuid
  });
});

const add_text_gesture_data_route = protectedAdminProcedure
  .input(
    z.object({
      text: z.string().min(1),
      textKey: z.string().min(1),
      gestures: GestureSchema.array(),
      scriptID: z.int(),
      fontFamily: z.string().min(1),
      fontSize: z.int(),
      textCenterOffset: z.tuple([z.number(), z.number()])
    })
  )
  .output(
    z.discriminatedUnion('success', [
      z.object({
        success: z.literal(true),
        id: z.number(),
        uuid: z.uuid()
      }),
      z.object({
        success: z.literal(false),
        err_code: z.enum(['text_already_exists'])
      })
    ])
  )
  .mutation(async ({ input, ctx }) =>
    runTrpcEffect(addTextGestureData({ ...input, userId: ctx.user.id }))
  );

const edit_text_gesture_data_route = protectedAdminProcedure
  .input(
    z.object({
      id: z.number(),
      uuid: z.uuid(),
      gestures: GestureSchema.array(),
      fontFamily: z.string().min(1),
      fontSize: z.int(),
      textCenterOffset: z.tuple([z.number(), z.number()]),
      /** The revision the editor loaded; a newer one saved meanwhile is a conflict. */
      expectedRevision: z.int().positive()
    })
  )
  .mutation(async ({ input, ctx }) =>
    runTrpcEffect(
      editTextGestureData({ ...input, provenance: { source: 'manual', userId: ctx.user.id } })
    )
  );

const delete_text_gesture_data_route = protectedAdminProcedure
  .input(z.object({ id: z.number(), uuid: z.uuid(), script_id: z.int() }))
  .mutation(async ({ input }) => runTrpcEffect(deleteTextGestureData(input)));

/**
 * Strokes + glyph settings for gesture previews (`GesturePreview`), by id. Used wherever a
 * gesture is shown by reference, e.g. previews embedded in admin agent replies.
 */
export const getGesturePreviews = Effect.fn('getGesturePreviews')(function* (ids: number[]) {
  if (ids.length === 0) return [];
  return yield* dbRun('text_gestures.previews', (client) =>
    client
      .select({
        id: text_gestures.id,
        text: text_gestures.text,
        script_id: text_gestures.script_id,
        gestures: text_gestures.gestures,
        font_family: text_gestures.font_family,
        font_size: text_gestures.font_size,
        text_center_offset: text_gestures.text_center_offset
      })
      .from(text_gestures)
      .where(inArray(text_gestures.id, ids))
  );
});

const get_gesture_previews_route = protectedAdminProcedure
  .input(z.object({ ids: z.array(z.int().positive()).max(50) }))
  .query(async ({ input }) => runTrpcEffect(getGesturePreviews(input.ids)));

const get_text_gesture_data_route = publicProcedure
  .input(z.object({ id: z.int(), uuid: z.uuid() }))
  .query(async ({ input, ctx }) =>
    runTrpcEffect(
      // a gesture of a script not shown to learners reads as missing (admins see every script)
      getTextGestureData(input).pipe(
        Effect.map((gesture) =>
          gesture && !isScriptDisplayed(gesture.script_id, ctx.user) ? null : gesture
        )
      )
    )
  );

export const text_gestures_router = t.router({
  add_text_gesture_data: add_text_gesture_data_route,
  edit_text_gesture_data: edit_text_gesture_data_route,
  delete_text_gesture_data: delete_text_gesture_data_route,
  categories: gesture_categories_router,
  get_text_gesture_data: get_text_gesture_data_route,
  get_gesture_previews: get_gesture_previews_route
});
