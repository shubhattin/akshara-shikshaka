/**
 * Deterministic prompt & metadata builder for 1-step word illustrations.
 *
 * Locking the art-direction block verbatim prevents style drift across cards while letting
 * `gpt-image-2.5-sunburst` render directly without an intermediate LLM prompt-expansion hop.
 */

export const WORD_IMAGE_ART_DIRECTION =
  'Art style: Refined contemporary storybook and botanical illustration in crisp fine-liner dark ink outlines and rich, luminous watercolor washes with clean highlights (cerulean blue, fresh leaf green, bright saffron, crimson, indigo, warm ochre accents). Bright, clear natural daylight with strong, vibrant pigment saturation so the subject reads vividly on both light and dark UI surfaces — strictly NO muddy ochre wash, NO sepia or yellow filter, NO digital airbrushing, NO soft outer glow or faint fading halo around the edges. Single self-contained iconic subject (or neat crisp circular/organic vignette for landscapes and sky) filling 88–92% of the square frame edge-to-edge without clipping, cleanly cut out on a completely transparent background with crisp painted edges and zero rectangular border.' as const;

export type WordImagePromptInput = {
  readonly word: string;
  /** English meaning of the word (`text_lesson_words.text_en`): decides what the image depicts. */
  readonly textEn: string;
  readonly lang: string;
  readonly wordScript: string;
};

export function buildWordImagePrompt(input: WordImagePromptInput): string {
  const word = input.word.trim();
  const textEn = input.textEn.trim();
  return [
    `Create a clear, iconic square vocabulary flashcard illustration for the ${input.lang} word "${word}" (written in ${input.wordScript}), meaning "${textEn}".`,
    'Draw ONLY the exact sense given in the English meaning; if comma-separated, draw the first sense and use the others only to clarify it.',
    'Root the subject naturally in authentic Indian culture, nature, or everyday life only where relevant to the word; never add generic filler huts, distant temples, or cluttered landscapes.',
    'If showing a male person or deity (e.g. ईश्वरः, रामः, ऋषिः, सूर्यः), he must look clearly masculine in face, jaw, build, posture, and traditional male attire and ornaments. If female, clearly feminine.',
    'If showing a human body part (e.g. belly/stomach, thigh), show a natural, dignified everyday pose or gesture clearly highlighting that body part (never a pregnancy pose and never an anatomical cutaway or X-ray).',
    'If showing a number (e.g. one), depict that exact count using a single iconic subject (such as one raised index finger or one blooming lotus) with zero written digits.',
    'If the word is a letter or character name (e.g. ending in "-कारः" or meaning "the letter ..."), depict a traditional Indian gilded wooden palm-leaf plaque with small pink lotus blossoms at the four corners, displaying ONLY that single exact printed-style character in deep indigo ink right in the center — zero extra words, hyphens, or "-कारः" suffix. For every other word, include strictly NO text, letters, words, digits, signs, or inscriptions of any script anywhere in the image.',
    'If the meaning is abstract (e.g. truth, energy, this, alone), depict one concrete, timeless, unmistakable Indian visual scene or symbol (never modern clipart like solar panels or smiley-face suns).',
    WORD_IMAGE_ART_DIRECTION
  ].join('\n');
}

export function buildWordImageDescription(input: {
  readonly word: string;
  readonly textEn: string;
}): string {
  const trimmedWord = input.word.trim();
  const trimmedEn = input.textEn.trim();
  return trimmedEn && trimmedWord ? `${trimmedEn} (${trimmedWord})` : trimmedEn || trimmedWord;
}
