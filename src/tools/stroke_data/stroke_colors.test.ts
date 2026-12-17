import { describe, expect, it } from 'vitest';
import {
  STROKE_COLOR_IDS,
  STROKE_THEMES,
  StrokeColorSchema,
  getUserGestureColor,
  resolveStrokeColor
} from './stroke_colors';
import { legacyStrokeColorToId } from './legacy_stroke_colors';
import { GestureSchema } from './types';

describe('stroke_colors', () => {
  it('resolves every color id from the theme table', () => {
    for (const id of STROKE_COLOR_IDS) {
      expect(resolveStrokeColor(id, 'light')).toBe(STROKE_THEMES.light[id]);
      expect(resolveStrokeColor(id, 'dark')).toBe(STROKE_THEMES.dark[id]);
    }
    expect(getUserGestureColor('light')).toBe(STROKE_THEMES.light.userInk);
    expect(getUserGestureColor('dark')).toBe(STROKE_THEMES.dark.userInk);
  });

  it('maps the stored legacy hex colors exactly', () => {
    expect(legacyStrokeColorToId('#0161fd')).toBe('blue');
    expect(legacyStrokeColorToId('#0161FD')).toBe('blue');
    expect(legacyStrokeColorToId('#e22400')).toBe('red');
    expect(legacyStrokeColorToId('#000000')).toBe('ink');
    expect(legacyStrokeColorToId('#000')).toBe('ink');
    expect(legacyStrokeColorToId('black')).toBe('ink');
  });

  it('maps every light-theme shade back to its own id', () => {
    for (const id of STROKE_COLOR_IDS)
      expect(legacyStrokeColorToId(STROKE_THEMES.light[id])).toBe(id);
  });

  it('maps other hex colors to the closest id', () => {
    expect(legacyStrokeColorToId('#ff0000')).toBe('red');
    expect(legacyStrokeColorToId('#1e40af')).toBe('blue');
    expect(legacyStrokeColorToId('#22c55e')).toBe('green');
    expect(legacyStrokeColorToId('#f97316')).toBe('orange');
    expect(legacyStrokeColorToId('#eab308')).toBe('yellow');
    expect(legacyStrokeColorToId('#333333')).toBe('ink');
    expect(legacyStrokeColorToId('#0161fd80')).toBe('blue');
    expect(legacyStrokeColorToId('not a color')).toBe('blue');
  });

  it('accepts only color ids', () => {
    expect(StrokeColorSchema.parse('ink')).toBe('ink');
    expect(() => StrokeColorSchema.parse('#e22400')).toThrow();
    const base = {
      index: 0,
      width: 12,
      duration: 600,
      anim_fn: 'linear',
      simulate_pressure: true,
      points: []
    };
    expect(GestureSchema.parse({ ...base, color: 'red' }).color).toBe('red');
    expect(() => GestureSchema.parse({ ...base, color: '#0161fd' })).toThrow();
  });
});
