import { sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { text_gesture_variants } from '~/db/schema';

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
