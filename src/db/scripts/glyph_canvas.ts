import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { fileURLToPath } from 'url';
import type { CanvasEnv } from '~/agents/gesture_creator/canvas_env';

/**
 * The harness canvas for DB scripts run with plain `bun`, which can't load the server bundle's
 * inlined fonts (`?inline`): the same woff2 files, registered from `node_modules` and `src/fonts`.
 */
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

const LOCAL_FONTS = ['Nirmala_UI', 'Adobe_Devanagari', 'Adobe_Telugu'];

function fontFile(family: string): string {
  if (LOCAL_FONTS.includes(family)) return `${ROOT}src/fonts/regular/woff2/${family}.woff2`;
  const m = /^Noto_(Sans|Serif)_(\w+)$/.exec(family);
  if (!m) throw new Error(`No font file known for ${family}`);
  const kind = m[1]!.toLowerCase();
  const subset = m[2] === 'Odia' ? 'oriya' : m[2]!.toLowerCase();
  return `${ROOT}node_modules/@fontsource-variable/noto-${kind}-${subset}/files/noto-${kind}-${subset}-${subset}-wght-normal.woff2`;
}

const registered = new Set<string>();
export const scriptCanvasEnv: CanvasEnv = {
  // SAFETY: @napi-rs/canvas implements the 2D surface rasterizeGlyph uses (as in server_canvas)
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- Skia canvas standing in for the DOM type
  createCanvas: (w, h) => createCanvas(w, h) as unknown as HTMLCanvasElement,
  createPath: () => {
    throw new Error('Paths are not drawn by the DB scripts');
  },
  async loadGlyphFont(family) {
    if (registered.has(family)) return;
    if (!GlobalFonts.registerFromPath(fontFile(family), family))
      throw new Error(`Could not load ${family}`);
    registered.add(family);
  },
  labelFamily: 'sans-serif'
};
