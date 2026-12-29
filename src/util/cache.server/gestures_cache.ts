import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { text_gesture_variants, text_gestures } from '~/db/schema';
import { createCache, fromDb } from '~/effect/cache';

/** What learners practice: a gesture in its current font. Null for a draft (no current font). */
const gesture_data = createCache({
  // v4: the variant's id and revision, recorded on practice attempts (Dec 2026)
  // v3: the current font variant, with its font_family (Dec 2026)
  // v2: stroke colors became StrokeColorIds (Dec 2026); entries cached before hold hex colors
  keyPrefix: 'text_gesture_data_v4',
  schema: z.object({
    gesture_id: z.int(),
    gesture_uuid: z.uuid()
  }),
  keyBuilder: ({ gesture_id, gesture_uuid }) => `${gesture_id}:${gesture_uuid}`,
  fetch: ({ gesture_id, gesture_uuid }) =>
    fromDb('gesture_data', async (db) => {
      const [gesture] = await db
        .select({
          id: text_gestures.id,
          uuid: text_gestures.uuid,
          text: text_gestures.text,
          script_id: text_gestures.script_id,
          // sent back with practice attempts: what the learner practised against
          variant_id: text_gesture_variants.id,
          revision: text_gesture_variants.revision,
          font_family: text_gesture_variants.font_family,
          gestures: text_gesture_variants.gestures
        })
        .from(text_gestures)
        .innerJoin(
          text_gesture_variants,
          and(
            eq(text_gesture_variants.text_gesture_id, text_gestures.id),
            eq(text_gesture_variants.is_current, true)
          )
        )
        .where(and(eq(text_gestures.id, gesture_id), eq(text_gestures.uuid, gesture_uuid)))
        .limit(1);
      return gesture ?? null;
    })
});

export type GesturesCacheLoaders = {
  gesture_data: typeof gesture_data;
};

export const gestures_cache_loaders: GesturesCacheLoaders = {
  gesture_data
};
