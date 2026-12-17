import { describe, expect, it } from 'vitest';
import {
  STROKE_COLOR_PALETTE,
  STROKE_THEMES,
  findStrokeColorSwatch,
  getUserGestureColor,
  resolveStrokeColor
} from './stroke_colors';

describe('stroke_colors', () => {
  it('resolves every semantic palette color from STROKE_THEMES for light and dark', () => {
    for (const swatch of STROKE_COLOR_PALETTE) {
      expect(resolveStrokeColor(swatch.canonical, 'light')).toBe(STROKE_THEMES.light[swatch.id]);
      expect(resolveStrokeColor(swatch.canonical, 'dark')).toBe(STROKE_THEMES.dark[swatch.id]);
      expect(resolveStrokeColor(swatch.canonical.toUpperCase(), 'dark')).toBe(
        STROKE_THEMES.dark[swatch.id]
      );
    }
  });

  it('maps legacy black formats (hex, alpha hex, named, rgb) to the black semantic slot', () => {
    expect(resolveStrokeColor('#000000', 'dark')).toBe(STROKE_THEMES.dark.black);
    expect(resolveStrokeColor('#000', 'dark')).toBe(STROKE_THEMES.dark.black);
    expect(resolveStrokeColor('#00000080', 'dark')).toBe(`${STROKE_THEMES.dark.black}80`);
    expect(resolveStrokeColor('#000f', 'dark')).toBe(`${STROKE_THEMES.dark.black}ff`);
    expect(resolveStrokeColor('black', 'dark')).toBe(STROKE_THEMES.dark.black);
    expect(resolveStrokeColor('rgb(0, 0, 0)', 'dark')).toBe(STROKE_THEMES.dark.black);
    expect(findStrokeColorSwatch('#000000')?.id).toBe('black');
  });

  it('keeps mid-tone neutral greys achromatic in dark mode instead of tinting them pink', () => {
    const resolved = resolveStrokeColor('#999999', 'dark');
    const r = parseInt(resolved.slice(1, 3), 16);
    const g = parseInt(resolved.slice(3, 5), 16);
    const b = parseInt(resolved.slice(5, 7), 16);
    expect(r).toBe(g);
    expect(g).toBe(b);
    expect(r).toBeGreaterThanOrEqual(180);
  });

  it('passes through arbitrary custom colors in light mode and lifts them in dark mode', () => {
    expect(resolveStrokeColor('#3b0764', 'light')).toBe('#3b0764');
    const lifted = resolveStrokeColor('#3b0764', 'dark');
    expect(lifted).not.toBe('#3b0764');
    const r = parseInt(lifted.slice(1, 3), 16);
    const g = parseInt(lifted.slice(3, 5), 16);
    const b = parseInt(lifted.slice(5, 7), 16);
    expect(Math.max(r, g, b)).toBeGreaterThan(180);
  });

  it('provides contrasting user ink colors for light and dark themes', () => {
    expect(getUserGestureColor('light')).toBe(STROKE_THEMES.light.userInk);
    expect(getUserGestureColor('dark')).toBe(STROKE_THEMES.dark.userInk);
  });
});
