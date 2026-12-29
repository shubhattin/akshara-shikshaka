import { Effect } from 'effect';
import { and, eq, inArray, isNull, like, ne, or, sql } from 'drizzle-orm';
import { agent_batch_items, text_gesture_variants, text_gestures } from '~/db/schema';
import { dbRun } from '~/effect/database';
import {
  DEFAULT_BATCH_PROMPT,
  SIGN_TRANSFER_TOOL_CALL_PREFIX,
  rankSignDonors,
  type BatchReference,
  type BatchReuseConfig
} from '~/agents/batch';
import { rasterizeGlyph } from '~/agents/gesture_creator/glyph_raster';
import { serverCanvasEnv } from '~/agents/gesture_creator/server_canvas.server';
import { buildSkeletonGraph } from '~/agents/gesture_creator/skeleton';
import {
  applySignTemplate,
  extractSignTemplate,
  splitSignText,
  type SignTemplate,
  type TransferGestureInput,
  type TransferOutcome
} from '~/agents/gesture_creator/sign_transfer';
import type { FontFamily } from '~/state/font_families';
import { isTrustedVariant, savedStrokeCount } from './stroke_count';

/** Try at most this many extractable donors before falling back to the LLM. */
const MAX_EXTRACTABLE_DONORS = 3;

/** Fetch at most this many candidate donor pairs (so unextractable ligatures don't starve valid ones). */
const MAX_CANDIDATE_DONORS = 12;

/** Fetch full stroke rows in small chunks to avoid loading unused JSONB payloads. */
const DONOR_FETCH_CHUNK = 3;

/**
 * Bounded in-memory template cache keyed by donor+base variant ids & revisions (warm across a
 * batch). Variants, not gestures: every font of a gesture counts its own revisions.
 */
const MAX_TEMPLATE_CACHE = 256;
const templateCache = new Map<string, SignTemplate | null>();

function getCachedTemplate(key: string): SignTemplate | null | undefined {
  if (!templateCache.has(key)) return undefined;
  const value = templateCache.get(key)!;
  // refresh LRU recency
  templateCache.delete(key);
  templateCache.set(key, value);
  return value;
}

function setCachedTemplate(key: string, value: SignTemplate | null) {
  if (templateCache.has(key)) templateCache.delete(key);
  else if (templateCache.size >= MAX_TEMPLATE_CACHE) {
    const oldest = templateCache.keys().next().value;
    if (oldest !== undefined) templateCache.delete(oldest);
  }
  templateCache.set(key, value);
}

const metaColumns = {
  id: text_gestures.id,
  variant_id: text_gesture_variants.id,
  text: text_gestures.text,
  font_size: text_gesture_variants.font_size,
  revision: text_gesture_variants.revision
};

const gestureColumns = {
  id: text_gestures.id,
  variant_id: text_gesture_variants.id,
  uuid: text_gestures.uuid,
  text: text_gestures.text,
  script_id: text_gestures.script_id,
  font_family: text_gesture_variants.font_family,
  font_size: text_gesture_variants.font_size,
  text_center_offset: text_gesture_variants.text_center_offset,
  gestures: text_gesture_variants.gestures
};

const variantOfGesture = eq(text_gesture_variants.text_gesture_id, text_gestures.id);

type DonorPair = Record<'donorTarget' | 'donorBase', { variant_id: number; revision: number }>;

const templateKey = ({ donorTarget, donorBase }: DonorPair) =>
  `${donorBase.variant_id}:${donorBase.revision}|${donorTarget.variant_id}:${donorTarget.revision}`;

export type ServerTransferResult = Extract<TransferOutcome, { ok: true }> & {
  donorId: number;
};

/**
 * Only attempt zero-LLM deterministic transfer when sign transfer is enabled, no critique
 * reference, per-gesture admin notes, or manual re-run are involved.
 *
 * When `reuseConfig` is explicitly stored on the batch, its `sign_transfer` toggle controls
 * whether transfer runs (custom prompts still apply to items that fall back to the LLM).
 * Legacy batches without `reuseConfig` keep the original default-prompt-only guard.
 */
export function canTrySignTransfer(input: {
  prompt: string;
  reference: BatchReference;
  agentNotes: string;
  attempts: number;
  chatId: string | null;
  reuseConfig?: BatchReuseConfig | null;
}): boolean {
  const transferEnabled =
    input.reuseConfig !== undefined && input.reuseConfig !== null
      ? input.reuseConfig.sign_transfer
      : input.prompt.trim() === DEFAULT_BATCH_PROMPT.trim();
  return (
    transferEnabled &&
    input.reference === 'none' &&
    input.agentNotes.trim() === '' &&
    input.attempts === 1 &&
    input.chatId === null
  );
}

const yieldEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Attempt deterministic sign transfer for `target` using a saved donor with the same trailing
 * sign in the same script and font (sign and base geometry are only comparable within one font,
 * see `applySignTemplate`). `target` may be a font the gesture has no variant in yet. Because
 * batch proposals are never auto-applied, every saved gesture was manually drawn or explicitly
 * accepted. Returns null whenever no suitable donor passes all conservative geometry & grading
 * gates (caller falls back to the LLM Gesture Creator).
 */
export const trySignTransferForGesture = Effect.fn('agents.try_sign_transfer')(function* (
  target: TransferGestureInput & { agent_notes: string; font_family: FontFamily },
  reuseConfig?: BatchReuseConfig | null
) {
  if (target.agent_notes.trim() !== '') return null;
  const split = splitSignText(target.text);
  if (!split) return null;

  // Respect per-sign explicit opt-out (`sign_donors[key] === null`) before touching the DB.
  if (
    rankSignDonors([], {
      scriptId: target.script_id,
      sign: split.sign,
      config: reuseConfig
    }).disabled
  ) {
    yield* Effect.annotateCurrentSpan('sign_transfer.outcome', 'skipped_sign_disabled');
    return null;
  }

  /** Gestures of the target's script drawn in the target's font (never an unedited copy) */
  const drawnInFont = and(
    eq(text_gestures.script_id, target.script_id),
    eq(text_gesture_variants.font_family, target.font_family),
    sql`${savedStrokeCount} > 0`,
    isTrustedVariant
  );

  // Lightweight queries first (no `gestures` JSONB for candidate donors) + check if an earlier
  // deterministic transfer for this gesture and font was explicitly rejected (if so, let the LLM handle it).
  const [targetBaseRows, donorMeta, rejectedTransfer] = yield* Effect.all(
    [
      dbRun('agents.sign_transfer.target_base', (client) =>
        client
          .select(gestureColumns)
          .from(text_gestures)
          .innerJoin(text_gesture_variants, variantOfGesture)
          .where(
            and(drawnInFont, eq(text_gestures.text, split.base), ne(text_gestures.id, target.id))
          )
          .limit(1)
      ),
      dbRun('agents.sign_transfer.donors_meta', (client) =>
        client
          .select(metaColumns)
          .from(text_gestures)
          .innerJoin(text_gesture_variants, variantOfGesture)
          .where(and(drawnInFont, ne(text_gestures.id, target.id)))
      ),
      dbRun('agents.sign_transfer.rejected_check', (client) =>
        client
          .select({ id: agent_batch_items.id })
          .from(agent_batch_items)
          .where(
            and(
              eq(agent_batch_items.text_gesture_id, target.id),
              eq(agent_batch_items.font_family, target.font_family),
              eq(agent_batch_items.status, 'rejected'),
              or(
                isNull(agent_batch_items.chat_id),
                like(agent_batch_items.tool_call_id, `${SIGN_TRANSFER_TOOL_CALL_PREFIX}%`)
              )
            )
          )
          .limit(1)
      )
    ],
    { concurrency: 3 }
  );

  if (rejectedTransfer.length > 0) {
    yield* Effect.annotateCurrentSpan('sign_transfer.outcome', 'skipped_prior_rejection');
    return null;
  }

  const baseRow = targetBaseRows[0];
  if (!baseRow) return null;

  // Keep saved gestures sharing the exact same trailing sign (NFC-normalized)
  const matchingDonors = donorMeta
    .map((row) => ({ row, parts: splitSignText(row.text) }))
    .filter(
      (
        entry
      ): entry is {
        row: (typeof donorMeta)[number];
        parts: NonNullable<ReturnType<typeof splitSignText>>;
      } =>
        entry.parts !== null && entry.parts.sign === split.sign && entry.parts.base !== split.base
    );
  if (matchingDonors.length === 0) return null;

  const donorBaseTexts = [...new Set(matchingDonors.map((d) => d.parts.base))];
  const donorBaseMeta = yield* dbRun('agents.sign_transfer.donor_bases_meta', (client) =>
    client
      .select(metaColumns)
      .from(text_gestures)
      .innerJoin(text_gesture_variants, variantOfGesture)
      .where(and(drawnInFont, inArray(text_gestures.text, donorBaseTexts)))
  );
  const donorBaseMetaByText = new Map(donorBaseMeta.map((row) => [row.text.normalize('NFC'), row]));

  const candidatePairs = matchingDonors.flatMap(({ row, parts }) => {
    const donorBase = donorBaseMetaByText.get(parts.base);
    return donorBase
      ? [
          {
            gesture_id: row.id,
            base: parts.base,
            font_size: row.font_size,
            donorTarget: row,
            donorBase
          }
        ]
      : [];
  });
  const ranked = rankSignDonors(candidatePairs, {
    scriptId: target.script_id,
    sign: split.sign,
    targetFontSize: target.font_size,
    config: reuseConfig
  });
  if (ranked.disabled) return null;
  const chosenMeta = ranked.ordered.slice(0, MAX_CANDIDATE_DONORS);

  if (chosenMeta.length === 0) return null;

  // Rasterize target + base once, then walk ranked donors in small chunks so unextractable
  // ligatures don't starve later valid donors while still capping full-stroke DB reads.
  const targetData = yield* Effect.tryPromise(async () => {
    const [targetMask, targetBaseMask] = await Promise.all([
      rasterizeGlyph(target, serverCanvasEnv),
      rasterizeGlyph(baseRow, serverCanvasEnv)
    ]);
    await yieldEventLoop();
    return { targetMask, targetBaseMask, targetGraph: buildSkeletonGraph(targetMask) };
  });

  const reasons: string[] = [];
  let extractableTried = 0;
  let matched: ServerTransferResult | null = null;

  for (
    let offset = 0;
    offset < chosenMeta.length && extractableTried < MAX_EXTRACTABLE_DONORS && !matched;
    offset += DONOR_FETCH_CHUNK
  ) {
    const chunk = chosenMeta.slice(offset, offset + DONOR_FETCH_CHUNK);
    // Snapshot cached templates locally so concurrent eviction cannot turn a cache hit into missing_row.
    const chunkTemplates = new Map<string, SignTemplate | null>();
    const uncachedIds = new Set<number>();
    for (const pair of chunk) {
      const key = templateKey(pair);
      const cached = getCachedTemplate(key);
      if (cached !== undefined) {
        chunkTemplates.set(key, cached);
      } else {
        uncachedIds.add(pair.donorTarget.variant_id);
        uncachedIds.add(pair.donorBase.variant_id);
      }
    }
    const fullByVariant = new Map<number, typeof baseRow>();
    if (uncachedIds.size > 0) {
      const fullRows = yield* dbRun('agents.sign_transfer.donors_full', (client) =>
        client
          .select(gestureColumns)
          .from(text_gestures)
          .innerJoin(text_gesture_variants, variantOfGesture)
          .where(inArray(text_gesture_variants.id, [...uncachedIds]))
      );
      for (const row of fullRows) fullByVariant.set(row.variant_id, row);
    }

    const chunkOutcome = yield* Effect.tryPromise(
      async (): Promise<{
        matched: ServerTransferResult | null;
        reasons: string[];
        extractableTried: number;
      }> => {
        const chunkReasons: string[] = [];
        let tried = 0;
        for (const pair of chunk) {
          if (extractableTried + tried >= MAX_EXTRACTABLE_DONORS) break;
          await yieldEventLoop();
          const { donorTarget: dtMeta, donorBase: dbMeta } = pair;
          const cacheKey = templateKey(pair);
          let template: SignTemplate | null | undefined = chunkTemplates.has(cacheKey)
            ? chunkTemplates.get(cacheKey)
            : getCachedTemplate(cacheKey);
          if (template === undefined) {
            const donorTarget = fullByVariant.get(dtMeta.variant_id);
            const donorBase = fullByVariant.get(dbMeta.variant_id);
            if (!donorTarget || !donorBase) {
              chunkReasons.push(`${dtMeta.id}:missing_row`);
              continue;
            }
            const [donorBaseMask, donorTargetMask] = await Promise.all([
              rasterizeGlyph(donorBase, serverCanvasEnv),
              rasterizeGlyph(donorTarget, serverCanvasEnv)
            ]);
            const donorTargetGraph = buildSkeletonGraph(donorTargetMask);
            template = extractSignTemplate({
              donorBase,
              donorBaseMask,
              donorTarget,
              donorTargetMask,
              donorTargetGraph
            });
            setCachedTemplate(cacheKey, template);
          }
          if (!template) {
            chunkReasons.push(`${dtMeta.id}:donor_not_extractable`);
            continue;
          }
          tried++;
          const result = applySignTemplate({
            template,
            targetBase: baseRow,
            targetBaseMask: targetData.targetBaseMask,
            target,
            targetMask: targetData.targetMask,
            targetGraph: targetData.targetGraph
          });
          if (result.ok) {
            return {
              matched: { ...result, donorId: dtMeta.id },
              reasons: chunkReasons,
              extractableTried: tried
            };
          }
          chunkReasons.push(`${dtMeta.id}:${result.reason}`);
        }
        return { matched: null, reasons: chunkReasons, extractableTried: tried };
      }
    );

    reasons.push(...chunkOutcome.reasons);
    extractableTried += chunkOutcome.extractableTried;
    matched = chunkOutcome.matched;
  }

  yield* Effect.annotateCurrentSpan(
    'sign_transfer.outcome',
    matched ? `transferred:${matched.donorId}` : 'fallback'
  );
  if (!matched && reasons.length > 0) {
    yield* Effect.logDebug('Sign transfer fell back to LLM', {
      gestureId: target.id,
      text: target.text,
      reasons
    });
  }
  return matched;
});
