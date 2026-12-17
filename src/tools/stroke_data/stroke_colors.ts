export type StrokeColorId = 'blue' | 'red' | 'black' | 'green' | 'orange' | 'yellow';

export type StrokeColorSwatch = {
  id: StrokeColorId;
  label: string;
  /** Canonical hex stored in DB JSONB (also used as the default light-theme color) */
  canonical: string;
};

/**
 * Terminal-style theme table: each theme maps the 6 semantic stroke slots plus user ink
 * to tuned hex values. Adding or tweaking a theme only touches this table — zero DB changes.
 */
export type StrokeThemePalette = Record<StrokeColorId, string> & {
  userInk: string;
};

export type StrokeThemeName = 'light' | 'dark';

export const STROKE_COLOR_PALETTE: readonly StrokeColorSwatch[] = [
  { id: 'blue', label: 'Blue', canonical: '#0161fd' },
  { id: 'red', label: 'Red', canonical: '#e22400' },
  { id: 'black', label: 'Black', canonical: '#111827' },
  { id: 'green', label: 'Green', canonical: '#059669' },
  { id: 'orange', label: 'Orange', canonical: '#ea580c' },
  { id: 'yellow', label: 'Yellow', canonical: '#ca8a04' }
] as const;

export const STROKE_THEMES = {
  light: {
    blue: '#0161fd',
    red: '#e22400',
    black: '#111827',
    green: '#059669',
    orange: '#ea580c',
    yellow: '#ca8a04',
    userInk: '#0f172a'
  },
  dark: {
    blue: '#38bdf8',
    red: '#fb7185',
    black: '#f8fafc',
    green: '#34d399',
    orange: '#fb923c',
    yellow: '#facc15',
    userInk: '#f8fafc'
  }
} as const satisfies Record<StrokeThemeName, StrokeThemePalette>;

/** Maps stored colors (including legacy aliases) back to a semantic slot. */
const CANONICAL_COLOR_TO_ID: ReadonlyMap<string, StrokeColorId> = new Map([
  ...STROKE_COLOR_PALETTE.map((swatch) => [swatch.canonical.toLowerCase(), swatch.id] as const),
  ['#000000', 'black'],
  ['black', 'black']
]);

export function getUserGestureColor(theme: StrokeThemeName): string {
  return STROKE_THEMES[theme].userInk;
}

export function findStrokeColorSwatch(color: string): StrokeColorSwatch | undefined {
  const { baseHex, normalized } = parseColorBase(color);
  const id = CANONICAL_COLOR_TO_ID.get(baseHex ?? normalized);
  return id ? STROKE_COLOR_PALETTE.find((s) => s.id === id) : undefined;
}

/** Normalizes `#rgb` / `#rrggbb` to lowercase `#rrggbb`, or returns trimmed lowercase input. */
export function normalizeHex(color: string): string {
  const trimmed = color.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return trimmed;
}

type ParsedColor = {
  normalized: string;
  baseHex: string | null;
  rgb: [number, number, number] | null;
  alphaHex: string;
};

function parseColorBase(color: string): ParsedColor {
  const normalized = normalizeHex(color);
  if (/^#[0-9a-f]{6}$/.test(normalized)) {
    return {
      normalized,
      baseHex: normalized,
      rgb: [
        parseInt(normalized.slice(1, 3), 16),
        parseInt(normalized.slice(3, 5), 16),
        parseInt(normalized.slice(5, 7), 16)
      ],
      alphaHex: ''
    };
  }
  // 4-digit hex with alpha: #rgba -> #rrggbb + aa
  if (/^#[0-9a-f]{4}$/.test(normalized)) {
    const [, r, g, b, a] = normalized;
    const baseHex = `#${r}${r}${g}${g}${b}${b}`;
    return {
      normalized,
      baseHex,
      rgb: [parseInt(`${r}${r}`, 16), parseInt(`${g}${g}`, 16), parseInt(`${b}${b}`, 16)],
      alphaHex: `${a}${a}`
    };
  }
  // 8-digit hex with alpha: #rrggbbaa -> #rrggbb + aa
  if (/^#[0-9a-f]{8}$/.test(normalized)) {
    const baseHex = normalized.slice(0, 7);
    return {
      normalized,
      baseHex,
      rgb: [
        parseInt(baseHex.slice(1, 3), 16),
        parseInt(baseHex.slice(3, 5), 16),
        parseInt(baseHex.slice(5, 7), 16)
      ],
      alphaHex: normalized.slice(7, 9)
    };
  }
  // rgb(r, g, b)
  const rgbMatch = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/.exec(normalized);
  if (rgbMatch) {
    const r = Math.min(255, Number(rgbMatch[1]));
    const g = Math.min(255, Number(rgbMatch[2]));
    const b = Math.min(255, Number(rgbMatch[3]));
    const toHex = (n: number) => n.toString(16).padStart(2, '0');
    const baseHex = `#${toHex(r)}${toHex(g)}${toHex(b)}`;
    return { normalized, baseHex, rgb: [r, g, b], alphaHex: '' };
  }
  return { normalized, baseHex: null, rgb: null, alphaHex: '' };
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  switch (max) {
    case rn:
      h = (gn - bn) / d + (gn < bn ? 6 : 0);
      break;
    case gn:
      h = (bn - rn) / d + 2;
      break;
    default:
      h = (rn - gn) / d + 4;
      break;
  }
  return [h / 6, s, l];
}

function hslToHex(h: number, s: number, l: number): string {
  const hue2rgb = (p: number, q: number, t: number) => {
    let tn = t;
    if (tn < 0) tn += 1;
    if (tn > 1) tn -= 1;
    if (tn < 1 / 6) return p + (q - p) * 6 * tn;
    if (tn < 1 / 2) return q;
    if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
    return p;
  };
  let r: number;
  let g: number;
  let b: number;
  if (s === 0) {
    r = g = b = l;
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }
  const toByte = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v * 255)))
      .toString(16)
      .padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

/**
 * Resolves a stored stroke color for the active canvas theme.
 *
 * 1. If the color matches one of our 6 semantic slots (or legacy `#000000` / `black`), looks up
 *    its color in `STROKE_THEMES[theme]` (preserving any hex alpha suffix).
 * 2. Otherwise (legacy/custom color): returns unchanged in light mode, or mathematically lifts HSL
 *    lightness in dark mode while keeping neutral greys achromatic.
 */
export function resolveStrokeColor(color: string, theme: StrokeThemeName): string {
  const parsed = parseColorBase(color);
  const semanticId = CANONICAL_COLOR_TO_ID.get(parsed.baseHex ?? parsed.normalized);
  if (semanticId) {
    return `${STROKE_THEMES[theme][semanticId]}${parsed.alphaHex}`;
  }

  if (theme === 'light') return color;

  if (!parsed.rgb) return color;

  const [h, s, l] = rgbToHsl(parsed.rgb[0], parsed.rgb[1], parsed.rgb[2]);
  // Near-achromatic colors (black, charcoal, neutral greys) stay neutral and never gain hue tint
  if (s < 0.12) {
    if (l >= 0.64) return `${parsed.baseHex ?? parsed.normalized}${parsed.alphaHex}`;
    const liftedL = Math.max(0.72, Math.min(0.95, 1 - l * 0.45));
    return `${hslToHex(h, s, liftedL)}${parsed.alphaHex}`;
  }
  // Chromatic colors with low lightness get lifted into a luminous dark-mode band (0.64..0.76)
  if (l < 0.64) {
    const liftedL = 0.64 + (l / 0.64) * 0.12;
    const balancedS = Math.min(0.92, Math.max(s, 0.65));
    return `${hslToHex(h, balancedS, liftedL)}${parsed.alphaHex}`;
  }
  return `${parsed.baseHex ?? parsed.normalized}${parsed.alphaHex}`;
}
