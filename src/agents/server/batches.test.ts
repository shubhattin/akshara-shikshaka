import { Effect, Layer } from 'effect';
import { describe, expect, it } from 'vitest';
import { create_batch_input_schema, DEFAULT_BATCH_PROMPT } from '~/agents/batch';
import { BackgroundWork } from '~/effect/background';
import { QStashPublisher } from '~/effect/qstash';
import type { FontFamily } from '~/state/font_families';
import { script_list_obj } from '~/state/lang_list';
import { acceptConflict, createBatch } from './batches';
import { answeringDatabase } from './fake_database';

const { Devanagari, Telugu } = script_list_obj;

const input = {
  gesture_ids: [1, 2],
  font_family: 'Nirmala_UI' as const,
  model: 'gemini-4-helium',
  prompt: DEFAULT_BATCH_PROMPT,
  reference: 'none' as const,
  parallelism: 1,
  title: 'Test'
};

const qstash = Layer.succeed(QStashPublisher)({
  enabled: true,
  ready: Effect.void,
  publishBatchItems: ({ items }) => Effect.succeed(items.map((item) => `msg-${item.itemId}`)),
  cancelBatch: () => Effect.succeed(0),
  publishWordBatchItems: () => Effect.die('not a word batch'),
  cancelWordBatch: () => Effect.die('not a word batch'),
  publishImageJobs: () => Effect.die('not an image batch'),
  cancelImageBatch: () => Effect.die('not an image batch'),
  scheduleImageBatchPoll: () => Effect.die('not an image batch'),
  scheduleImageBatchFlush: () => Effect.die('not an image batch')
});

/** Create a batch of two gestures of these scripts, against a database that accepts it. */
const create = (font_family: FontFamily, scripts: readonly [number, number]) =>
  Effect.runPromise(
    createBatch({ ...input, font_family }, 'admin').pipe(
      Effect.provide(Layer.merge(qstash, BackgroundWork.Test)),
      Effect.provide(
        answeringDatabase({
          'batches.create_gestures': scripts.map((script_id, i) => ({ id: i + 1, script_id })),
          'batches.insert': [{ id: 9, parallelism: 1 }],
          'batches.insert_items': [{ id: 21 }, { id: 22 }],
          'batches.update_item': []
        })
      )
    )
  );

describe('the font of a batch', () => {
  it('is required', () => {
    expect(create_batch_input_schema.safeParse(input).success).toBe(true);
    const { font_family: _font, ...without } = input;
    expect(create_batch_input_schema.safeParse(without).success).toBe(false);
    expect(create_batch_input_schema.safeParse({ ...input, font_family: 'Arial' }).success).toBe(
      false
    );
  });

  it('must be allowed for every selected gesture’s script', async () => {
    const refused = /not allowed for all selected gestures' scripts/;
    await expect(create('Noto_Sans_Devanagari', [Devanagari, Telugu])).rejects.toThrow(refused);
    await expect(create('Noto_Sans_Telugu', [Devanagari, Devanagari])).rejects.toThrow(refused);
    await expect(create('Nirmala_UI', [Devanagari, script_list_obj.Sinhala])).rejects.toThrow(
      refused
    );
  });

  it('may be any font of a single script, or one the scripts share', async () => {
    const created = { batch_id: 9, items: 2 };
    expect(await create('Adobe_Devanagari', [Devanagari, Devanagari])).toEqual(created);
    expect(await create('Nirmala_UI', [Devanagari, Telugu])).toEqual(created);
  });
});

describe('acceptConflict', () => {
  const at = (revision: number | null) => ({
    text: 'क',
    variant_exists: revision !== null,
    revision: revision ?? 0
  });
  const item = (based_on_revision: number | null, chat_id: string | null = null) => ({
    based_on_revision,
    chat_id
  });

  it('accepts a proposal for the version saved now, or for a font not added yet', () => {
    expect(acceptConflict(item(3), at(3))).toBeNull();
    expect(acceptConflict(item(null), at(null))).toBeNull();
  });

  it('refuses when the variant was saved, added or deleted since the run', () => {
    expect(acceptConflict(item(3), at(4))).toMatch(/saved again since this run \(now v4\)/);
    expect(acceptConflict(item(3, 'chat'), at(4))).toMatch(/in the chat/);
    expect(acceptConflict(item(null), at(1))).toMatch(/created since this run/);
    expect(acceptConflict(item(3), at(null))).toMatch(/no longer has a variant/);
  });
});
