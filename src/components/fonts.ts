import '@fontsource/roboto/400.css';
import '@fontsource/roboto/500.css';
import '@fontsource/roboto/700.css';
import '@fontsource-variable/noto-sans-devanagari/wght.css';
import '@fontsource-variable/noto-sans-telugu/wght.css';
import '@fontsource-variable/noto-sans-kannada/wght.css';
import '@fontsource-variable/noto-sans-oriya/wght.css';
import '@fontsource-variable/noto-sans-malayalam/wght.css';
import '@fontsource-variable/noto-sans-bengali/wght.css';
import '@fontsource-variable/noto-sans-gujarati/wght.css';
import type { FONT_SCRIPTS } from '~/state/font_families';

type FontScript = (typeof FONT_SCRIPTS)[number];

/** Matches prior `next/font` Roboto usage for the app bar title. */
export const robotoSans = {
  className: 'font-roboto-sans'
};

/** CSS font class for each supported Indic script, backed by bundled Noto Sans Variable fonts. */
export const SCRIPT_FONT_CLASS = {
  Devanagari: 'font-noto-sans-devanagari',
  Telugu: 'font-noto-sans-telugu',
  Kannada: 'font-noto-sans-kannada',
  Odia: 'font-noto-sans-odia',
  Malayalam: 'font-noto-sans-malayalam',
  Bengali: 'font-noto-sans-bengali',
  Gujarati: 'font-noto-sans-gujarati'
} as const satisfies Record<FontScript, string>;

const SCRIPT_FONT_MAP = new Map<string, string>(Object.entries(SCRIPT_FONT_CLASS));

export function getScriptFontClass(scriptName: string): string {
  return SCRIPT_FONT_MAP.get(scriptName) ?? '';
}
