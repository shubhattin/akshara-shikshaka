import { z } from 'zod';
import { batch_title_schema } from '~/agents/batch';

/**
 * Image batches: one picture per lesson word, made without a chat. They go through OpenAI's Batch
 * API (half the price, asynchronous) or are generated at once, one QStash message per word.
 * Client-safe: the server side is in `~/effect/openai_batch` and `~/agents/server`.
 */

export const IMAGE_TRANSPORTS = ['openai_batch', 'instant'] as const;
export type ImageTransport = (typeof IMAGE_TRANSPORTS)[number];

export const DEFAULT_IMAGE_TRANSPORT: ImageTransport = 'openai_batch';

export const IMAGE_BATCH_POLL_NOTICE =
  'The OpenAI Batch API is 50% cheaper (~$0.008 per image) but runs in the background: usually 10–60 minutes, up to 24 hours. Results are checked automatically, every 3, then 10, then 30 minutes, until the batch is complete.';

export const IMAGE_INSTANT_COST_WARNING =
  'Instant mode costs about 2× the OpenAI Batch API (~$0.016 instead of ~$0.008 per image).';

/** What one 1024×1024 medium-quality picture costs, roughly (USD). */
export const IMAGE_ESTIMATED_COST_USD = {
  openai_batch: 0.0082,
  instant: 0.0164
} as const satisfies Record<ImageTransport, number>;

export const estimateImageBatchCostUsd = (count: number, transport: ImageTransport): number =>
  count * IMAGE_ESTIMATED_COST_USD[transport];

/** Instant pictures generated at once. */
export const IMAGE_BATCH_INSTANT_PARALLELISM = 4;

/** Staged jobs too few to fill an OpenAI batch are sent anyway once none was added for this long. */
export const IMAGE_BATCH_QUIET_FLUSH_SECONDS = 300;

export const MAX_IMAGE_BATCH_WORDS = 500;

export const WORD_IMAGE_JOB_STATUSES = [
  'staged',
  'queued',
  'submitted',
  'processing',
  'ready_for_review',
  'applied',
  'rejected',
  'failed',
  'cancelled'
] as const;
export type WordImageJobStatus = (typeof WORD_IMAGE_JOB_STATUSES)[number];

/** The picture is still to come. */
export const ACTIVE_IMAGE_JOB_STATUSES = [
  'staged',
  'queued',
  'submitted',
  'processing'
] as const satisfies WordImageJobStatus[];

export const WORD_IMAGE_JOB_STATUS_META = {
  staged: { label: 'Staged', hint: 'Waiting to be sent with the next OpenAI batch' },
  queued: { label: 'Queued', hint: 'Waiting for a free slot' },
  submitted: { label: 'Submitted', hint: 'Sent to OpenAI, waiting for the batch to finish' },
  processing: { label: 'Processing', hint: 'The image is being generated or saved' },
  ready_for_review: { label: 'To review', hint: 'An image waits for review' },
  applied: { label: 'Applied', hint: 'The image was saved to the word' },
  rejected: { label: 'Rejected', hint: 'Reviewed and not applied' },
  failed: { label: 'Failed', hint: 'The image could not be generated' },
  cancelled: { label: 'Cancelled', hint: 'The batch was cancelled first' }
} as const satisfies Record<WordImageJobStatus, { label: string; hint: string }>;

/**
 * `error_code`s of jobs whose OpenAI batch may exist, and be paid for, although sending it failed:
 * they are only sent again when an admin says so.
 */
export const UNCERTAIN_SUBMISSION_CODES = ['submission_failed', 'submission_lost'] as const;

/** `error_code` of a job that was past stopping when its image batch was cancelled. */
export const BATCH_CANCELLED_CODE = 'batch_cancelled';

/** OpenAI's own batch statuses, after `submitting`: ours, until OpenAI has accepted the batch. */
export const OPENAI_BATCH_STATUSES = [
  'submitting',
  'validating',
  'in_progress',
  'finalizing',
  'completed',
  'failed',
  'expired',
  'cancelling',
  'cancelled'
] as const;
export type OpenAiBatchStatus = (typeof OPENAI_BATCH_STATUSES)[number];

export const OPENAI_BATCH_STATUS_META = {
  submitting: { label: 'Submitting', hint: 'The requests are being uploaded to OpenAI' },
  validating: { label: 'Validating', hint: 'OpenAI is checking the requests' },
  in_progress: { label: 'In progress', hint: 'OpenAI is generating the images' },
  finalizing: { label: 'Finalizing', hint: 'The images are done, OpenAI is preparing the results' },
  completed: { label: 'Completed', hint: 'The results are ready' },
  failed: { label: 'Failed', hint: 'OpenAI refused the batch' },
  expired: {
    label: 'Expired',
    hint: 'Not finished within 24 hours; the images made in time are kept'
  },
  cancelling: { label: 'Cancelling', hint: 'OpenAI is stopping the batch' },
  cancelled: { label: 'Cancelled', hint: 'Stopped; the images made before that are kept' }
} as const satisfies Record<OpenAiBatchStatus, { label: string; hint: string }>;

/**
 * How an image batch makes its pictures:
 * - `transport`: OpenAI's Batch API, or at once for twice the price
 * - `reuse_cross_lesson_images`: copy the picture of the same word from another lesson
 * - `skip_plaques`: leave out letter plaques (drawn, not generated)
 * - `lang_id`: the language the words are in
 */
export const image_batch_config_schema = z.object({
  transport: z.enum(IMAGE_TRANSPORTS).default('openai_batch'),
  reuse_cross_lesson_images: z.boolean().default(true),
  skip_plaques: z.boolean().default(true),
  lang_id: z.int().positive().nullable().optional()
});
export type ImageBatchConfig = z.infer<typeof image_batch_config_schema>;

export const DEFAULT_IMAGE_BATCH_CONFIG: ImageBatchConfig = image_batch_config_schema.parse({});

export const create_image_batch_input_schema = z.object({
  /** `text_lesson_words.id` */
  word_ids: z.array(z.int().positive()).min(1).max(MAX_IMAGE_BATCH_WORDS),
  title: batch_title_schema,
  /** Save each picture to its word without a review */
  auto_apply: z.boolean().default(true),
  image_config: image_batch_config_schema.optional(),
  /** Send the staged jobs to OpenAI now, instead of waiting for a full chunk or a quiet window */
  flush_immediately: z.boolean().optional()
});
export type CreateImageBatchInput = z.infer<typeof create_image_batch_input_schema>;
