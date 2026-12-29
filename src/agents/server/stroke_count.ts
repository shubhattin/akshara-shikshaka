import { sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { text_gesture_revisions, text_gesture_variants } from '~/db/schema';

/**
 * Strokes a `gestures` column really has: entries with at least one point. Matches the UI, which
 * skips empty strokes, so "no strokes" means the same in badges, the queue and the pickers.
 */
export const strokeCountExpr = (gestures: AnyPgColumn) =>
  sql<number>`(
  select count(*)::int from jsonb_array_elements(${gestures}) as stroke
  where jsonb_array_length(coalesce(stroke -> 'points', '[]'::jsonb)) > 0
)`.mapWith(Number);

/**
 * Drawn strokes saved in a variant: the query must select from or join `text_gesture_variants`.
 * With a left join, a gesture without a matching variant counts 0.
 */
export const savedStrokeCount = strokeCountExpr(text_gesture_variants.gestures);

/**
 * The variant's strokes are still the ones "+ Add font" copied from another font (revision source
 * `copy`): its latest revision that could change strokes is the copy. `font` revisions (the bulk
 * glyph tools) only move the glyph, so they keep a copy unverified; saving it in the editor,
 * applying a proposal or restoring a version makes it trusted. The query must select from or join
 * `text_gesture_variants`.
 */
export const isCopiedVariant = sql<boolean>`coalesce((
  select r.source = 'copy' from ${text_gesture_revisions} r
  where r.text_gesture_variant_id = ${text_gesture_variants.id}
    and r.revision_no <= ${text_gesture_variants.revision}
    and r.source <> 'font'
  order by r.revision_no desc
  limit 1
), false)`;

/** Not an unedited copy: usable as a base akṣara or a sign-transfer donor. */
export const isTrustedVariant = sql<boolean>`not ${isCopiedVariant}`;
