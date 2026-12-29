import type { FontFamily } from '~/state/font_families';
import { commonFontsForScripts, fontAllowedForScript, fontLabel } from '~/state/font_scripts';

/**
 * A batch draws every gesture in one font, so the fonts to choose from are those all its scripts
 * can use. The admin's pick holds while it is one of them, else the first (a single script's
 * default) is used.
 */
export function batchFontChoice(scriptIds: readonly number[], picked: FontFamily | null) {
  const fonts = commonFontsForScripts(scriptIds);
  const font = picked && fonts.includes(picked) ? picked : (fonts[0] ?? null);
  return { fonts, font };
}

/** A line under the font choice, when the scripts narrow it or are about to. */
export function batchFontHint(input: {
  /** Scripts the fonts are chosen for (see `batchFontChoice`) */
  scriptIds: readonly number[];
  fonts: readonly FontFamily[];
  font: FontFamily | null;
  /** The script the picker is filtered to, whose gestures may be added next */
  browsing: number | 'all';
  scriptName: (id: number) => string;
}): string | null {
  const { scriptIds, fonts, font, browsing, scriptName } = input;
  if (scriptIds.length === 0) return null;
  if (!font) return 'These scripts share no font: batch them separately.';
  if (browsing !== 'all' && !fontAllowedForScript(font, browsing)) {
    const next = commonFontsForScripts([...scriptIds, browsing])[0];
    return next
      ? `Adding ${scriptName(browsing)} switches the batch to ${fontLabel(next)}.`
      : `${scriptName(browsing)} shares no font with this selection.`;
  }
  if (scriptIds.length === 1) return null;
  return fonts.length === 1
    ? `Mixed scripts: only ${fontLabel(font)} covers them all.`
    : `Mixed scripts: limited to the ${fonts.length} fonts they share.`;
}

/**
 * A gesture in the batch's font: its drawn strokes, and whether it has that font at all (if not,
 * accepting a proposal adds it).
 */
export function strokesInFont(
  gesture: { strokes_by_font: Partial<Record<FontFamily, number>> },
  font: FontFamily | null
) {
  const strokes = font ? gesture.strokes_by_font[font] : undefined;
  return { strokes: strokes ?? 0, exists: strokes !== undefined };
}
