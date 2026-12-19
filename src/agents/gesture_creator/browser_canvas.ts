import { loadGestureFont } from '~/state/font_list';
import { parseFontFamily } from '~/state/font_scripts';
import type { CanvasEnv } from './canvas_env';

/** Load a gesture font as a FontFace under its family key, like the editor does. */
function loadGlyphFont(family: string): Promise<void> {
  const font = parseFontFamily(family);
  return font ? loadGestureFont(font) : Promise.reject(new Error(`Unknown font family ${family}`));
}

export const browserCanvasEnv: CanvasEnv = {
  createCanvas(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  },
  createPath: (svgPath) => new Path2D(svgPath),
  loadGlyphFont,
  labelFamily: 'ui-sans-serif, system-ui, sans-serif'
};
