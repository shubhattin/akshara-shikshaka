import z from 'zod';
import { Effect } from 'effect';
import { eq } from 'drizzle-orm';
import { publicProcedure, t } from '../trpc_init';
import { runTrpcEffect } from '~/effect/run';
import { user_gesture_recording_vectors, user_gesture_recordings } from '~/db/schema';
import { dbRunHttp } from '~/effect/database';
import { BadRequestError, ConflictError, NotFoundError } from '~/effect/errors';
import { scoreGlyphStroke } from '~/tools/stroke_data/gesture_scoring';
import type { Gesture, GesturePoints } from '~/tools/stroke_data/types';
import { optional_turnstile_token_schema, requireTurnstileIfGuest } from './turnstile_guard';
import { sessionUserFields } from './user/session_user';
import { CACHE, invalidateAndRefreshCache } from '~/util/cache.server/cache_loaders';
import { isScriptDisplayed } from '~/state/font_scripts';

/** `user_gesture_recordings.text_gesture_variant_id`'s foreign key (named in `schema.ts`). */
const RECORDING_VARIANT_FK = 'user_gesture_recordings_variant_id_fk';

/** A Postgres foreign-key violation, as either driver reports it. */
const ForeignKeyViolationSchema = z.object({
  code: z.literal('23503'),
  // postgres.js names the constraint `constraint_name`, Neon `constraint`
  constraint_name: z.string().optional(),
  constraint: z.string().optional()
});

/** Whether `error` (or a `cause` it wraps, as Drizzle does) violates foreign key `constraint`. */
const isForeignKeyViolation = (error: Error, constraint: string): boolean => {
  for (let e: unknown = error; e instanceof Error; e = e.cause) {
    const violation = ForeignKeyViolationSchema.safeParse(e);
    if (violation.success) {
      return [violation.data.constraint_name, violation.data.constraint].includes(constraint);
    }
  }
  return false;
};

/** The strokes an attempt is scored against, and the variant + revision they come from. */
type PracticedVersion = { variant_id: number; revision: number; gestures: Gesture[] };

/**
 * The version of the gesture the learner practised: the one `get_text_gesture_data` gave them,
 * even if an admin has since switched the current font or edited / reverted it, so the attempt is
 * scored against the strokes it was drawn on. Clients that don't send it practised the current one.
 */
const findPracticedVersion = Effect.fn('findPracticedVersion')(function* (input: {
  gesture_id: number;
  current: PracticedVersion;
  practiced: { variant_id: number; revision: number } | null;
}) {
  const { gesture_id, current, practiced } = input;
  if (
    !practiced ||
    (practiced.variant_id === current.variant_id && practiced.revision === current.revision)
  ) {
    return current;
  }

  // another font (no longer current, but unchanged since) ...
  const variant = yield* dbRunHttp('submit_user_gesture_recording.fetch_variant', (db) =>
    db.query.text_gesture_variants.findFirst({
      where: (table, { and, eq }) =>
        and(
          eq(table.id, practiced.variant_id),
          eq(table.text_gesture_id, gesture_id),
          eq(table.revision, practiced.revision)
        ),
      columns: { gestures: true }
    })
  );
  if (variant) return { ...practiced, gestures: variant.gestures } satisfies PracticedVersion;

  // ... or a version saved over since: every save is kept in the history
  const revision = yield* dbRunHttp('submit_user_gesture_recording.fetch_revision', (db) =>
    db.query.text_gesture_revisions.findFirst({
      where: (table, { and, eq }) =>
        and(
          eq(table.text_gesture_variant_id, practiced.variant_id),
          eq(table.text_gesture_id, gesture_id),
          eq(table.revision_no, practiced.revision)
        ),
      columns: { gestures: true }
    })
  );
  if (revision) return { ...practiced, gestures: revision.gestures } satisfies PracticedVersion;

  // the variant was deleted (its history goes with it): nothing left to score against
  return yield* Effect.fail(
    ConflictError.make({
      message: 'This letter was changed while you were practising. Please practise it again.'
    })
  );
});

const submit_user_gesture_recording_route = publicProcedure
  .input(
    z
      .object({
        turnstile_token: optional_turnstile_token_schema,
        gesture_id: z.int().positive(),
        gesture_uuid: z.uuid(),
        /** The variant and its revision `get_text_gesture_data` returned, i.e. what was practised. */
        variant_id: z.int().positive().optional(),
        revision: z.int().positive().optional(),
        completed: z.boolean().optional(),
        vectors: z
          .array(
            z.object({
              index: z.int().nonnegative(),
              drawn_vector: z.array(z.number().finite()).min(2).max(20000),
              min_tolerance: z.number().positive().finite().max(200).optional()
            })
          )
          .min(1)
          .max(64)
          // Cap the total payload: per-vector bounds alone still allow ~1.3M numbers.
          .refine(
            (vectors) => vectors.reduce((sum, v) => sum + v.drawn_vector.length, 0) <= 200000,
            {
              message: 'Too many drawn points in one submission'
            }
          )
      })
      // one without the other can't name a version
      .refine((input) => (input.variant_id === undefined) === (input.revision === undefined), {
        message: 'variant_id and revision must be sent together'
      })
  )
  .mutation(async ({ input, ctx }) =>
    runTrpcEffect(
      Effect.gen(function* () {
        yield* requireTurnstileIfGuest(input.turnstile_token, ctx.user);

        const userFields = sessionUserFields(ctx.user);

        const gesture = yield* dbRunHttp('submit_user_gesture_recording.fetch_gesture', (db) =>
          db.query.text_gestures.findFirst({
            where: (table, { and, eq }) =>
              and(eq(table.id, input.gesture_id), eq(table.uuid, input.gesture_uuid)),
            columns: {
              id: true,
              uuid: true,
              text: true,
              script_id: true
            },
            // the font learners practice (at most one is current)
            with: {
              variants: {
                where: (variant, { eq }) => eq(variant.is_current, true),
                columns: { id: true, revision: true, gestures: true },
                limit: 1
              }
            }
          })
        );
        const current = gesture?.variants[0];

        // drafts (no current font) and gestures of scripts not shown to learners can't be
        // practiced (admins see every script)
        if (!gesture || !current || !isScriptDisplayed(gesture.script_id, ctx.user)) {
          return yield* Effect.fail(
            NotFoundError.make({ resource: 'text_gesture', message: 'Text gesture not found' })
          );
        }

        const practiced = yield* findPracticedVersion({
          gesture_id: gesture.id,
          current: {
            variant_id: current.id,
            revision: current.revision,
            gestures: current.gestures
          },
          practiced:
            input.variant_id !== undefined && input.revision !== undefined
              ? { variant_id: input.variant_id, revision: input.revision }
              : null
        });

        const storedGestures = practiced.gestures;
        // Match by `g.index`, not array position: the client sends `currentGesture.index`
        // and indexes are only equal to positions while every writer keeps them sequential.
        const posByIndex = new Map(storedGestures.map((g, pos) => [g.index, pos]));
        const strokes = storedGestures.map((g) => g.points);
        const scored = input.vectors.map((vector) => {
          const pos = posByIndex.get(vector.index);
          const target = pos === undefined ? undefined : strokes[pos];
          if (pos === undefined || !target || target.length === 0) {
            return { ok: false as const, index: vector.index, reason: 'unknown_index' as const };
          }
          if (vector.drawn_vector.length % 2 !== 0) {
            return { ok: false as const, index: vector.index, reason: 'bad_drawn' as const };
          }
          const drawn: GesturePoints[] = [];
          for (let i = 0; i < vector.drawn_vector.length; i += 2) {
            const x = vector.drawn_vector[i];
            const y = vector.drawn_vector[i + 1];
            if (!Number.isFinite(x) || !Number.isFinite(y)) {
              return { ok: false as const, index: vector.index, reason: 'bad_drawn' as const };
            }
            drawn.push([x, y]);
          }
          const result = scoreGlyphStroke(drawn, strokes, pos, {
            minTolerance: vector.min_tolerance
          });
          return {
            ok: true as const,
            index: vector.index,
            recorded_vector: target.flatMap(([x, y]) => [x, y]),
            drawn_vector: vector.drawn_vector,
            recorded_accuracy: result.score
          };
        });

        const bad = scored.find((s) => !s.ok);
        if (bad) {
          return yield* Effect.fail(
            bad.reason === 'unknown_index'
              ? BadRequestError.make({ message: `No stroke ${bad.index} on this gesture` })
              : BadRequestError.make({ message: `Invalid drawn stroke for stroke ${bad.index}` })
          );
        }

        // The HTTP driver has no interactive transactions, so a failed vectors insert
        // would orphan the parent row — remove it before the error propagates.
        const { id } = yield* dbRunHttp('submit_user_gesture_recording', async (db) => {
          const insertRecording = (version: { variant_id: number; revision: number } | null) =>
            db
              .insert(user_gesture_recordings)
              .values({
                text: gesture.text,
                script_id: gesture.script_id,
                completed: input.completed,
                user_id: userFields.user_id,
                text_gesture_variant_id: version?.variant_id ?? null,
                gesture_revision: version?.revision ?? null
              })
              .returning();
          // The practised variant can be deleted between reading it and this insert (no
          // transaction spans both). Its strokes were already scored, so keep the attempt and
          // drop the link, as deleting it a moment later would have (`on delete set null`).
          const [{ id }] = await insertRecording(practiced).catch((error: Error) => {
            if (isForeignKeyViolation(error, RECORDING_VARIANT_FK)) return insertRecording(null);
            throw error;
          });

          try {
            await db.insert(user_gesture_recording_vectors).values(
              // SAFETY: filtered by the bad-index check above; every entry is ok here.
              (scored as Extract<(typeof scored)[number], { ok: true }>[]).map((vector) => ({
                index: vector.index,
                recorded_vector: vector.recorded_vector,
                drawn_vector: vector.drawn_vector,
                recorded_accuracy: vector.recorded_accuracy,
                user_gesture_recording_id: id
              }))
            );
          } catch (error) {
            await db.delete(user_gesture_recordings).where(eq(user_gesture_recordings.id, id));
            throw error;
          }

          return { id };
        });

        if (userFields.user_id) {
          yield* invalidateAndRefreshCache({
            cache: CACHE.user.dashboard,
            params: { userId: userFields.user_id }
          });
        }

        return {
          success: true as const,
          recording_id: id
        };
      })
    )
  );

export const user_gesture_recordings_router = t.router({
  submit_user_gesture_recording: submit_user_gesture_recording_route
});
