import { Effect, Layer } from 'effect';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import * as schema from '~/db/schema';
import type { FocusLessonContext } from '~/agents/lesson_focus';
import {
  DEFAULT_WORD_BATCH_CONFIG,
  PLAQUE_FALLBACK_TOOL_CALL_ID,
  SANKHYA_SEED_TOOL_CALL_ID
} from '~/agents/word_batch';
import { Database } from '~/effect/database';
import { ImageProcessor } from '~/effect/image';
import { ObjectStorage } from '~/effect/storage';
import { defaultDeterministicWordProposal, defaultResolvePlaqueAsset } from './word_batch_hooks';

const baseLesson = (overrides: Partial<FocusLessonContext>): FocusLessonContext => ({
  id: 100,
  text: 'कॣ',
  lang_id: 2,
  base_word_script_id: 1,
  category_name: 'Guṇitākṣara',
  revision: 1,
  existing_words: [],
  ...overrides
});

const emptyDict = {
  query: 'कॣ',
  slp1: 'kX',
  effective_mode: 'prefix+contains',
  tier_used: 'tier1+tier2',
  total_candidates: 0,
  words: []
};

describe('defaultDeterministicWordProposal', () => {
  it('seeds Saṅkhyā digits with zero LLM calls', async () => {
    const result = await defaultDeterministicWordProposal(
      baseLesson({ id: 272, text: '१', category_name: 'Saṅkhyā' }),
      DEFAULT_WORD_BATCH_CONFIG
    );
    expect(result?.toolCallId).toBe(SANKHYA_SEED_TOOL_CALL_ID);
    expect(result?.proposal.ok).toBe(true);
    expect(result?.proposal.words[0]?.word).toBe('एकम्');
  });

  it('skips zero-LLM Saṅkhyā and plaque shortcuts in Replace mode on populated lessons', async () => {
    const replaceConfig = { ...DEFAULT_WORD_BATCH_CONFIG, apply_mode: 'replace' as const };
    const existing = [
      { id: 1, word: 'अश्वः', text_en: 'horse', has_image: false, has_audio: false }
    ];
    const sankhya = await defaultDeterministicWordProposal(
      baseLesson({ id: 272, text: '१', category_name: 'Saṅkhyā', existing_words: existing }),
      replaceConfig
    );
    expect(sankhya).toBeNull();

    const plaque = await defaultDeterministicWordProposal(
      baseLesson({ prefetched_candidates: emptyDict, existing_words: existing }),
      replaceConfig
    );
    expect(plaque).toBeNull();
  });

  it('proposes a deterministic letter plaque only when empty and dict explicitly returned 0 words', async () => {
    const result = await defaultDeterministicWordProposal(
      baseLesson({ prefetched_candidates: emptyDict }),
      DEFAULT_WORD_BATCH_CONFIG
    );
    expect(result?.toolCallId).toBe(PLAQUE_FALLBACK_TOOL_CALL_ID);
    expect(result?.proposal.words).toHaveLength(1);
    expect(result?.proposal.words[0]).toMatchObject({
      word: 'कॣ-कारः',
      is_letter_plaque: true,
      recommended: true
    });

    // Existing words in Append mode never get a plaque fallback either
    const populated = await defaultDeterministicWordProposal(
      baseLesson({
        prefetched_candidates: emptyDict,
        existing_words: [
          { id: 2, word: 'कॢप्तः', text_en: 'arranged', has_image: false, has_audio: false }
        ]
      }),
      DEFAULT_WORD_BATCH_CONFIG
    );
    expect(populated).toBeNull();

    // Disabled config returns null (falls back to agent)
    const disabled = await defaultDeterministicWordProposal(
      baseLesson({ prefetched_candidates: emptyDict }),
      { ...DEFAULT_WORD_BATCH_CONFIG, create_plaque_if_empty: false }
    );
    expect(disabled).toBeNull();
  });

  it('does NOT trigger a plaque when dict failed to answer (prefetch_error)', async () => {
    const result = await defaultDeterministicWordProposal(
      baseLesson({ prefetch_error: 'Dictionary unavailable' }),
      DEFAULT_WORD_BATCH_CONFIG
    );
    expect(result).toBeNull();
  });
});

describe('defaultResolvePlaqueAsset', () => {
  it('swallows render errors and returns null so the word still saves', async () => {
    const emptyDb = drizzle(async () => ({ rows: [] }), { schema });
    const services = Layer.mergeAll(
      Layer.mock(Database)({
        // SAFETY: pg-proxy exposes the same Drizzle query builder interface as the real client.
        run: (_op, body) => Effect.promise(async () => await body(emptyDb as never))
      }),
      Layer.mock(ImageProcessor)({}),
      Layer.mock(ObjectStorage)({})
    );
    const asset = await Effect.runPromise(
      defaultResolvePlaqueAsset({
        word: ' -कारः',
        text_en: 'the letter blank',
        akshara: '   '
      }).pipe(Effect.provide(services))
    );
    expect(asset).toBeNull();
  });
});
