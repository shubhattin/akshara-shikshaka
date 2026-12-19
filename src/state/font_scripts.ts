import {
  DEFAULT_FONT_SIZE,
  DISPLAYED_SCRIPTS,
  FONT_FAMILIES,
  SCRIPT_FONT_FAMILIES,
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

/** The gesture font of a script, or null for a script without one (e.g. Sinhala). */
export function fontForScript(scriptId: number): FontFamily | null {
  const script: string = get_script_from_id(scriptId);
  const entry = Object.entries(SCRIPT_FONT_FAMILIES).find(([name]) => name === script);
  return entry ? entry[1] : null;
}

/** Glyph settings a new gesture of this script starts with, or null for a script without a font. */
export function newGlyphForScript(scriptId: number) {
  const script: string = get_script_from_id(scriptId);
  const font_family = fontForScript(scriptId);
  if (!font_family) return null;
  const size = Object.entries(SCRIPT_FONT_SIZES).find(([name]) => name === script)?.[1];
  return { font_family, font_size: size ?? DEFAULT_FONT_SIZE };
}

/** Is this the gesture font of the script? */
export const fontAllowedForScript = (font: string, scriptId: number) =>
  fontForScript(scriptId) === font;

/** A stored font name, if it is still a gesture font. */
export const parseFontFamily = (value: string): FontFamily | undefined =>
  FONT_FAMILIES.find((family) => family === value);

/** A font's display name: `Noto_Sans_Odia` → `Noto Sans Odia`. */
export const fontLabel = (font: string) => font.replaceAll('_', ' ');
