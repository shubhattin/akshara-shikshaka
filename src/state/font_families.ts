/**
 * Font family names and defaults — no binary/font URL imports.
 * Safe for drizzle-kit and other Node tooling that load the DB schema.
 *
 * Every script has exactly one gesture font: its Noto Sans (monoline, OFL licensed).
 */
export const SCRIPT_FONT_FAMILIES = {
  Devanagari: 'Noto_Sans_Devanagari',
  Telugu: 'Noto_Sans_Telugu',
  Kannada: 'Noto_Sans_Kannada',
  Odia: 'Noto_Sans_Odia',
  Malayalam: 'Noto_Sans_Malayalam',
  Tamil: 'Noto_Sans_Tamil',
  Bengali: 'Noto_Sans_Bengali',
  Gujarati: 'Noto_Sans_Gujarati'
} as const;

export type FontScript = keyof typeof SCRIPT_FONT_FAMILIES;
export type FontFamily = (typeof SCRIPT_FONT_FAMILIES)[FontScript];

export const FONT_FAMILIES = Object.values(SCRIPT_FONT_FAMILIES);

export const LANGUAGES_ADDED = ['Sanskrit'] as const;

/**
 * Scripts for which fonts have been specified and set up properly.
 */
export const FONT_SCRIPTS = [
  'Devanagari',
  'Telugu',
  'Kannada',
  'Odia',
  'Malayalam',
  // 'Tamil',
  'Bengali',
  'Gujarati'
] as const satisfies readonly FontScript[];

/**
 * The scripts learners can pick on /learn: the ones whose lessons and gestures are ready. The
 * rest of `FONT_SCRIPTS` are still seeded and edited by admins, and the public APIs hide their
 * gestures from everyone else (`isScriptDisplayed`).
 */
export const DISPLAYED_SCRIPTS = [
  'Devanagari',
  'Telugu',
  'Kannada'
] as const satisfies readonly (typeof FONT_SCRIPTS)[number][];

export const DEFAULT_FONT_SIZE = 15 as const;

/**
 * `font_size` a new gesture starts with, per script: the size most of its gestures had after the
 * move to Noto Sans (which kept the size each glyph was tuned to), so new glyphs match them.
 */
export const SCRIPT_FONT_SIZES = {
  Devanagari: 12,
  Telugu: 14,
  Kannada: 14,
  Odia: 15,
  Malayalam: 18,
  Tamil: 15,
  Bengali: 17,
  Gujarati: 17
} as const satisfies Record<FontScript, number>;
