import { Effect, Layer } from 'effect';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import type { RecordedQuery } from '~/agents/server/fake_database';
import * as schema from '~/db/schema';
import { Database } from '~/effect/database';
import type { FontFamily } from '~/state/font_families';
import { script_list_obj } from '~/state/lang_list';
import { getGesturesByCategory } from './gesture_categories';

const SANS: FontFamily = 'Noto_Sans_Devanagari';
const SERIF: FontFamily = 'Noto_Serif_Devanagari';
const ADOBE: FontFamily = 'Adobe_Devanagari';
const UUID = '11111111-1111-4111-8111-111111111111';
const AT = '2026-12-01 10:00:00';

/** The category's gestures and their variants, as rows in the order the queries select them. */
const list = async (
  gestures: readonly unknown[][],
  variants: readonly unknown[][],
  font_family?: FontFamily
) => {
  const queries: RecordedQuery[] = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params });
      return { rows: sql.includes('from "text_gesture_variants"') ? [...variants] : [...gestures] };
    },
    { schema }
  );
  const query = <T>(_operation: string, body: (client: never) => T | PromiseLike<T>) =>
    // SAFETY: the proxy driver has the same Postgres query builder; only its transport differs.
    Effect.promise(async () => await body(db as never));
  const result = await Effect.runPromise(
    getGesturesByCategory({
      category_id: 3,
      script_id: script_list_obj.Devanagari,
      lang_id: 1,
      font_family
    }).pipe(Effect.provide(Layer.succeed(Database)({ run: query, transaction: query })))
  );
  return { ...result, queries };
};

const gesture = (id: number, text: string) => [id, UUID, text, `key${id}`, null, AT, id];
const variant = (
  id: number,
  gestureId: number,
  font: FontFamily,
  over: { current?: boolean; strokes?: number; copied?: boolean } = {}
) => [id, gestureId, font, over.current ?? false, AT, over.strokes ?? 0, over.copied ?? false];

describe('getGesturesByCategory', () => {
  const GESTURES = [gesture(1, 'अ'), gesture(2, 'आ')];
  const VARIANTS = [
    variant(13, 1, SERIF, { strokes: 4, copied: true }),
    variant(12, 1, ADOBE),
    variant(11, 1, SANS, { strokes: 5, current: true }),
    variant(21, 2, SANS, { strokes: 6 })
  ];

  it('lists every variant of a gesture in the order of the script’s fonts', async () => {
    const { gestures, queries } = await list(GESTURES, VARIANTS);
    expect(queries).toHaveLength(2);
    expect(gestures[0]).toMatchObject({ id: 1, uuid: UUID, current_font: SANS, stroke_count: 5 });
    expect(gestures[0]?.variants).toEqual([
      { id: 11, font_family: SANS, stroke_count: 5, is_current: true, is_copied: false },
      { id: 12, font_family: ADOBE, stroke_count: 0, is_current: false, is_copied: false },
      { id: 13, font_family: SERIF, stroke_count: 4, is_current: false, is_copied: true }
    ]);
    expect(gestures[1]).toMatchObject({ is_draft: true, variants: [{ id: 21 }] });
  });

  it('lists the same variants while the list shows one font', async () => {
    const { gestures } = await list(GESTURES, VARIANTS, ADOBE);
    expect(gestures[0]).toMatchObject({ has_selected_font: true, stroke_count: 0 });
    expect(gestures[0]?.variants).toHaveLength(3);
    expect(gestures[1]).toMatchObject({ has_selected_font: false, variants: [{ id: 21 }] });
  });

  it('asks whether each variant is a copy by the variant’s own id', async () => {
    const { queries } = await list(GESTURES, VARIANTS);
    const sql = queries[1]?.sql ?? '';
    // unqualified, "id" would be the revision's own
    expect(sql).toContain('r.text_gesture_variant_id = "text_gesture_variants"."id"');
    expect(sql).toContain('r.revision_no <= "text_gesture_variants"."revision"');
  });

  it('asks for no variants of an empty category', async () => {
    const { gestures, queries } = await list([], []);
    expect(gestures).toEqual([]);
    expect(queries).toHaveLength(1);
  });
});
