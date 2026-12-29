import { z } from 'zod';
import { FONT_FAMILIES } from '~/state/font_families';

/**
 * Agent batches: one Gesture Creator run per gesture, each in its own focused chat, queued
 * through QStash. A run only drafts: its proposal waits on the batch board until an admin
 * accepts it (saved immediately as trusted strokes) or rejects it.
 */

export const BATCH_ITEM_STATUSES = [
  'queued',
  'running',
  'proposed',
  'no_proposal',
  'failed',
  'applied',
  'rejected',
  'superseded',
  'cancelled'
] as const;
export type BatchItemStatus = (typeof BATCH_ITEM_STATUSES)[number];

export const BATCH_ITEM_STATUS_META = {
  queued: { label: 'Queued', hint: 'Waiting for a free slot' },
  running: { label: 'Running', hint: 'The agent is working on it' },
  proposed: { label: 'To review', hint: 'A proposal waits for review' },
  no_proposal: { label: 'No proposal', hint: 'The agent finished without proposing strokes' },
  failed: { label: 'Failed', hint: 'The run failed after its retries' },
  applied: { label: 'Applied', hint: 'The proposal was saved to the gesture' },
  rejected: { label: 'Rejected', hint: 'Reviewed and not applied (kept in the chat)' },
  superseded: {
    label: 'Superseded',
    hint: 'Not applied: the gesture was saved another way (kept in the chat)'
  },
  cancelled: { label: 'Cancelled', hint: 'The batch was cancelled first' }
} as const satisfies Record<BatchItemStatus, { label: string; hint: string }>;

/** Still waiting for, or inside, a run. */
export const ACTIVE_ITEM_STATUSES = ['queued', 'running'] as const satisfies BatchItemStatus[];

/** What the agent is shown besides the glyph. */
export const BATCH_REFERENCES = ['none', 'saved'] as const;
export type BatchReference = (typeof BATCH_REFERENCES)[number];
export const batch_reference_schema = z.enum(BATCH_REFERENCES);

export const BATCH_REFERENCE_META = {
  none: { label: 'Glyph only', hint: 'The agent traces from the glyph alone' },
  saved: {
    label: 'Current strokes',
    hint: 'Shows the saved strokes to critique (gestures without strokes get the glyph only)'
  }
} as const satisfies Record<BatchReference, { label: string; hint: string }>;

/**
 * Agents running at once per batch. Each run is one long AI Gateway tool loop plus canvas
 * tracing on the server; 4 keeps a few hundred gestures to a couple of hours without
 * provider rate limits or Fluid instances crowding up. QStash's free plan caps parallelism at 10
 * (shared with krida), so 8 is the most we allow.
 */
export const BATCH_PARALLELISM = { default: 4, min: 1, max: 8 } as const;

export const MAX_BATCH_GESTURES = 500;

/** QStash redeliveries after a failed run (each also counts as a message). */
export const BATCH_RETRIES = 2;

/** Function `maxDuration` for `/api/agents/**` (vite.config.ts) — and QStash's HTTP timeout. */
export const AGENT_FUNCTION_MAX_SECONDS = 800;

/**
 * A run older than this is dead (its function was killed at its max duration); it may be
 * claimed again. Also when a chat's `streaming` flag counts as left over.
 */
export const STALE_RUN_MS = (AGENT_FUNCTION_MAX_SECONDS + 60) * 1000;

export const DEFAULT_BATCH_PROMPT =
  'Trace this gesture from its glyph and propose the strokes in the standard writing order. Follow the notes kept for it.';

/** Prefix stored in `agent_batch_items.tool_call_id` for zero-LLM deterministic sign transfers. */
export const SIGN_TRANSFER_TOOL_CALL_PREFIX = 'sign-transfer:';

export const signTransferToolCallId = (donorId: number) =>
  `${SIGN_TRANSFER_TOOL_CALL_PREFIX}${donorId}`;

export const isSignTransferToolCallId = (toolCallId: string | null | undefined): boolean =>
  toolCallId != null && toolCallId.startsWith(SIGN_TRANSFER_TOOL_CALL_PREFIX);

export const batch_title_schema = z.string().trim().min(1, 'Title is required').max(120);

/** Stable map key for per-sign donor overrides in `BatchReuseConfig.sign_donors`. */
export const signDonorKey = (scriptId: number, sign: string) =>
  `${scriptId}:${sign.normalize('NFC')}`;

const SCRIPT_KEY_RE = /^\d{1,4}$/;
const SIGN_DONOR_KEY_RE = /^\d{1,4}:[^\0]{1,16}$/;
const NO_NUL_RE = /^[^\0]+$/;

/**
 * How a batch reuses saved same-font strokes:
 * - `reuse_base`: offer the base akṣara's strokes to the LLM Gesture Creator (का on क)
 * - `sign_transfer`: try zero-LLM deterministic sign transfer before calling the LLM
 * - `preferred_donor_bases`: per-script preferred donor base (keyed by String(script_id)), tried first
 * - `sign_donors`: per `(script_id, sign)` explicit donor gesture id (tried first, with fallback)
 *   or `null` to skip transfer for that sign
 */
export const batch_reuse_config_schema = z.object({
  reuse_base: z.boolean().default(true),
  sign_transfer: z.boolean().default(true),
  preferred_donor_bases: z
    .record(
      z.string().regex(SCRIPT_KEY_RE, 'Invalid script key'),
      z.string().trim().min(1).max(16).regex(NO_NUL_RE, 'Invalid base text')
    )
    .refine((record) => Object.keys(record).length <= 16, 'Too many preferred donor bases')
    .optional(),
  sign_donors: z
    .record(
      z.string().regex(SIGN_DONOR_KEY_RE, 'Invalid sign donor key'),
      z.int().positive().nullable()
    )
    .refine((record) => Object.keys(record).length <= 128, 'Too many sign donor overrides')
    .optional()
});
export type BatchReuseConfig = z.infer<typeof batch_reuse_config_schema>;

export const DEFAULT_BATCH_REUSE_CONFIG: BatchReuseConfig = {
  reuse_base: true,
  sign_transfer: true
};

/** Fill in defaults for legacy batches (null config) or partial configs. */
export function normalizeBatchReuseConfig(
  config: BatchReuseConfig | null | undefined
): BatchReuseConfig {
  if (!config) return DEFAULT_BATCH_REUSE_CONFIG;
  const out: BatchReuseConfig = {
    reuse_base: config.reuse_base ?? true,
    sign_transfer: config.sign_transfer ?? true
  };
  if (config.preferred_donor_bases && Object.keys(config.preferred_donor_bases).length > 0) {
    out.preferred_donor_bases = config.preferred_donor_bases;
  }
  if (config.sign_donors && Object.keys(config.sign_donors).length > 0) {
    out.sign_donors = config.sign_donors;
  }
  return out;
}

export type RankedSignDonors<T> = {
  disabled: boolean;
  ordered: T[];
};

/**
 * Rank available same-font sign donors according to explicit per-sign override, preferred donor
 * base for the script, closest font size, and lowest gesture id. Shared between the New Batch
 * preview (using the sign's median target size) and runtime sign transfer (using each target's
 * own size).
 */
export function rankSignDonors<T extends { gesture_id: number; base: string; font_size: number }>(
  donors: readonly T[],
  options: {
    scriptId: number;
    sign: string;
    targetFontSize?: number | null;
    config?: BatchReuseConfig | null;
  }
): RankedSignDonors<T> {
  const key = signDonorKey(options.scriptId, options.sign);
  const override = options.config?.sign_donors?.[key];
  if (override === null) return { disabled: true, ordered: [] };

  const preferredBase =
    options.config?.preferred_donor_bases?.[String(options.scriptId)]?.normalize('NFC');
  const tier = (donor: T) => {
    if (override !== undefined && donor.gesture_id === override) return 0;
    if (preferredBase !== undefined && donor.base.normalize('NFC') === preferredBase) return 1;
    return 2;
  };
  const targetSize = options.targetFontSize ?? null;
  const ordered = [...donors].sort(
    (a, b) =>
      tier(a) - tier(b) ||
      (targetSize !== null
        ? Math.abs(a.font_size - targetSize) - Math.abs(b.font_size - targetSize)
        : 0) ||
      a.gesture_id - b.gesture_id
  );
  return { disabled: false, ordered };
}

export const create_batch_input_schema = z.object({
  gesture_ids: z.array(z.int().positive()).min(1).max(MAX_BATCH_GESTURES),
  /** The one font every run draws; each selected gesture's script must allow it. */
  font_family: z.enum(FONT_FAMILIES),
  model: z.string(),
  prompt: z.string().trim().min(1).max(2000),
  reference: batch_reference_schema,
  parallelism: z.int().min(BATCH_PARALLELISM.min).max(BATCH_PARALLELISM.max),
  title: batch_title_schema,
  reuse_config: batch_reuse_config_schema.optional()
});
