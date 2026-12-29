import { Effect } from 'effect';
import { describe, expect, it } from 'vitest';
import { REVISION_SOURCES, REVISION_SOURCE_META } from '~/agents/gesture_review';
import type { FontFamily } from '~/state/font_families';
import { recordingDatabase } from './fake_database';
import { countGesturesWithBase, findBaseGesture } from './gestures';
import { trySignTransferForGesture } from './sign_transfer';

const SANS: FontFamily = 'Noto_Sans_Devanagari';

/** The copy check `isTrustedVariant` adds to a query. */
const excludesCopies = (sql: string) =>
  /not coalesce\(\(\s*select r\.source = 'copy' from "text_gesture_revisions" r/.test(sql) &&
  sql.includes(`r.text_gesture_variant_id = "text_gesture_variants"."id"`) &&
  sql.includes(`r.revision_no <= "text_gesture_variants"."revision"`) &&
  sql.includes(`r.source <> 'font'`);

describe('copy revisions', () => {
  it('is a labelled revision source', () => {
    expect(REVISION_SOURCES).toContain('copy');
    expect(REVISION_SOURCE_META.copy.label).toBe('Copied from another font');
  });

  it('never picks an unedited copy as a base akṣara', async () => {
    const db = recordingDatabase();
    const base = await Effect.runPromise(
      findBaseGesture({ id: 2, text: 'का', script_id: 1, font_family: SANS }).pipe(
        Effect.provide(db.layer)
      )
    );
    expect(base).toBeNull();
    const [query] = db.queries;
    expect(query?.operation).toBe('agents.find_base_gesture');
    expect(excludesCopies(query!.sql)).toBe(true);
    expect(query!.sql).toContain(`"text_gesture_variants"."font_family" =`);
  });

  it('does not count an unedited copy as base coverage', async () => {
    const db = recordingDatabase({ 'agents.count_gestures_with_base.gestures': [['का', 1]] });
    const counts = await Effect.runPromise(
      countGesturesWithBase([2], SANS).pipe(Effect.provide(db.layer))
    );
    expect(counts).toEqual({ with_base: 0, needs_base: 1, missing: ['क'] });
    const bases = db.queries.find((q) => q.operation === 'agents.count_gestures_with_base.bases');
    expect(bases && excludesCopies(bases.sql)).toBe(true);
  });

  it('never transfers a sign from or onto an unedited copy', async () => {
    const db = recordingDatabase();
    const outcome = await Effect.runPromise(
      trySignTransferForGesture({
        id: 2,
        uuid: '22222222-2222-4222-8222-222222222222',
        text: 'का',
        script_id: 1,
        gestures: [],
        agent_notes: '',
        font_family: SANS,
        font_size: 12,
        text_center_offset: [0, 0]
      }).pipe(Effect.provide(db.layer))
    );
    expect(outcome).toBeNull();
    for (const operation of [
      'agents.sign_transfer.target_base',
      'agents.sign_transfer.donors_meta'
    ]) {
      const query = db.queries.find((q) => q.operation === operation);
      expect(query && excludesCopies(query.sql), operation).toBe(true);
    }
  });
});
