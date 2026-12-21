import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluateScorer, type EvalGlyph } from './gesture_scoring_eval';

const glyphs: EvalGlyph[] = JSON.parse(
  readFileSync(new URL('./fixtures/gesture_scoring_glyphs.json', import.meta.url), 'utf8')
);

/*
 * Ratchet over real glyphs (39 Devanagari/Telugu/Kannada/Odia akṣaras from prod, picked for
 * look-alike neighbour strokes, retraces over earlier ink, loops and headlines — refresh with
 * `bun eval_gesture_scoring.ts --prod --fixture` in src/db/scripts).
 *
 * Counts may only go down. When a scorer change lowers one, lower it here too; when one goes up,
 * either the change is a regression or the case is a deliberate tolerance trade-off — check the
 * examples with `bun eval_gesture_scoring.ts --prod --against <saved run> --examples` first.
 */

/** Correct drawings the scorer may still reject */
const MAX_REJECTED = new Map(
  Object.entries({
    // ఌ is one long stroke ending in a curl; stopping 8% short leaves the curl out
    'pos:short-end8%': 1
  })
);

/** Wrong drawings the scorer may still accept (`edge:*` are tracked but are tolerance choices) */
const MAX_ACCEPTED = new Map(
  Object.entries({
    'neg:reversed': 0,
    'neg:shift40%': 0,
    'neg:shift40%-down': 1,
    'neg:rot90': 7,
    'neg:mirrorX': 0,
    'neg:scale0.5': 0,
    'neg:scale3': 2,
    'neg:first55%': 4,
    'neg:last55%': 5,
    'neg:chord': 6,
    'neg:later-stroke': 0,
    'neg:earlier-stroke': 0,
    'retrace:only-start-run': 1,
    'retrace:only-end-run': 0,
    'retrace:core-first55%': 2,
    'edge:shift25%': 27,
    'edge:shift25%-down': 21,
    'edge:rot45': 40,
    'edge:scale2': 68
  })
);

describe('gesture scorer on real glyphs', () => {
  const result = evaluateScorer(glyphs);
  const describeCase = (name: string) => {
    const s = result.cases.get(name);
    return s ? `${s.wrong}/${s.n} — ${JSON.stringify(s.examples)}` : 'missing';
  };

  it('covers the fixture', () => {
    expect(result.glyphs).toBe(glyphs.length);
    expect(result.strokes).toBeGreaterThan(100);
    // Every case kind is exercised, so a refactor can't silently drop one
    for (const name of [...MAX_ACCEPTED.keys(), 'retrace:skipped', 'cross:full-trace']) {
      expect(result.cases.get(name)?.n, name).toBeGreaterThan(0);
    }
  });

  it('accepts correct drawings, including skipped/half/full retraces over earlier ink', () => {
    for (const [name, s] of result.cases) {
      if (s.kind !== 'pos') continue;
      expect(s.wrong, `${name}: ${describeCase(name)}`).toBeLessThanOrEqual(
        MAX_REJECTED.get(name) ?? 0
      );
    }
  });

  it('does not accept more wrong drawings than before', () => {
    for (const [name, s] of result.cases) {
      if (s.kind === 'pos') continue;
      const limit = MAX_ACCEPTED.get(name);
      expect(limit, `new case ${name} needs a limit`).toBeDefined();
      expect(s.wrong, `${name}: ${describeCase(name)}`).toBeLessThanOrEqual(limit ?? 0);
    }
    expect(result.far).toBeLessThan(0.025);
  });
}, 60_000);
