import { Effect, Layer } from 'effect';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import type { RecordedQuery } from '~/agents/server/fake_database';
import * as schema from '~/db/schema';
import { BackgroundWork } from '~/effect/background';
import { Database } from '~/effect/database';
import { RedisClient } from '~/effect/redis';
import { MAX_BATCH_FONT_CHANGES } from '~/util/gesture_font_limits';
import {
  batchSetCurrentGestureVariants,
  setCurrentGestureVariant,
  text_gestures_router
} from './text_gestures';

const uuidOf = (id: number) => `11111111-1111-4111-8111-${String(id).padStart(12, '0')}`;

type Updates = Parameters<typeof batchSetCurrentGestureVariants>[0]['updates'];
/** `[variant id, gesture id, is_current, stroke_count]`, as the variants query selects them */
type VariantRow = [id: number, gestureId: number, isCurrent: boolean, strokeCount: number];

const update = (
  gestureId: number,
  variantId: number | null,
  expectedCurrentVariantId?: number | null
) => {
  const entry: Updates[number] = { gestureId, uuid: uuidOf(gestureId), variantId };
  if (expectedCurrentVariantId !== undefined) {
    entry.expectedCurrentVariantId = expectedCurrentVariantId;
  }
  return entry;
};

const makeLayer = (saved: { gestures: readonly number[]; variants: readonly VariantRow[] }) => {
  const deleted: string[] = [];
  const queries: RecordedQuery[] = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes('for no key update')) {
        return { rows: saved.gestures.map((id) => [id, uuidOf(id)]) };
      }
      return { rows: sql.startsWith('select') ? [...saved.variants] : [] };
    },
    { schema }
  );
  const query = <T>(_operation: string, body: (client: never) => T | PromiseLike<T>) =>
    // SAFETY: the proxy driver has the same Postgres query builder; only its transport differs.
    Effect.promise(async () => await body(db as never));
  const services = Layer.mergeAll(
    Layer.succeed(Database)({ run: query, transaction: query }),
    Layer.succeed(RedisClient)({
      get: () => Effect.succeed(null),
      set: () => Effect.succeed('OK'),
      del: (key) => Effect.sync(() => deleted.push(key))
    }),
    // what a refresh loads is not tested here, only which gestures are refreshed
    Layer.succeed(BackgroundWork)({ enqueue: () => Effect.void })
  );
  return { services, queries, deleted };
};

/** Runs a batch over these saved gestures; also returns the caches it refreshed. */
const run = async (
  updates: Updates,
  saved: { gestures: readonly number[]; variants: readonly VariantRow[] },
  options: { allowEmpty?: boolean } = {}
) => {
  const { services, queries, deleted } = makeLayer(saved);
  const exit = await Effect.runPromise(
    batchSetCurrentGestureVariants({ updates, allowEmpty: options.allowEmpty }).pipe(
      Effect.match({
        onSuccess: (value) => ({ value, error: undefined }),
        onFailure: (error) => ({ value: undefined, error })
      }),
      Effect.provide(services)
    )
  );
  return { ...exit, queries, deleted };
};

const isWrite = ({ sql }: RecordedQuery) => /^(insert|update|delete)/.test(sql);

/** Gesture 1 is current in font 11 (2 has 21, 3 is a draft); 22 is an empty variant (0 strokes). */
const SAVED = {
  gestures: [1, 2, 3],
  variants: [
    [11, 1, true, 4],
    [12, 1, false, 5],
    [21, 2, true, 3],
    [22, 2, false, 0],
    [31, 3, false, 6],
    [32, 3, false, 5]
  ]
} satisfies { gestures: number[]; variants: VariantRow[] };

describe('batchSetCurrentGestureVariants', () => {
  it('swaps, publishes and drafts gestures in one go, clearing before setting', async () => {
    const { value, queries } = await run([update(3, 32), update(1, 12), update(2, null)], SAVED);
    expect(value).toEqual({ ok: true, updatedCount: 3, skippedCount: 0 });

    const [clear, set, touch, ...others] = queries.filter(isWrite);
    expect(others).toEqual([]);
    expect(clear?.sql).toMatch(
      /^update "text_gesture_variants" set "is_current" = \$1.*"text_gesture_id" in .* and .*"is_current" = /
    );
    expect(clear?.params[0]).toBe(false);
    expect(clear?.params).toEqual(expect.arrayContaining([1, 2, 3]));
    expect(set?.sql).toMatch(/^update "text_gesture_variants" set "is_current" = \$1/);
    expect(set?.params[0]).toBe(true);
    // the drafted gesture 2 gets no current variant
    expect(set?.params.slice(-2)).toEqual([12, 32]);
    expect(touch?.sql).toMatch(/^update "text_gestures" set "updated_at" = /);
    expect(touch?.params.slice(-3)).toEqual([1, 2, 3]);
  });

  it('locks the gestures in id order, whatever order they come in', async () => {
    const { queries } = await run([update(3, 32), update(1, 12), update(2, null)], SAVED);
    expect(queries[0]?.sql).toMatch(
      /from "text_gestures" where .* order by "text_gestures"\."id" asc for no key update$/
    );
    expect(queries[0]?.params).toEqual([1, 2, 3]);
  });

  it('leaves gestures that already have the wanted font alone', async () => {
    const { value, queries, deleted } = await run(
      [update(1, 11), update(2, 22), update(3, null)],
      SAVED,
      { allowEmpty: true }
    );
    expect(value).toEqual({ ok: true, updatedCount: 1, skippedCount: 2 });
    const touch = queries.find(({ sql }) => sql.startsWith('update "text_gestures"'));
    expect(touch?.params.slice(1)).toEqual([2]);
    expect(deleted).toHaveLength(1);
  });

  it('writes nothing when every gesture has its font already', async () => {
    const { value, queries, deleted } = await run([update(1, 11), update(3, null)], SAVED);
    expect(value).toEqual({ ok: true, updatedCount: 0, skippedCount: 2 });
    expect(queries.filter(isWrite)).toEqual([]);
    expect(deleted).toEqual([]);
  });

  it('only clears when every change is a move to draft', async () => {
    const { queries } = await run([update(1, null), update(2, null)], SAVED);
    const writes = queries.filter(isWrite);
    expect(writes).toHaveLength(2);
    expect(writes[0]?.params[0]).toBe(false);
    expect(writes[1]?.sql).toMatch(/^update "text_gestures"/);
  });

  it('refreshes the learners’ cache of every changed gesture', async () => {
    const { deleted } = await run([update(3, 32), update(1, 12)], SAVED);
    expect([...deleted].sort()).toEqual([
      expect.stringContaining(`:1:${uuidOf(1)}`),
      expect.stringContaining(`:3:${uuidOf(3)}`)
    ]);
  });

  it('refuses a gesture listed twice before touching the database', async () => {
    const { error, queries } = await run([update(1, 11), update(1, 12)], SAVED);
    expect(error).toMatchObject({ _tag: 'BadRequestError' });
    expect(queries).toEqual([]);
  });

  it('rejects cleanly when a gesture is gone or its uuid is another one', async () => {
    const gone = await run([update(1, 12), update(9, null)], SAVED);
    expect(gone.value).toEqual({ ok: false, reason: 'missing', gestureIds: [9] });
    expect(gone.queries.filter(isWrite)).toEqual([]);

    const other = await run([{ ...update(1, 12), uuid: uuidOf(2) }], SAVED);
    expect(other.value).toEqual({ ok: false, reason: 'missing', gestureIds: [1] });
    expect(other.queries.filter(isWrite)).toEqual([]);
  });

  it('rejects cleanly when a variant is gone or belongs to another gesture', async () => {
    for (const variantId of [99, 22]) {
      const { value, queries, deleted } = await run([update(1, variantId), update(3, 32)], SAVED);
      expect(value).toEqual({ ok: false, reason: 'missing_variant', gestureIds: [1] });
      expect(queries.filter(isWrite)).toEqual([]);
      expect(deleted).toEqual([]);
    }
  });

  it('rejects with conflict when current changed elsewhere since staging', async () => {
    // caller thought gesture 1 was Draft (null), but 11 is current now and caller wants 12
    const { value, queries, deleted } = await run(
      [update(1, 12, null), update(3, 32, null)],
      SAVED
    );
    expect(value).toEqual({ ok: false, reason: 'conflict', gestureIds: [1] });
    expect(queries.filter(isWrite)).toEqual([]);
    expect(deleted).toEqual([]);

    // if another tab already moved it to the exact wanted font (11), treat as harmless no-op
    const already = await run([update(1, 11, null)], SAVED);
    expect(already.value).toEqual({ ok: true, updatedCount: 0, skippedCount: 1 });
  });

  it('refuses empty (0-stroke) targets unless allowEmpty is true', async () => {
    const blocked = await run([update(2, 22, 21)], SAVED);
    expect(blocked.value).toEqual({ ok: false, reason: 'empty_variant', gestureIds: [2] });
    expect(blocked.queries.filter(isWrite)).toEqual([]);

    const allowed = await run([update(2, 22, 21)], SAVED, { allowEmpty: true });
    expect(allowed.value).toEqual({ ok: true, updatedCount: 1, skippedCount: 0 });
  });
});

describe('setCurrentGestureVariant', () => {
  it('delegates to batch logic, allows empty variants, and maps missing to NotFoundError', async () => {
    const okLayer = makeLayer(SAVED);
    const ok = await Effect.runPromise(
      setCurrentGestureVariant({ gestureId: 2, uuid: uuidOf(2), variantId: 22 }).pipe(
        Effect.provide(okLayer.services)
      )
    );
    expect(ok).toEqual({ currentVariantId: 22 });

    const missingLayer = makeLayer(SAVED);
    const missing = await Effect.runPromise(
      setCurrentGestureVariant({ gestureId: 9, uuid: uuidOf(9), variantId: null }).pipe(
        Effect.flip,
        Effect.provide(missingLayer.services)
      )
    );
    expect(missing).toMatchObject({ _tag: 'NotFoundError', resource: 'text_gesture' });

    const badVarLayer = makeLayer(SAVED);
    const badVar = await Effect.runPromise(
      setCurrentGestureVariant({ gestureId: 1, uuid: uuidOf(1), variantId: 99 }).pipe(
        Effect.flip,
        Effect.provide(badVarLayer.services)
      )
    );
    expect(badVar).toMatchObject({ _tag: 'NotFoundError', resource: 'text_gesture_variant' });
  });
});

describe('batch_set_current_variants', () => {
  const caller = (role: 'admin' | 'user') =>
    // SAFETY: the route only reads the user's role before it checks its input.
    text_gestures_router.createCaller({ user: { role } } as never);

  it('is for admins only', async () => {
    await expect(
      caller('user').batch_set_current_variants({ updates: [update(1, 11)] })
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('refuses an empty batch, one over the limit and a gesture listed twice', async () => {
    const tooMany = Array.from({ length: MAX_BATCH_FONT_CHANGES + 1 }, (_, i) => update(i + 1, 1));
    for (const updates of [[], tooMany, [update(1, 11), update(1, 12)]]) {
      await expect(caller('admin').batch_set_current_variants({ updates })).rejects.toMatchObject({
        code: 'BAD_REQUEST'
      });
    }
  });
});
