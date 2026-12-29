import { Effect } from 'effect';
import { and, eq, inArray, isNull, like, ne, or, sql } from 'drizzle-orm';
import { agent_batch_items, text_gesture_variants, text_gestures } from '~/db/schema';
import { dbRun } from '~/effect/database';
import {
  DEFAULT_BATCH_PROMPT,
  SIGN_TRANSFER_TOOL_CALL_PREFIX,
  type BatchReference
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

/** Try at most this many approved donors (e.g. narrow + wide) before falling back to the LLM. */
const MAX_DONORS = 3;

/**
 * Bounded in-memory template cache keyed by donor+base variant ids & revisions (warm across a
 * batch). Variants, not gestures: every font of a gesture counts its own revisions.
 */
const MAX_TEMPLATE_CACHE = 64;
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
 * Only attempt zero-LLM deterministic transfer when no custom instructions, critique reference,
 * per-gesture admin notes, or manual re-run are involved.
 */
export function canTrySignTransfer(input: {
  prompt: string;
  reference: BatchReference;
  agentNotes: string;
  attempts: number;
  chatId: string | null;
}): boolean {
  return (
    input.prompt.trim() === DEFAULT_BATCH_PROMPT.trim() &&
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
  target: TransferGestureInput & { agent_notes: string; font_family: FontFamily }
) {
  if (target.agent_notes.trim() !== '') return null;
  const split = splitSignText(target.text);
  if (!split) return null;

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

  const chosenMeta = matchingDonors
    .flatMap(({ row, parts }) => {
      const donorBase = donorBaseMetaByText.get(parts.base);
      return donorBase ? [{ donorTarget: row, donorBase }] : [];
    })
    .sort(
      (a, b) =>
        Math.abs(a.donorTarget.font_size - target.font_size) -
          Math.abs(b.donorTarget.font_size - target.font_size) ||
        a.donorTarget.id - b.donorTarget.id
    )
    .slice(0, MAX_DONORS);

  if (chosenMeta.length === 0) return null;

  // Fetch full stroke JSON only for the <= 3 chosen donor pairs (and skip pairs whose templates
  // are already cached, though we still need nothing more when cached!).
  const uncachedIds = new Set<number>();
  for (const pair of chosenMeta) {
    if (getCachedTemplate(templateKey(pair)) === undefined) {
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

  // Geometry & grading runs purely on the server canvas; log reasons & fall back cleanly on error.
  const outcome = yield* Effect.tryPromise(
    async (): Promise<{ matched: ServerTransferResult | null; reasons: string[] }> => {
      const [targetMask, targetBaseMask] = await Promise.all([
        rasterizeGlyph(target, serverCanvasEnv),
        rasterizeGlyph(baseRow, serverCanvasEnv)
      ]);
      await yieldEventLoop();
      const targetGraph = buildSkeletonGraph(targetMask);
      const reasons: string[] = [];

      for (const pair of chosenMeta) {
        await yieldEventLoop();
        const { donorTarget: dtMeta, donorBase: dbMeta } = pair;
        const cacheKey = templateKey(pair);
        let template = getCachedTemplate(cacheKey);
        if (template === undefined) {
          const donorTarget = fullByVariant.get(dtMeta.variant_id);
          const donorBase = fullByVariant.get(dbMeta.variant_id);
          if (!donorTarget || !donorBase) {
            reasons.push(`${dtMeta.id}:missing_row`);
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
          reasons.push(`${dtMeta.id}:donor_not_extractable`);
          continue;
        }
        const result = applySignTemplate({
          template,
          targetBase: baseRow,
          targetBaseMask,
          target,
          targetMask,
          targetGraph
        });
        if (result.ok) {
          return { matched: { ...result, donorId: dtMeta.id }, reasons };
        }
        reasons.push(`${dtMeta.id}:${result.reason}`);
      }
      return { matched: null, reasons };
    }
  );

  yield* Effect.annotateCurrentSpan(
    'sign_transfer.outcome',
    outcome.matched ? `transferred:${outcome.matched.donorId}` : 'fallback'
  );
  if (!outcome.matched && outcome.reasons.length > 0) {
    yield* Effect.logDebug('Sign transfer fell back to LLM', {
      gestureId: target.id,
      text: target.text,
      reasons: outcome.reasons
    });
  }
  return outcome.matched;
});
