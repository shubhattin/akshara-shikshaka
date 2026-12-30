import { z } from 'zod';
import { Effect } from 'effect';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import {
  agent_chat_gestures,
  agent_chats,
  agent_messages,
  lesson_gestures,
  text_gesture_revisions,
  text_gesture_variants,
  text_gestures
} from '~/db/schema';
import { dbRun, dbTransaction, type DbTransaction } from '~/effect/database';
import { NotFoundError, BadRequestError, ConflictError } from '~/effect/errors';
import { CACHE, invalidateAndRefreshCache } from '~/util/cache.server/cache_loaders';
import { type FontFamily } from '~/state/font_families';
import { GestureSchema } from '~/tools/stroke_data/schemas';
import { t, protectedAdminProcedure, publicProcedure } from '~/api/trpc_init';
import { runTrpcEffect } from '~/effect/run';
import {
  fontAllowedForScript,
  isScriptDisplayed,
  parseFontFamily,
  pickDisplayVariant,
  sortGestureVariants
} from '~/state/font_scripts';
import {
  attach_text_key_to_lesson_categories,
  gesture_categories_router
} from './gesture_categories';
import {
  reanchorEmptyVariantBatchItems,
  settleBatchItemsOnSave
} from '~/agents/server/batch_settle';
import { selectImageKeys } from '~/agents/server/chat_store';
import { deleteImagesQuietly } from '~/agents/server/image_attachments';
import { savedStrokeCount } from '~/agents/server/stroke_count';
import { MAX_BATCH_FONT_CHANGES } from '~/util/gesture_font_limits';

type Gesture = z.infer<typeof GestureSchema>;

/** Is there anything to write? Strokes without points don't count (as in `savedStrokeCount`). */
const hasDrawnStrokes = (gestures: readonly Gesture[]) =>
  gestures.some((gesture) => gesture.points.length > 0);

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

/**
 * A new gesture with its first font variant. With drawn strokes it is current (shown to learners)
 * right away; without, the gesture starts as a draft.
 */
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
        script_id: input.scriptID
      })
      .returning();
    const [variant] = await tx
      .insert(text_gesture_variants)
      .values({
        text_gesture_id: inserted.id,
        font_family: fontFamily,
        font_size: input.fontSize,
        text_center_offset: input.textCenterOffset,
        gestures: input.gestures,
        is_current: hasDrawnStrokes(input.gestures)
      })
      .returning();
    await recordRevision(tx, variant, { source: 'manual', userId: input.userId });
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
  | { source: 'revert'; userId: string; revertedFrom: number }
  /** Strokes copied from another font by "+ Add font", not yet adjusted for this glyph. */
  | { source: 'copy'; userId: string };

/** Everything one save of a gesture's variant writes. */
export type SaveGestureVariantInput = {
  id: number;
  uuid: string;
  /** Picks the variant: a gesture has one per font. */
  fontFamily: string;
  fontSize: number;
  textCenterOffset: [number, number];
  gestures: Gesture[];
  /**
   * The variant's revision the save is based on; a newer one is a conflict. Null when the gesture
   * had no variant in this font: the save creates it, and one created meanwhile is a conflict.
   */
  expectedRevision: number | null;
  provenance: GestureSaveProvenance;
  /** Make the variant current if the gesture has none; otherwise a draft stays a draft. */
  setCurrentIfNone?: boolean;
};

type VariantRow = typeof text_gesture_variants.$inferSelect;

type VariantSaveFailure =
  | { ok: false; reason: 'conflict'; revision: number }
  | { ok: false; reason: 'exists'; revision: number }
  | { ok: false; reason: 'missing' }
  | { ok: false; reason: 'missing_variant' }
  | { ok: false; reason: 'font' };

type VariantSaveOutcome = { ok: true; variant: VariantRow; created: boolean } | VariantSaveFailure;

/**
 * The gesture, locked so its variants change one transaction at a time (which one is current, how
 * many are left). Not `for update`: that would also block chats linking to the gesture.
 */
const lockGesture = async (tx: DbTransaction, gesture: { id: number; uuid: string }) => {
  const [row] = await tx
    .select({ id: text_gestures.id, script_id: text_gestures.script_id })
    .from(text_gestures)
    .where(and(eq(text_gestures.id, gesture.id), eq(text_gestures.uuid, gesture.uuid)))
    .limit(1)
    .for('no key update');
  return row;
};

/** A gesture counts as updated when any of its variants is. */
const touchGesture = (tx: DbTransaction, gestureId: number) =>
  tx.update(text_gestures).set({ updated_at: new Date() }).where(eq(text_gestures.id, gestureId));

/** Adds the version `variant` was just saved as to its history. */
const recordRevision = (
  tx: DbTransaction,
  variant: VariantRow,
  provenance: GestureSaveProvenance
) =>
  tx.insert(text_gesture_revisions).values({
    text_gesture_id: variant.text_gesture_id,
    text_gesture_variant_id: variant.id,
    revision_no: variant.revision,
    gestures: variant.gestures,
    font_family: variant.font_family,
    font_size: variant.font_size,
    text_center_offset: variant.text_center_offset,
    source: provenance.source,
    user_id: provenance.userId,
    chat_id: provenance.source === 'agent' ? provenance.chatId : null,
    tool_call_id: provenance.source === 'agent' ? provenance.toolCallId : null,
    reverted_from: provenance.source === 'revert' ? provenance.revertedFrom : null
  });

/**
 * One variant save inside a transaction: creates the variant, or updates it when it is still at
 * `expectedRevision`, and records the new version.
 */
async function saveVariantInTx(
  tx: DbTransaction,
  input: Omit<SaveGestureVariantInput, 'fontFamily'> & { fontFamily: FontFamily }
): Promise<VariantSaveOutcome> {
  const { provenance, expectedRevision } = input;
  const gesture = await lockGesture(tx, input);
  if (!gesture) return { ok: false, reason: 'missing' };
  // a stale client or an old proposal may still carry another script's font
  if (!fontAllowedForScript(input.fontFamily, gesture.script_id))
    return { ok: false, reason: 'font' };

  const match = and(
    eq(text_gesture_variants.text_gesture_id, gesture.id),
    eq(text_gesture_variants.font_family, input.fontFamily)
  );
  const [existing] = await tx
    .select({ revision: text_gesture_variants.revision })
    .from(text_gesture_variants)
    .where(match)
    .limit(1);
  const content = {
    gestures: input.gestures,
    font_size: input.fontSize,
    text_center_offset: input.textCenterOffset
  };

  let variant: VariantRow;
  if (expectedRevision === null) {
    if (existing) return { ok: false, reason: 'exists', revision: existing.revision };
    [variant] = await tx
      .insert(text_gesture_variants)
      .values({ ...content, text_gesture_id: gesture.id, font_family: input.fontFamily })
      .returning();
  } else {
    if (!existing) return { ok: false, reason: 'missing_variant' };
    [variant] = await tx
      .update(text_gesture_variants)
      .set({
        ...content,
        revision: sql`${text_gesture_variants.revision} + 1`,
        updated_at: new Date()
      })
      .where(and(match, eq(text_gesture_variants.revision, expectedRevision)))
      .returning();
    if (!variant) return { ok: false, reason: 'conflict', revision: existing.revision };
  }

  if (input.setCurrentIfNone && hasDrawnStrokes(input.gestures)) {
    const [current] = await tx
      .select({ id: text_gesture_variants.id })
      .from(text_gesture_variants)
      .where(
        and(
          eq(text_gesture_variants.text_gesture_id, gesture.id),
          eq(text_gesture_variants.is_current, true)
        )
      )
      .limit(1);
    if (!current) {
      await tx
        .update(text_gesture_variants)
        .set({ is_current: true })
        .where(eq(text_gesture_variants.id, variant.id));
      variant = { ...variant, is_current: true };
    }
  }

  await recordRevision(tx, variant, provenance);
  await touchGesture(tx, gesture.id);

  const chatId = provenance.source === 'agent' ? provenance.chatId : null;
  if (chatId !== null) {
    await tx
      .insert(agent_chat_gestures)
      .values({ chat_id: chatId, text_gesture_id: gesture.id, applied_at: new Date() })
      .onConflictDoUpdate({
        target: [agent_chat_gestures.chat_id, agent_chat_gestures.text_gesture_id],
        set: { applied_at: new Date() }
      });
  }
  const addedEmpty =
    expectedRevision === null && !hasDrawnStrokes(input.gestures) && provenance.source === 'manual';
  if (addedEmpty) {
    await reanchorEmptyVariantBatchItems(tx, {
      gestureId: gesture.id,
      fontFamily: input.fontFamily,
      revision: variant.revision,
      fontSize: variant.font_size,
      textCenterOffset: variant.text_center_offset,
      userId: provenance.userId
    });
  } else {
    await settleBatchItemsOnSave(tx, {
      gestureId: gesture.id,
      fontFamily: input.fontFamily,
      revision: variant.revision,
      userId: provenance.userId,
      chatId,
      batchItemId: provenance.source === 'agent' ? provenance.batchItemId : undefined
    });
  }
  return { ok: true, variant, created: expectedRevision === null };
}

const gestureNotFound = () =>
  NotFoundError.make({ resource: 'text_gesture', message: 'Text gesture not found' });

const variantNotFound = () =>
  NotFoundError.make({
    resource: 'text_gesture_variant',
    message: 'This gesture no longer has this font variant. Reload the page.'
  });

const variantSaveError = (failure: VariantSaveFailure, font: string) => {
  switch (failure.reason) {
    case 'conflict':
      return ConflictError.make({
        message: `This gesture was saved again since you opened it (now version ${failure.revision}). Reload to see the latest version.`
      });
    case 'exists':
      return ConflictError.make({
        message: `A variant for this font already exists (now version ${failure.revision}). Reload to compare.`
      });
    case 'font':
      return BadRequestError.make({
        message: `${font} is not one of this gesture's script fonts. Reload the page and save again.`
      });
    case 'missing_variant':
      return variantNotFound();
    case 'missing':
      return gestureNotFound();
  }
};

const saveVariant = Effect.fn('saveVariant')(function* (input: SaveGestureVariantInput) {
  const fontFamily = parseFontFamily(input.fontFamily);
  if (!fontFamily) {
    return yield* Effect.fail(
      BadRequestError.make({ message: `Invalid font family: ${input.fontFamily}` })
    );
  }
  const outcome = yield* dbTransaction('save_gesture_variant', (tx) =>
    saveVariantInTx(tx, { ...input, fontFamily })
  );
  if (!outcome.ok) return yield* Effect.fail(variantSaveError(outcome, input.fontFamily));
  return outcome;
});

const refreshGestureCache = (gesture: { id: number; uuid: string }) =>
  invalidateAndRefreshCache({
    cache: CACHE.gestures.gesture_data,
    params: { gesture_id: gesture.id, gesture_uuid: gesture.uuid }
  });

/**
 * The one write path for the strokes and glyph of a gesture's font variant: creates or updates
 * the variant and records the new version. `expectedRevision` is the version the save is based
 * on: a save based on an older version fails with a conflict instead of overwriting the newer one.
 */
export const saveGestureVariant = Effect.fn('saveGestureVariant')(function* (
  input: SaveGestureVariantInput
) {
  const { variant, created } = yield* saveVariant(input);
  yield* refreshGestureCache(input);
  return {
    updated: true as const,
    variantId: variant.id,
    revision: variant.revision,
    created
  };
});

/** The name `saveGestureVariant` had when a gesture had a single font. */
export const editTextGestureData = saveGestureVariant;

/**
 * Add a font to a gesture, empty unless strokes are given. It never becomes current by itself, so
 * learners see no change. Empty variants compute their glyph on the server (`glyphForNewVariant`)
 * so they match any pending agent/batch proposals traced over that font's virtual glyph.
 */
export const addGestureVariant = Effect.fn('addGestureVariant')(function* (input: {
  gestureId: number;
  uuid: string;
  fontFamily: string;
  fontSize?: number;
  textCenterOffset?: [number, number];
  gestures?: Gesture[];
  userId: string;
}) {
  const fontFamily = parseFontFamily(input.fontFamily);
  if (!fontFamily) {
    return yield* Effect.fail(
      BadRequestError.make({ message: `Invalid font family: ${input.fontFamily}` })
    );
  }
  const gestures = input.gestures ?? [];
  let fontSize = input.fontSize;
  let textCenterOffset = input.textCenterOffset;

  if (!hasDrawnStrokes(gestures) || fontSize === undefined || textCenterOffset === undefined) {
    const row = yield* dbRun('add_gesture_variant.load_glyph', (client) =>
      client.query.text_gestures.findFirst({
        where: (tbl, { and: a, eq: e }) => a(e(tbl.id, input.gestureId), e(tbl.uuid, input.uuid)),
        columns: { id: true, text: true, script_id: true },
        with: {
          variants: {
            columns: {
              id: true,
              font_family: true,
              font_size: true,
              text_center_offset: true,
              is_current: true
            }
          }
        }
      })
    );
    if (!row) return yield* Effect.fail(gestureNotFound());
    if (!fontAllowedForScript(fontFamily, row.script_id)) {
      return yield* Effect.fail(
        BadRequestError.make({
          message: `${input.fontFamily} is not one of this gesture's script fonts. Reload the page and save again.`
        })
      );
    }
    const shown = pickDisplayVariant(row.variants, row.script_id);
    if (shown) {
      const { glyphForNewVariant } = yield* Effect.promise(
        () => import('~/agents/server/gesture_variants')
      );
      const computed = yield* glyphForNewVariant({
        text: row.text,
        script_id: row.script_id,
        font_family: fontFamily,
        shown
      });
      fontSize = computed.font_size;
      textCenterOffset = computed.text_center_offset;
    } else {
      fontSize = fontSize ?? 15;
      textCenterOffset = textCenterOffset ?? [0, 0];
    }
  }

  const { variant } = yield* saveVariant({
    id: input.gestureId,
    uuid: input.uuid,
    fontFamily,
    fontSize,
    textCenterOffset,
    gestures,
    expectedRevision: null,
    provenance: hasDrawnStrokes(gestures)
      ? { source: 'copy', userId: input.userId }
      : { source: 'manual', userId: input.userId }
  });
  return variant;
});

/** Delete a font of a gesture with its history; never the current one, nor the last one. */
export const deleteGestureVariant = Effect.fn('deleteGestureVariant')(function* (input: {
  gestureId: number;
  uuid: string;
  variantId: number;
}) {
  const outcome = yield* dbTransaction('delete_gesture_variant', async (tx) => {
    const gesture = await lockGesture(tx, { id: input.gestureId, uuid: input.uuid });
    if (!gesture) return 'missing' as const;
    const variants = await tx
      .select({ id: text_gesture_variants.id, is_current: text_gesture_variants.is_current })
      .from(text_gesture_variants)
      .where(eq(text_gesture_variants.text_gesture_id, gesture.id));
    const variant = variants.find((v) => v.id === input.variantId);
    if (!variant) return 'missing_variant' as const;
    if (variant.is_current) return 'current' as const;
    if (variants.length <= 1) return 'last' as const;
    await tx.delete(text_gesture_variants).where(eq(text_gesture_variants.id, variant.id));
    await touchGesture(tx, gesture.id);
    return 'deleted' as const;
  });
  switch (outcome) {
    case 'missing':
      return yield* Effect.fail(gestureNotFound());
    case 'missing_variant':
      return yield* Effect.fail(variantNotFound());
    case 'current':
      return yield* Effect.fail(
        BadRequestError.make({
          message:
            'Cannot delete the current font variant. Switch current to another font or move to draft first.'
        })
      );
    case 'last':
      return yield* Effect.fail(
        BadRequestError.make({
          message: 'Cannot delete the last font variant. Delete the gesture instead.'
        })
      );
    case 'deleted':
      return { deleted: true as const };
  }
});

/** Choose the font learners practice a gesture in; null makes the gesture a draft again. */
export const setCurrentGestureVariant = Effect.fn('setCurrentGestureVariant')(function* (input: {
  gestureId: number;
  uuid: string;
  variantId: number | null;
}) {
  const result = yield* batchSetCurrentGestureVariants({
    updates: [input],
    allowEmpty: true
  });
  if (!result.ok) {
    return yield* Effect.fail(result.reason === 'missing' ? gestureNotFound() : variantNotFound());
  }
  return { currentVariantId: input.variantId };
});

type CurrentVariantUpdate = {
  gestureId: number;
  uuid: string;
  /** Null makes the gesture a draft */
  variantId: number | null;
  /**
   * The current variant the caller saw when staging; when set, another change saved meanwhile
   * rejects the batch with `conflict` instead of silently overwriting it.
   */
  expectedCurrentVariantId?: number | null;
};

export type BatchCurrentRejectionReason =
  | 'missing'
  | 'missing_variant'
  | 'conflict'
  | 'empty_variant';

export type BatchCurrentResult =
  | { ok: true; updatedCount: number; skippedCount: number }
  | { ok: false; reason: BatchCurrentRejectionReason; gestureIds: number[] };

type BatchCurrentTxOutcome =
  | { ok: true; changed: CurrentVariantUpdate[] }
  | { ok: false; reason: BatchCurrentRejectionReason; gestureIds: number[] };

/**
 * Set the current font (or Draft) for many gestures at once: every change is made, or none when
 * a gesture/variant is missing, changed elsewhere since staging, or empty without `allowEmpty`.
 * Gestures that already have the wanted font are left alone.
 */
export const batchSetCurrentGestureVariants = Effect.fn('batchSetCurrentGestureVariants')(
  function* (input: { updates: readonly CurrentVariantUpdate[]; allowEmpty?: boolean }) {
    const allowEmpty = input.allowEmpty ?? false;
    // locked in one order, so two batches (or a batch and a save) can't wait for each other
    const updates = [...input.updates].sort((a, b) => a.gestureId - b.gestureId);
    const gestureIds = updates.map((update) => update.gestureId);
    if (new Set(gestureIds).size !== gestureIds.length) {
      return yield* Effect.fail(
        BadRequestError.make({ message: 'A gesture is listed more than once' })
      );
    }

    const outcome = yield* dbTransaction(
      'batch_set_current_gesture_variants',
      async (tx): Promise<BatchCurrentTxOutcome> => {
        const locked = await tx
          .select({ id: text_gestures.id, uuid: text_gestures.uuid })
          .from(text_gestures)
          .where(inArray(text_gestures.id, gestureIds))
          .orderBy(asc(text_gestures.id))
          .for('no key update');
        const uuids = new Map(locked.map((gesture) => [gesture.id, gesture.uuid.toLowerCase()]));
        const missing = updates.filter(
          (update) => uuids.get(update.gestureId) !== update.uuid.toLowerCase()
        );
        if (missing.length > 0) {
          return { ok: false, reason: 'missing', gestureIds: missing.map((u) => u.gestureId) };
        }

        const variants = await tx
          .select({
            id: text_gesture_variants.id,
            gesture_id: text_gesture_variants.text_gesture_id,
            is_current: text_gesture_variants.is_current,
            stroke_count: savedStrokeCount
          })
          .from(text_gesture_variants)
          .where(inArray(text_gesture_variants.text_gesture_id, gestureIds));
        const variantById = new Map(variants.map((v) => [v.id, v]));
        const foreign = updates.filter(
          ({ gestureId, variantId }) =>
            variantId !== null && variantById.get(variantId)?.gesture_id !== gestureId
        );
        if (foreign.length > 0) {
          return {
            ok: false,
            reason: 'missing_variant',
            gestureIds: foreign.map((u) => u.gestureId)
          };
        }

        const currentOf = new Map(
          variants.filter((v) => v.is_current).map((v) => [v.gesture_id, v.id])
        );
        const conflicted = updates.filter(({ gestureId, variantId, expectedCurrentVariantId }) => {
          if (expectedCurrentVariantId === undefined) return false;
          const currentNow = currentOf.get(gestureId) ?? null;
          return currentNow !== expectedCurrentVariantId && currentNow !== variantId;
        });
        if (conflicted.length > 0) {
          return {
            ok: false,
            reason: 'conflict',
            gestureIds: conflicted.map((u) => u.gestureId)
          };
        }

        const changed = updates.filter(
          ({ gestureId, variantId }) => (currentOf.get(gestureId) ?? null) !== variantId
        );
        if (changed.length === 0) return { ok: true, changed };

        if (!allowEmpty) {
          const emptyTargets = changed.filter(
            ({ variantId }) =>
              variantId !== null && (variantById.get(variantId)?.stroke_count ?? 0) === 0
          );
          if (emptyTargets.length > 0) {
            return {
              ok: false,
              reason: 'empty_variant',
              gestureIds: emptyTargets.map((u) => u.gestureId)
            };
          }
        }

        const changedIds = changed.map((update) => update.gestureId);
        // cleared first: a unique index allows one current variant per gesture
        await tx
          .update(text_gesture_variants)
          .set({ is_current: false })
          .where(
            and(
              inArray(text_gesture_variants.text_gesture_id, changedIds),
              eq(text_gesture_variants.is_current, true)
            )
          );
        const currentIds = changed.flatMap(({ variantId }) =>
          variantId === null ? [] : [variantId]
        );
        if (currentIds.length > 0) {
          await tx
            .update(text_gesture_variants)
            .set({ is_current: true })
            .where(inArray(text_gesture_variants.id, currentIds));
        }
        await tx
          .update(text_gestures)
          .set({ updated_at: new Date() })
          .where(inArray(text_gestures.id, changedIds));
        return { ok: true, changed };
      }
    );
    if (!outcome.ok) return outcome satisfies BatchCurrentResult;

    yield* Effect.forEach(
      outcome.changed,
      ({ gestureId, uuid }) => refreshGestureCache({ id: gestureId, uuid }),
      { concurrency: 6, discard: true }
    );
    return {
      ok: true,
      updatedCount: outcome.changed.length,
      skippedCount: updates.length - outcome.changed.length
    } satisfies BatchCurrentResult;
  }
);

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

/** What learners practice: the gesture in its current font. Null for a draft or no such gesture. */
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
      /** The variant's revision the editor loaded, or null to create the font's variant. */
      expectedRevision: z.int().positive().nullable()
    })
  )
  .mutation(async ({ input, ctx }) =>
    runTrpcEffect(
      saveGestureVariant({ ...input, provenance: { source: 'manual', userId: ctx.user.id } })
    )
  );

const add_gesture_variant_route = protectedAdminProcedure
  .input(
    z.object({
      gestureId: z.int(),
      uuid: z.uuid(),
      fontFamily: z.string().min(1),
      fontSize: z.int().optional(),
      textCenterOffset: z.tuple([z.number(), z.number()]).optional(),
      gestures: GestureSchema.array().optional()
    })
  )
  .mutation(async ({ input, ctx }) =>
    runTrpcEffect(addGestureVariant({ ...input, userId: ctx.user.id }))
  );

const delete_gesture_variant_route = protectedAdminProcedure
  .input(z.object({ gestureId: z.int(), uuid: z.uuid(), variantId: z.int() }))
  .mutation(async ({ input }) => runTrpcEffect(deleteGestureVariant(input)));

const set_current_gesture_variant_route = protectedAdminProcedure
  .input(z.object({ gestureId: z.int(), uuid: z.uuid(), variantId: z.int().nullable() }))
  .mutation(async ({ input }) => runTrpcEffect(setCurrentGestureVariant(input)));

const batch_set_current_variants_route = protectedAdminProcedure
  .input(
    z.object({
      updates: z
        .array(
          z.object({
            gestureId: z.int().positive(),
            uuid: z.uuid(),
            variantId: z.int().positive().nullable(),
            expectedCurrentVariantId: z.int().positive().nullable().optional()
          })
        )
        .min(1)
        .max(MAX_BATCH_FONT_CHANGES),
      allowEmpty: z.boolean().default(false)
    })
  )
  .mutation(async ({ input }) => runTrpcEffect(batchSetCurrentGestureVariants(input)));

const delete_text_gesture_data_route = protectedAdminProcedure
  .input(z.object({ id: z.number(), uuid: z.uuid(), script_id: z.int() }))
  .mutation(async ({ input }) => runTrpcEffect(deleteTextGestureData(input)));

/**
 * Strokes + glyph settings for gesture previews (`GesturePreview`), by id. Used wherever a
 * gesture is shown by reference, e.g. previews embedded in admin agent replies. Each gesture comes
 * in `fontFamily` when it has it, else in its current font (see `pickDisplayVariant`), so compare
 * the returned `font_family` before showing a preview as one of the asked font.
 */
export const getGesturePreviews = Effect.fn('getGesturePreviews')(function* (input: {
  ids: number[];
  fontFamily?: string;
}) {
  if (input.ids.length === 0) return [];
  const preferredFont = input.fontFamily ? parseFontFamily(input.fontFamily) : undefined;
  const gestures = yield* dbRun('text_gestures.previews', (client) =>
    client.query.text_gestures.findMany({
      columns: { id: true, text: true, script_id: true },
      where: (tbl, { inArray }) => inArray(tbl.id, input.ids),
      with: {
        variants: {
          columns: {
            id: true,
            font_family: true,
            font_size: true,
            text_center_offset: true,
            gestures: true,
            is_current: true
          }
        }
      }
    })
  );
  return gestures.flatMap(({ variants, ...gesture }) => {
    const variant = pickDisplayVariant(variants, gesture.script_id, preferredFont);
    // every gesture has a variant; one without has nothing to preview
    if (!variant) return [];
    const { id: variant_id, ...shown } = variant;
    return {
      ...gesture,
      variant_id,
      ...shown,
      is_draft: !variants.some((v) => v.is_current),
      variant_count: variants.length,
      available_fonts: sortGestureVariants(variants, gesture.script_id).map((v) => v.font_family)
    };
  });
});

const get_gesture_previews_route = protectedAdminProcedure
  .input(
    z.object({
      ids: z.array(z.int().positive()).max(50),
      fontFamily: z.string().min(1).optional()
    })
  )
  .query(async ({ input }) => runTrpcEffect(getGesturePreviews(input)));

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
  add_gesture_variant: add_gesture_variant_route,
  delete_gesture_variant: delete_gesture_variant_route,
  set_current_gesture_variant: set_current_gesture_variant_route,
  batch_set_current_variants: batch_set_current_variants_route,
  delete_text_gesture_data: delete_text_gesture_data_route,
  categories: gesture_categories_router,
  get_text_gesture_data: get_text_gesture_data_route,
  get_gesture_previews: get_gesture_previews_route
});
