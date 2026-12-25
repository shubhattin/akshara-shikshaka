/**
 * Font family names and defaults — no binary/font URL imports.
 * Safe for drizzle-kit and other Node tooling that load the DB schema.
 */
export const FONT_FAMILIES = [
  // all scripts
  'Nirmala_UI',
  // Devanagari
  'Noto_Sans_Devanagari',
  'Noto_Serif_Devanagari',
  'Adobe_Devanagari',
  // Telugu
  'Noto_Sans_Telugu',
  'Noto_Serif_Telugu',
  'Adobe_Telugu',
  // Kannada
  'Noto_Sans_Kannada',
  'Noto_Serif_Kannada',
  // Odia
  'Noto_Sans_Odia',
  'Noto_Serif_Odia',
  // Malayalam
  'Noto_Sans_Malayalam',
  'Noto_Serif_Malayalam',
  // Tamil
  'Noto_Sans_Tamil',
  'Noto_Serif_Tamil',
  // Bengali
  'Noto_Sans_Bengali',
  'Noto_Serif_Bengali',
  // Gujarati
  'Noto_Sans_Gujarati',
  'Noto_Serif_Gujarati'
] as const;

export type FontFamily = (typeof FONT_FAMILIES)[number];

/**
 * The fonts a gesture of each script can be drawn in, its default first. The default is the
 * script's Noto Sans (monoline, OFL licensed): new and seeded gestures start in it. The others
 * (Noto Serif, Adobe, Nirmala UI) have strokes of varying width, for glyphs that don't look right
 * in the Sans.
 */
export const SCRIPT_FONT_LISTS = {
  Devanagari: ['Noto_Sans_Devanagari', 'Adobe_Devanagari', 'Noto_Serif_Devanagari', 'Nirmala_UI'],
  Telugu: ['Noto_Sans_Telugu', 'Adobe_Telugu', 'Noto_Serif_Telugu', 'Nirmala_UI'],
  Kannada: ['Noto_Sans_Kannada', 'Noto_Serif_Kannada', 'Nirmala_UI'],
  Odia: ['Noto_Sans_Odia', 'Noto_Serif_Odia', 'Nirmala_UI'],
  Malayalam: ['Noto_Sans_Malayalam', 'Noto_Serif_Malayalam', 'Nirmala_UI'],
  Tamil: ['Noto_Sans_Tamil', 'Noto_Serif_Tamil', 'Nirmala_UI'],
  Bengali: ['Noto_Sans_Bengali', 'Noto_Serif_Bengali', 'Nirmala_UI'],
  Gujarati: ['Noto_Sans_Gujarati', 'Noto_Serif_Gujarati', 'Nirmala_UI']
} as const satisfies Record<string, readonly [FontFamily, ...FontFamily[]]>;

export type FontScript = keyof typeof SCRIPT_FONT_LISTS;

/** The default gesture font of each script (the first of its `SCRIPT_FONT_LISTS`). */
export const SCRIPT_FONT_FAMILIES = {
  Devanagari: SCRIPT_FONT_LISTS.Devanagari[0],
  Telugu: SCRIPT_FONT_LISTS.Telugu[0],
  Kannada: SCRIPT_FONT_LISTS.Kannada[0],
  Odia: SCRIPT_FONT_LISTS.Odia[0],
  Malayalam: SCRIPT_FONT_LISTS.Malayalam[0],
  Tamil: SCRIPT_FONT_LISTS.Tamil[0],
  Bengali: SCRIPT_FONT_LISTS.Bengali[0],
  Gujarati: SCRIPT_FONT_LISTS.Gujarati[0]
} as const satisfies Record<FontScript, FontFamily>;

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
 * `font_size` a new gesture starts with, per script, in its default font: the size most of its
 * gestures had after the move to Noto Sans (which kept the size each glyph was tuned to), so new
 * glyphs match them.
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
