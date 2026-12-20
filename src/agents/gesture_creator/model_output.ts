import type { HarnessImages, InspectGlyphOutput } from './schemas';

/**
 * How the harness outputs read for the model: a JSON summary, then each image after its caption.
 * Pure (no server imports), shared by the tools' `toModelOutput` and the server's pre-run
 * inspection of a focused chat's glyph.
 */

export type HarnessContentPart =
  | { type: 'text'; text: string }
  | { type: 'image-data'; data: string; mediaType: string };

const IMAGE_CAPTIONS = {
  glyph: 'The glyph on a grid in canvas coordinates (400×400 canvas, labels every 50).',
  skeleton:
    'Skeleton graph over the faint glyph: coloured, labelled edges (E…), black nodes (N…), dots ringed (D…).',
  strokes:
    'Your draft over the faint glyph: numbered at each start dot, arrows show direction; red dashes = glyph parts no stroke covers.',
  order: 'Writing order: one panel per stroke, earlier strokes grey, the current one coloured.',
  base: "The base akṣara's strokes that fit, moved onto this glyph (numbered as in `base.strokes`); red dashes = the ink they leave uncovered.",
  closeups:
    'Close-ups of the knots (K…) and crossings (N…–N…) with your strokes: check each loop is closed, turns the right way and crosses straight through.'
} as const satisfies Record<string, string>;

type HarnessImageCaptionName = keyof typeof IMAGE_CAPTIONS;

function isCaptionName(name: string): name is HarnessImageCaptionName {
  return name in IMAGE_CAPTIONS;
}

/** Human label for a harness image, falling back to the raw name. */
function captionForImage(name: string): string {
  return isCaptionName(name) ? IMAGE_CAPTIONS[name] : name;
}

/**
 * What older stored outputs carried about the strokes saved for the gesture (an image, a count,
 * scores against them). The agent works from the glyph alone, so it never sees them.
 */
const SAVED_IMAGE = 'saved';
export const isSavedNote = (issue: string) => issue.startsWith('Note: ') && issue.includes('saved');

export const IMAGES_OMITTED_TEXT = '(Images of this older call are omitted to save context.)';

export function imageParts(
  images: HarnessImages | undefined,
  omitted: boolean | undefined
): HarnessContentPart[] {
  if (omitted || !images) return [{ type: 'text', text: IMAGES_OMITTED_TEXT }];
  return Object.entries(images).flatMap(([name, url]): HarnessContentPart[] => {
    if (name === SAVED_IMAGE) return [];
    const match = /^data:(image\/[a-z]+);base64,(.+)$/.exec(url);
    if (!match) return [];
    return [
      { type: 'text', text: captionForImage(name) },
      { type: 'image-data', mediaType: match[1]!, data: match[2]! }
    ];
  });
}

/** inspect_glyph's output as the model reads it: the JSON (no images), then the images. */
export function inspectGlyphContent(output: InspectGlyphOutput): HarnessContentPart[] {
  // SAFETY: older stored outputs may still carry `existing_strokes`; it is dropped unseen.
  const {
    images,
    images_omitted,
    existing_strokes: _saved,
    ...data
  } = output as InspectGlyphOutput & {
    existing_strokes?: number;
  };
  return [{ type: 'text', text: JSON.stringify(data) }, ...imageParts(images, images_omitted)];
}
