import {
  DEFAULT_FONT_SIZE,
  DISPLAYED_SCRIPTS,
  FONT_FAMILIES,
  SCRIPT_FONT_FAMILIES,
  SCRIPT_FONT_LISTS,
  SCRIPT_FONT_SIZES,
  type FontFamily
} from './font_families';
import { get_script_from_id, script_list_obj } from './lang_list';

/** Ids of `DISPLAYED_SCRIPTS`, the scripts shown to learners. */
export const DISPLAYED_SCRIPT_IDS: readonly number[] = DISPLAYED_SCRIPTS.map(
  (script) => script_list_obj[script]
);

/** Is the script shown to learners? Admins see every script. */
export const isScriptDisplayed = (scriptId: number, user?: { role?: string | null } | null) =>
  user?.role === 'admin' || DISPLAYED_SCRIPT_IDS.includes(scriptId);

/** The default gesture font of a script, or null for a script without one (e.g. Sinhala). */
export function fontForScript(scriptId: number): FontFamily | null {
  const script: string = get_script_from_id(scriptId);
  const entry = Object.entries(SCRIPT_FONT_FAMILIES).find(([name]) => name === script);
  return entry ? entry[1] : null;
}

/** The fonts a gesture of this script can use, its default first (none for a script without). */
export function fontsForScript(scriptId: number): readonly FontFamily[] {
  const script: string = get_script_from_id(scriptId);
  return Object.entries(SCRIPT_FONT_LISTS).find(([name]) => name === script)?.[1] ?? [];
}

/** Glyph settings a new gesture of this script starts with, or null for a script without a font. */
export function newGlyphForScript(scriptId: number) {
  const script: string = get_script_from_id(scriptId);
  const font_family = fontForScript(scriptId);
  if (!font_family) return null;
  const size = Object.entries(SCRIPT_FONT_SIZES).find(([name]) => name === script)?.[1];
  return { font_family, font_size: size ?? DEFAULT_FONT_SIZE };
}

/** Is this one of the script's gesture fonts? */
export const fontAllowedForScript = (font: string, scriptId: number) =>
  fontsForScript(scriptId).some((family) => family === font);

/**
 * The fonts every one of these scripts can use, in the first script's order (its default first);
 * none when no script is given.
 */
export function commonFontsForScripts(scriptIds: readonly number[]): readonly FontFamily[] {
  const [first, ...others] = new Set(scriptIds);
  if (first === undefined) return [];
  return fontsForScript(first).filter((font) =>
    others.every((scriptId) => fontAllowedForScript(font, scriptId))
  );
}

/** What picking and ordering a gesture's font variants needs of each one. */
type VariantFont = { id: number; font_family: FontFamily; is_current: boolean };

/**
 * The variant to show for a gesture: the one in `preferredFont` when there is one, else the
 * current one, else (a draft) the one in the script's default font, else the oldest. Null only
 * for a gesture without variants.
 */
export function pickDisplayVariant<T extends VariantFont>(
  variants: readonly T[],
  scriptId: number,
  preferredFont?: FontFamily | null
): T | null {
  const inFont = (font: FontFamily | null | undefined) =>
    font ? variants.find((variant) => variant.font_family === font) : undefined;
  return (
    inFont(preferredFont) ??
    variants.find((variant) => variant.is_current) ??
    inFont(fontForScript(scriptId)) ??
    [...variants].sort((a, b) => a.id - b.id)[0] ??
    null
  );
}

/**
 * Variants in the order of the script's fonts (`fontsForScript`), whichever is current, so a
 * font's tab stays in place when another one is made current. Fonts the script no longer lists
 * come last, oldest first.
 */
export function sortGestureVariants<T extends VariantFont>(
  variants: readonly T[],
  scriptId: number
): T[] {
  const fonts = fontsForScript(scriptId);
  const rank = (variant: T) => {
    const index = fonts.indexOf(variant.font_family);
    return index === -1 ? fonts.length : index;
  };
  return [...variants].sort((a, b) => rank(a) - rank(b) || a.id - b.id);
}

/** A stored font name, if it is still a gesture font. */
export const parseFontFamily = (value: string): FontFamily | undefined =>
  FONT_FAMILIES.find((family) => family === value);

/** A font's display name: `Noto_Sans_Odia` → `Noto Sans Odia`. */
export const fontLabel = (font: string) => font.replaceAll('_', ' ');
