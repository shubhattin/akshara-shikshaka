/**
 * Maps stroke colors stored as hex (before colors became `StrokeColorId`s) to the closest id.
 * Used only by the one-off DB migration `src/db/scripts/migrate_stroke_colors.ts`.
 */
import {
  DEFAULT_STROKE_COLOR,
  STROKE_COLOR_IDS,
  STROKE_THEMES,
  type StrokeColorId
} from './stroke_colors';

const KNOWN_LEGACY_COLORS = new Map<string, StrokeColorId>([
  ['#0161fd', 'blue'],
  ['#e22400', 'red'],
  ['#000000', 'ink'],
  ['#111827', 'ink'],
  ['black', 'ink']
]);

const parseHexRgb = (value: string): [number, number, number] | null => {
  let hex = value.trim().toLowerCase();
  if (/^#[0-9a-f]{3,4}$/.test(hex)) hex = `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`;
  if (!/^#[0-9a-f]{6}([0-9a-f]{2})?$/.test(hex)) return null;
  const byte = (i: number) => parseInt(hex.slice(i, i + 2), 16);
  return [byte(1), byte(3), byte(5)];
};

/** sRGB (0..255) to OKLab, where euclidean distance tracks perceived color difference */
const toOklab = ([r, g, b]: [number, number, number]): [number, number, number] => {
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const [lr, lg, lb] = [lin(r), lin(g), lin(b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ];
};

/**
 * Maps a legacy stored color (hex, `black`) to the closest stroke color id by OKLab distance to
 * the light-theme shades. Anything unparseable becomes the default color.
 */
export const legacyStrokeColorToId = (value: string): StrokeColorId => {
  const key = value.trim().toLowerCase();
  const known = KNOWN_LEGACY_COLORS.get(key);
  if (known) return known;
  const rgb = parseHexRgb(key);
  if (!rgb) return DEFAULT_STROKE_COLOR;
  const target = toOklab(rgb);
  let best: StrokeColorId = DEFAULT_STROKE_COLOR;
  let bestDistance = Infinity;
  for (const id of STROKE_COLOR_IDS) {
    const candidate = toOklab(parseHexRgb(STROKE_THEMES.light[id])!);
    const distance = Math.hypot(...candidate.map((v, i) => v - target[i]!));
    if (distance < bestDistance) [best, bestDistance] = [id, distance];
  }
  return best;
};
