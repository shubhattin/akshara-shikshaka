import { describe, expect, it } from 'vitest';
import {
  ACTIVE_IMAGE_JOB_STATUSES,
  create_image_batch_input_schema,
  DEFAULT_IMAGE_BATCH_CONFIG,
  DEFAULT_IMAGE_TRANSPORT,
  estimateImageBatchCostUsd,
  image_batch_config_schema,
  MAX_IMAGE_BATCH_WORDS,
  OPENAI_BATCH_STATUS_META,
  OPENAI_BATCH_STATUSES,
  WORD_IMAGE_JOB_STATUS_META,
  WORD_IMAGE_JOB_STATUSES
} from './image_batch';
import { BATCH_KINDS, DEFAULT_WORD_BATCH_CONFIG, word_batch_config_schema } from './word_batch';

describe('image batch config', () => {
  it('defaults to the cheaper transport, reusing images and skipping plaques', () => {
    expect(DEFAULT_IMAGE_BATCH_CONFIG).toEqual({
      transport: DEFAULT_IMAGE_TRANSPORT,
      reuse_cross_lesson_images: true,
      skip_plaques: true
    });
    expect(DEFAULT_IMAGE_TRANSPORT).toBe('openai_batch');
  });

  it('takes a language, none, or null', () => {
    expect(image_batch_config_schema.parse({ lang_id: 1 }).lang_id).toBe(1);
    expect(image_batch_config_schema.parse({ lang_id: null }).lang_id).toBeNull();
    expect(image_batch_config_schema.safeParse({ lang_id: 0 }).success).toBe(false);
    expect(image_batch_config_schema.safeParse({ transport: 'krida' }).success).toBe(false);
  });
});

describe('create_image_batch_input_schema', () => {
  const input = { word_ids: [1, 2], title: ' Animals ' };

  it('applies images by itself unless told not to', () => {
    expect(create_image_batch_input_schema.parse(input)).toEqual({
      word_ids: [1, 2],
      title: 'Animals',
      auto_apply: true
    });
    expect(create_image_batch_input_schema.parse({ ...input, auto_apply: false }).auto_apply).toBe(
      false
    );
  });

  it('fills in a partial image config', () => {
    const parsed = create_image_batch_input_schema.parse({
      ...input,
      image_config: { transport: 'instant' }
    });
    expect(parsed.image_config).toEqual({ ...DEFAULT_IMAGE_BATCH_CONFIG, transport: 'instant' });
  });

  it('needs a title and between 1 and the most words allowed', () => {
    const accepts = (patch: Partial<typeof input>) =>
      create_image_batch_input_schema.safeParse({ ...input, ...patch }).success;
    const ids = (count: number) => Array.from({ length: count }, (_, i) => i + 1);
    expect(accepts({ word_ids: ids(MAX_IMAGE_BATCH_WORDS) })).toBe(true);
    expect(accepts({ word_ids: ids(MAX_IMAGE_BATCH_WORDS + 1) })).toBe(false);
    expect(accepts({ word_ids: [] })).toBe(false);
    expect(accepts({ word_ids: [0] })).toBe(false);
    expect(accepts({ title: ' ' })).toBe(false);
  });
});

describe('image batch metadata', () => {
  it('names every status', () => {
    expect(Object.keys(WORD_IMAGE_JOB_STATUS_META)).toEqual([...WORD_IMAGE_JOB_STATUSES]);
    expect(Object.keys(OPENAI_BATCH_STATUS_META)).toEqual([...OPENAI_BATCH_STATUSES]);
    expect(WORD_IMAGE_JOB_STATUSES).toEqual(expect.arrayContaining([...ACTIVE_IMAGE_JOB_STATUSES]));
  });

  it('estimates instant images at twice the batch price', () => {
    expect(estimateImageBatchCostUsd(0, 'instant')).toBe(0);
    expect(estimateImageBatchCostUsd(100, 'openai_batch')).toBeCloseTo(0.82);
    expect(estimateImageBatchCostUsd(100, 'instant')).toBeCloseTo(1.64);
  });
});

describe('word batches', () => {
  it('share their kinds with image batches, and default to the batch transport', () => {
    expect(BATCH_KINDS).toEqual(['gesture', 'word', 'image']);
    expect(DEFAULT_WORD_BATCH_CONFIG).toMatchObject({
      image_mode: 'none',
      image_transport: 'openai_batch'
    });
    expect(word_batch_config_schema.parse({ image_transport: 'instant' }).image_transport).toBe(
      'instant'
    );
  });
});
