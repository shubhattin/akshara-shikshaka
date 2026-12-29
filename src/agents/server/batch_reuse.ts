import { Effect } from 'effect';
import { and, eq, inArray, isNull, like, or, sql } from 'drizzle-orm';
import { agent_batch_items, text_gesture_variants, text_gestures } from '~/db/schema';
import { dbRun } from '~/effect/database';
import { rankSignDonors, SIGN_TRANSFER_TOOL_CALL_PREFIX } from '~/agents/batch';
import { baseTexts } from '~/agents/gesture_creator/base_strokes';
import { splitSignText } from '~/agents/gesture_creator/sign_transfer';
import { compareSigns } from '~/components/pages/agents/batches/review_groups';
import type { FontFamily } from '~/state/font_families';
import { newGlyphForScript } from '~/state/font_scripts';
import { isTrustedVariant, savedStrokeCount } from './stroke_count';

export type ReusePreviewSelectedRow = {
  id: number;
  text: string;
  script_id: number;
  agent_notes: string;
  font_size: number | null;
};

export type ReusePreviewDrawnRow = {
  id: number;
  text: string;
  script_id: number;
  font_size: number;
  is_trusted: boolean;
};

export type SignDonorOption = {
  gesture_id: number;
  text: string;
  base: string;
  font_size: number;
};

export type DonorBaseSummary = {
  base: string;
  covered_signs: number;
  total_signs: number;
  donor_texts: string[];
};

export type ScriptSignPreview = {
  sign: string;
  /** Selected signed gestures eligible for transfer (trusted base, no notes, not previously rejected) */
  eligible_count: number;
  /** Gesture ids of eligible targets for this sign (used to exclude self-donors per target) */
  eligible_ids: number[];
  /** All selected gestures carrying this sign (including skipped ones) */
  selected_count: number;
  /** Typical target font_size for this sign in the selection (used to order donors) */
  target_font_size: number;
  /** True when selected targets for this sign have more than one distinct font_size */
  mixed_font_sizes: boolean;
  /** All valid same-font trusted donors for this sign, in default priority order */
  donors: SignDonorOption[];
};

export type ScriptTransferPreview = {
  script_id: number;
  donor_bases: DonorBaseSummary[];
  signs: ScriptSignPreview[];
};

export type BatchReusePreview = {
  base: {
    needs_base: number;
    with_base: number;
    missing: string[];
    /** Missing bases that do have strokes in this font, but only as unedited copies from another font */
    missing_copied: string[];
    /** Missing bases that are part of this batch's selection (cannot be reused within the same batch) */
    missing_in_batch: string[];
  };
  transfer: {
    signed_selected: number;
    eligible_selected: number;
    skipped_missing_base: number;
    skipped_has_notes: number;
    skipped_prior_rejection: number;
    scripts: ScriptTransferPreview[];
  };
};

const EMPTY_PREVIEW: BatchReusePreview = {
  base: { needs_base: 0, with_base: 0, missing: [], missing_copied: [], missing_in_batch: [] },
  transfer: {
    signed_selected: 0,
    eligible_selected: 0,
    skipped_missing_base: 0,
    skipped_has_notes: 0,
    skipped_prior_rejection: 0,
    scripts: []
  }
};

const median = (values: readonly number[]): number => {
  if (values.length === 0) return 15;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
};

const textKey = (scriptId: number, text: string) => `${scriptId}|${text.normalize('NFC')}`;

function computeBaseCoverage(input: {
  selected: readonly ReusePreviewSelectedRow[];
  trustedBases: ReadonlySet<string>;
  copiedBases: ReadonlySet<string>;
}): BatchReusePreview['base'] {
  const { selected, trustedBases, copiedBases } = input;
  const selectedKeys = new Set(selected.map((row) => textKey(row.script_id, row.text)));
  let needs_base = 0;
  let with_base = 0;
  const missing = new Set<string>();
  const missing_copied = new Set<string>();
  const missing_in_batch = new Set<string>();

  for (const g of selected) {
    const texts = baseTexts(g.text);
    if (texts.length === 0) continue;
    needs_base++;
    if (texts.some((t) => trustedBases.has(textKey(g.script_id, t)))) {
      with_base++;
      continue;
    }
    const label = splitSignText(g.text)?.base ?? texts.at(-1)!;
    missing.add(label);
    const key = textKey(g.script_id, label);
    if (copiedBases.has(key)) missing_copied.add(label);
    if (selectedKeys.has(key)) missing_in_batch.add(label);
  }
  return {
    needs_base,
    with_base,
    missing: [...missing],
    missing_copied: [...missing_copied],
    missing_in_batch: [...missing_in_batch]
  };
}

function collectTrustedDonors(
  drawn: readonly ReusePreviewDrawnRow[],
  trustedBases: ReadonlySet<string>
): Map<string, SignDonorOption[]> {
  const donorsByScriptSign = new Map<string, SignDonorOption[]>();
  for (const row of drawn) {
    if (!row.is_trusted) continue;
    const parts = splitSignText(row.text);
    if (!parts || !trustedBases.has(textKey(row.script_id, parts.base))) continue;
    const key = `${row.script_id}|${parts.sign}`;
    const list = donorsByScriptSign.get(key) ?? [];
    list.push({
      gesture_id: row.id,
      text: row.text,
      base: parts.base,
      font_size: row.font_size
    });
    donorsByScriptSign.set(key, list);
  }
  return donorsByScriptSign;
}

function summarizeDonorBases(signs: readonly ScriptSignPreview[]): DonorBaseSummary[] {
  const baseCoverage = new Map<
    string,
    { signs: Set<string>; donorTexts: string[]; minId: number }
  >();
  for (const s of signs) {
    for (const donor of s.donors) {
      const entry = baseCoverage.get(donor.base) ?? {
        signs: new Set<string>(),
        donorTexts: [],
        minId: donor.gesture_id
      };
      if (!entry.signs.has(s.sign)) {
        entry.signs.add(s.sign);
        entry.donorTexts.push(donor.text);
      }
      if (donor.gesture_id < entry.minId) entry.minId = donor.gesture_id;
      baseCoverage.set(donor.base, entry);
    }
  }
  return [...baseCoverage.entries()]
    .sort(([, a], [, b]) => b.signs.size - a.signs.size || a.minId - b.minId)
    .map(([base, entry]) => ({
      base,
      covered_signs: entry.signs.size,
      total_signs: signs.length,
      donor_texts: entry.donorTexts
    }));
}

function computeTransferPreview(input: {
  selected: readonly ReusePreviewSelectedRow[];
  trustedBases: ReadonlySet<string>;
  donorsByScriptSign: ReadonlyMap<string, SignDonorOption[]>;
  rejectedTransferIds: ReadonlySet<number>;
}): BatchReusePreview['transfer'] {
  const { selected, trustedBases, donorsByScriptSign, rejectedTransferIds } = input;
  let signed_selected = 0;
  let eligible_selected = 0;
  let skipped_missing_base = 0;
  let skipped_has_notes = 0;
  let skipped_prior_rejection = 0;

  type SignBucket = {
    selected_ids: number[];
    eligible_ids: number[];
    target_font_sizes: number[];
  };
  const perScript = new Map<number, Map<string, SignBucket>>();

  for (const g of selected) {
    const parts = splitSignText(g.text);
    if (!parts) continue;
    signed_selected++;

    const signMap = perScript.get(g.script_id) ?? new Map<string, SignBucket>();
    const bucket = signMap.get(parts.sign) ?? {
      selected_ids: [],
      eligible_ids: [],
      target_font_sizes: []
    };
    bucket.selected_ids.push(g.id);
    const defaultSize = newGlyphForScript(g.script_id)?.font_size ?? 15;
    bucket.target_font_sizes.push(g.font_size ?? defaultSize);
    signMap.set(parts.sign, bucket);
    perScript.set(g.script_id, signMap);

    if (!trustedBases.has(textKey(g.script_id, parts.base))) {
      skipped_missing_base++;
    } else if (g.agent_notes.trim() !== '') {
      skipped_has_notes++;
    } else if (rejectedTransferIds.has(g.id)) {
      skipped_prior_rejection++;
    } else {
      eligible_selected++;
      bucket.eligible_ids.push(g.id);
    }
  }

  const scripts: ScriptTransferPreview[] = [...perScript.entries()]
    .sort(([a], [b]) => a - b)
    .map(([script_id, signMap]) => {
      const signs: ScriptSignPreview[] = [...signMap.entries()]
        .sort(([a], [b]) => compareSigns(a, b))
        .map(([sign, bucket]) => {
          const rawDonors = donorsByScriptSign.get(`${script_id}|${sign}`) ?? [];
          // A gesture cannot transfer from itself: omit a donor when it is the only selected target.
          const singleSelectedId = bucket.selected_ids.length === 1 ? bucket.selected_ids[0] : null;
          const usable =
            singleSelectedId === null
              ? rawDonors
              : rawDonors.filter((donor) => donor.gesture_id !== singleSelectedId);
          const targetFontSize = median(bucket.target_font_sizes);
          const mixedFontSizes = new Set(bucket.target_font_sizes).size > 1;
          const { ordered } = rankSignDonors(usable, {
            scriptId: script_id,
            sign,
            targetFontSize
          });
          return {
            sign,
            eligible_count: bucket.eligible_ids.length,
            eligible_ids: bucket.eligible_ids,
            selected_count: bucket.selected_ids.length,
            target_font_size: targetFontSize,
            mixed_font_sizes: mixedFontSizes,
            donors: ordered
          };
        });
      return { script_id, donor_bases: summarizeDonorBases(signs), signs };
    });

  return {
    signed_selected,
    eligible_selected,
    skipped_missing_base,
    skipped_has_notes,
    skipped_prior_rejection,
    scripts
  };
}

/**
 * Pure calculation of base-stroke coverage and same-font sign-transfer donor availability for a
 * batch selection. Keeps the New Batch preview and runtime `trySignTransferForGesture` in sync.
 */
export function computeBatchReusePreview(input: {
  selected: readonly ReusePreviewSelectedRow[];
  drawn: readonly ReusePreviewDrawnRow[];
  rejectedTransferIds: ReadonlySet<number>;
}): BatchReusePreview {
  const { selected, drawn, rejectedTransferIds } = input;
  if (selected.length === 0) return EMPTY_PREVIEW;

  const trustedBases = new Set<string>();
  const copiedBases = new Set<string>();
  for (const row of drawn) {
    const key = textKey(row.script_id, row.text);
    if (row.is_trusted) trustedBases.add(key);
    else copiedBases.add(key);
  }

  return {
    base: computeBaseCoverage({ selected, trustedBases, copiedBases }),
    transfer: computeTransferPreview({
      selected,
      trustedBases,
      donorsByScriptSign: collectTrustedDonors(drawn, trustedBases),
      rejectedTransferIds
    })
  };
}

/**
 * Preview base-stroke reuse and same-font zero-LLM sign transfer availability for a New Batch
 * selection. Fetches lightweight metadata only (never stroke JSONB).
 */
export const getBatchReusePreview = Effect.fn('agents.batch_reuse_preview')(function* (
  ids: readonly number[],
  fontFamily: FontFamily
) {
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) return EMPTY_PREVIEW;

  const selected = yield* dbRun('agents.batch_reuse_preview.selected', (client) =>
    client
      .select({
        id: text_gestures.id,
        text: text_gestures.text,
        script_id: text_gestures.script_id,
        agent_notes: text_gestures.agent_notes,
        font_size: text_gesture_variants.font_size
      })
      .from(text_gestures)
      .leftJoin(
        text_gesture_variants,
        and(
          eq(text_gesture_variants.text_gesture_id, text_gestures.id),
          eq(text_gesture_variants.font_family, fontFamily)
        )
      )
      .where(inArray(text_gestures.id, uniqueIds))
  );
  if (selected.length === 0) return EMPTY_PREVIEW;

  const scriptIds = [...new Set(selected.map((row) => row.script_id))];

  const [drawn, rejected] = yield* Effect.all(
    [
      dbRun('agents.batch_reuse_preview.drawn', (client) =>
        client
          .select({
            id: text_gestures.id,
            text: text_gestures.text,
            script_id: text_gestures.script_id,
            font_size: text_gesture_variants.font_size,
            is_trusted: isTrustedVariant
          })
          .from(text_gestures)
          .innerJoin(
            text_gesture_variants,
            eq(text_gesture_variants.text_gesture_id, text_gestures.id)
          )
          .where(
            and(
              inArray(text_gestures.script_id, scriptIds),
              eq(text_gesture_variants.font_family, fontFamily),
              sql`${savedStrokeCount} > 0`
            )
          )
      ),
      dbRun('agents.batch_reuse_preview.rejected', (client) =>
        client
          .selectDistinct({ gesture_id: agent_batch_items.text_gesture_id })
          .from(agent_batch_items)
          .where(
            and(
              inArray(agent_batch_items.text_gesture_id, uniqueIds),
              eq(agent_batch_items.font_family, fontFamily),
              eq(agent_batch_items.status, 'rejected'),
              or(
                isNull(agent_batch_items.chat_id),
                like(agent_batch_items.tool_call_id, `${SIGN_TRANSFER_TOOL_CALL_PREFIX}%`)
              )
            )
          )
      )
    ],
    { concurrency: 2 }
  );

  return computeBatchReusePreview({
    selected,
    drawn,
    rejectedTransferIds: new Set(rejected.map((row) => row.gesture_id))
  });
});
