import { z } from 'zod';

/**
 * Stroke colors are stored as one of these ids (never as hex). Each id is drawn with the shade that
 * `STROKE_THEMES` gives it for the active canvas theme, like a terminal color scheme.
 *
 * `ink` is the foreground color: near-black on the light canvas, near-white on the dark one.
 */
export const STROKE_COLOR_IDS = ['blue', 'red', 'ink', 'green', 'orange', 'yellow'] as const;
export type StrokeColorId = (typeof STROKE_COLOR_IDS)[number];

export const DEFAULT_STROKE_COLOR: StrokeColorId = 'blue';

export const STROKE_COLOR_LABELS = {
  blue: 'Blue',
  red: 'Red',
  ink: 'Ink',
  green: 'Green',
  orange: 'Orange',
  yellow: 'Yellow'
} as const satisfies Record<StrokeColorId, string>;

export type StrokeThemeName = 'light' | 'dark';
export type StrokeThemePalette = Record<StrokeColorId, string> & {
  /** What the learner draws with (not stored) */
  userInk: string;
};

/** The only place stroke hex values live. Tweak a shade here and every gesture follows. */
export const STROKE_THEMES = {
  light: {
    blue: '#0161fd',
    red: '#e22400',
    ink: '#111827',
    green: '#059669',
    orange: '#ea580c',
    yellow: '#ca8a04',
    userInk: '#0f172a'
  },
  dark: {
    blue: '#38bdf8',
    red: '#fb7185',
    ink: '#f8fafc',
    green: '#34d399',
    orange: '#fb923c',
    yellow: '#facc15',
    userInk: '#f8fafc'
  }
} as const satisfies Record<StrokeThemeName, StrokeThemePalette>;

export const resolveStrokeColor = (id: StrokeColorId, theme: StrokeThemeName): string =>
  STROKE_THEMES[theme][id];

export const getUserGestureColor = (theme: StrokeThemeName): string => STROKE_THEMES[theme].userInk;

/** A stored stroke color */
export const StrokeColorSchema = z.enum(STROKE_COLOR_IDS);
