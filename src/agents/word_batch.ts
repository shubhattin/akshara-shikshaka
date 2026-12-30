import { z } from 'zod';
import {
  BATCH_ITEM_STATUS_META,
  BATCH_PARALLELISM,
  batch_title_schema,
  type BatchItemStatus
} from '~/agents/batch';
import { IMAGE_TRANSPORTS } from '~/agents/image_batch';
import { LESSON_WORD_MEANING_MAX_LENGTH } from '~/util/lesson_word_limits';

/**
 * Word batches: one Word Creator run per lesson, each in its own focused chat, queued through
 * QStash like gesture batches (`~/agents/batch`). A run only proposes; its words wait on the batch
 * board until an admin accepts them, unless the batch accepts recommended words by itself.
 */

export const BATCH_KINDS = ['gesture', 'word', 'image'] as const;
export type BatchKind = (typeof BATCH_KINDS)[number];

/** When pictures are made for a batch's words. */
export const WORD_BATCH_IMAGE_MODES = ['none', 'on_proposal'] as const;
export type WordBatchImageMode = (typeof WORD_BATCH_IMAGE_MODES)[number];

export const WORD_BATCH_APPLY_MODES = ['append', 'replace'] as const;
export type WordBatchApplyMode = (typeof WORD_BATCH_APPLY_MODES)[number];

/**
 * How a batch saves its words:
 * - `apply_mode`: `append` keeps the lesson's words, `replace` makes the accepted ones its only ones
 * - `reuse_cross_lesson_media`: copy images and audios of the same words from other lessons
 * - `create_plaque_if_empty`: propose the letter's own name for an akṣara the dictionary has no word for
 * - `image_mode`: when pictures are made
 * - `image_transport`: how those pictures are made (batches from before it have none stored)
 */
export const word_batch_config_schema = z.object({
  apply_mode: z.enum(WORD_BATCH_APPLY_MODES).default('append'),
  reuse_cross_lesson_media: z.boolean().default(true),
  create_plaque_if_empty: z.boolean().default(true),
  image_mode: z.enum(WORD_BATCH_IMAGE_MODES).default('none'),
  image_transport: z.enum(IMAGE_TRANSPORTS).default('openai_batch')
});
export type WordBatchConfig = z.infer<typeof word_batch_config_schema>;

export const DEFAULT_WORD_BATCH_CONFIG: WordBatchConfig = word_batch_config_schema.parse({});

export const DEFAULT_WORD_BATCH_PROMPT =
  'Propose 8–12 common, learner-friendly Sanskrit words for this lesson with short English meanings, and mark the best 4–6 as recommended.';

export const MAX_WORD_BATCH_LESSONS = 500;

/** `word_batch_items.tool_call_id` of proposals made without an agent. */
export const PLAQUE_FALLBACK_TOOL_CALL_ID = 'plaque-fallback';
export const SANKHYA_SEED_TOOL_CALL_ID = 'sankhya-seed';

/** The proposal was made without an agent (no chat, no cost). */
export const isDeterministicWordToolCallId = (toolCallId: string | null | undefined): boolean =>
  toolCallId === PLAQUE_FALLBACK_TOOL_CALL_ID || toolCallId === SANKHYA_SEED_TOOL_CALL_ID;

/** `BATCH_ITEM_STATUS_META` as it reads for lessons. */
export const WORD_BATCH_ITEM_STATUS_META = {
  ...BATCH_ITEM_STATUS_META,
  no_proposal: { label: 'No proposal', hint: 'The agent finished without proposing words' },
  applied: { label: 'Applied', hint: 'The words were saved to the lesson' },
  superseded: {
    label: 'Superseded',
    hint: 'Not applied: the lesson’s words were saved from another proposal'
  }
} as const satisfies Record<BatchItemStatus, { label: string; hint: string }>;

export const create_word_batch_input_schema = z.object({
  lesson_ids: z.array(z.int().positive()).min(1).max(MAX_WORD_BATCH_LESSONS),
  model: z.string(),
  prompt: z.string().trim().min(1).max(2000),
  parallelism: z.int().min(BATCH_PARALLELISM.min).max(BATCH_PARALLELISM.max),
  title: batch_title_schema,
  /** No run starts once the batch has cost this much (USD) */
  budget_usd: z.number().positive().max(1000).nullish(),
  /** Save each run's recommended words to its lesson without a review */
  auto_accept: z.boolean().optional(),
  word_config: word_batch_config_schema.optional()
});
export type CreateWordBatchInput = z.infer<typeof create_word_batch_input_schema>;

/** A word the admin picked from a proposal (its meaning may be edited). */
export const word_batch_accept_word_schema = z.object({
  word: z.string().trim().min(1).max(100),
  text_en: z.string().trim().min(1).max(LESSON_WORD_MEANING_MAX_LENGTH),
  is_letter_plaque: z.boolean().optional(),
  /**
   * The picture made for the word (`coupled_images[].image_asset_id`): null for none, left out for
   * the one ready for it, if any
   */
  image_asset_id: z.int().positive().nullable().optional(),
  /** Give the word the picture still being made for it once that is done (default) */
  attach_pending_image: z.boolean().optional()
});
export type WordBatchAcceptWord = z.infer<typeof word_batch_accept_word_schema>;
