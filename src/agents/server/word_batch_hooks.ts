import { Effect } from 'effect';
import type { FocusLessonContext } from '~/agents/lesson_focus';
import {
  PLAQUE_FALLBACK_TOOL_CALL_ID,
  SANKHYA_SEED_TOOL_CALL_ID,
  type WordBatchConfig
} from '~/agents/word_batch';
import type { ProposeLessonWordsOutput } from '~/agents/word_creator/schemas';
import {
  buildPlaqueFallbackProposal,
  buildSankhyaProposal,
  plaqueAksharaFromWord
} from '~/agents/word_creator/sankhya_catalog';
import type { Database } from '~/effect/database';
import type { KnownError } from '~/effect/errors';
import type { ImageProcessor } from '~/effect/image';
import { createOrReuseLetterPlaqueAsset } from '~/effect/letter_plaque';
import { reportSwallowedEffect } from '~/effect/posthog_error';
import type { ObjectStorage } from '~/effect/storage';

/**
 * A proposal made without an agent, or null to run the agent. Asked before an item's first agent
 * run; a rejected promise runs the agent too.
 */
export type DeterministicWordProposal = (
  lesson: FocusLessonContext,
  wordConfig: WordBatchConfig
) => Promise<{ proposal: ProposeLessonWordsOutput; toolCallId: string } | null>;

/**
 * The picture (`image_assets.id`) of an accepted letter plaque word, or null to save the word
 * without one. Runs before the save's transaction, so drawing and uploading hold no lock.
 */
export type ResolvePlaqueAsset = (word: {
  word: string;
  text_en: string;
  /** The lesson's text */
  akshara: string;
}) => Effect.Effect<{ id: number } | null, KnownError, Database | ImageProcessor | ObjectStorage>;

export type WordBatchHooks = {
  deterministicProposal?: DeterministicWordProposal;
  resolvePlaqueAsset?: ResolvePlaqueAsset;
};

/** Zero-LLM fast-paths: curated Saṅkhyā digits (०–९) and deterministic plaques for 0-word rare akṣaras. */
export const defaultDeterministicWordProposal: DeterministicWordProposal = async (
  lesson,
  wordConfig
) => {
  const hasExisting = lesson.existing_words.length > 0;
  // Never run zero-LLM shortcuts in Replace mode on a populated lesson: those shortcuts don't know
  // which existing curated words to preserve, so let the agent review the lesson's existing words.
  if (hasExisting && wordConfig.apply_mode === 'replace') return null;

  const existingWords = lesson.existing_words.map((row) => row.word);
  const sankhya = buildSankhyaProposal(lesson, existingWords);
  if (sankhya) return { proposal: sankhya, toolCallId: SANKHYA_SEED_TOOL_CALL_ID };

  // Only propose a plaque when the lesson is empty AND dict explicitly answered with 0 words
  // (never when dict is down / prefetch_error, and never over existing curated words).
  if (
    !hasExisting &&
    wordConfig.create_plaque_if_empty &&
    lesson.prefetched_candidates !== undefined &&
    lesson.prefetched_candidates.words.length === 0
  ) {
    const proposal = await buildPlaqueFallbackProposal(lesson, { existingWords });
    return { proposal, toolCallId: PLAQUE_FALLBACK_TOOL_CALL_ID };
  }
  return null;
};

export const defaultResolvePlaqueAsset: ResolvePlaqueAsset = ({ word, text_en, akshara }) =>
  createOrReuseLetterPlaqueAsset({
    word,
    akshara: plaqueAksharaFromWord(word, akshara),
    textEn: text_en
  }).pipe(
    Effect.map(({ id }) => ({ id })),
    // A canvas/S3 failure must never block saving the accepted word itself.
    Effect.catch((error) =>
      reportSwallowedEffect(error, 'word_batch.plaque_asset', { word }).pipe(Effect.as(null))
    )
  );

/**
 * What word batches use when a caller passes no hooks of its own: every run (QStash or in-process),
 * auto-accept and the board's accepts read it from here.
 */
export const wordBatchHooks: WordBatchHooks = {
  deterministicProposal: defaultDeterministicWordProposal,
  resolvePlaqueAsset: defaultResolvePlaqueAsset
};
