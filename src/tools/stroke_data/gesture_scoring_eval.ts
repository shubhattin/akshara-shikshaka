import { glyphSizeOf, scoreGlyphStroke, type GestureScore } from './gesture_scoring';
import type { GesturePoints } from './types';

/*
 * Accuracy eval for the stroke scorer, run over real glyph reference strokes.
 *
 * Every stroke of every glyph is drawn many ways and scored as a learner's attempt would be:
 * - `pos:*` human-like correct drawings (wobble, slant, size, offset, fast sparse sampling, a
 *   little overshoot or undershoot, a hook at the start) — every one should pass. Failures = FRR.
 * - `neg:*` clearly wrong drawings (reversed, turned 90°, mirrored, far off, half drawn, another
 *   stroke of the glyph) — every one should fail. Passes = FAR.
 * - `edge:*` drawings between the two (turned 45°, twice the size, shifted a quarter of the glyph).
 *   Where those land is a tolerance choice, so they are tracked but not counted in FAR.
 * - `retrace:*` / `cross:*` strokes running over ink of earlier strokes: skipping, half drawing or
 *   fully drawing the retraced part must pass; drawing only the old ink must fail.
 *
 * A wrong drawing that is geometrically the same as the reference (a mirrored straight line, a
 * loop turned about its centre, a truncation that only drops ink already on the canvas) is skipped,
 * so it never counts against the scorer.
 *
 * Deterministic (seeded noise), so counts can be compared between scorer versions.
 */

type P = GesturePoints;

export type EvalGlyph = { id: number; text: string; strokes: GesturePoints[][] };

export type CaseKind = 'pos' | 'neg' | 'edge';

export type CaseExample = {
  glyph: string;
  id: number;
  stroke: number;
  score: number;
  issue: GestureScore['issue'];
};

export type CaseStats = {
  kind: CaseKind;
  /** Drawings scored */
  n: number;
  /** Positives that failed, negatives (and edges) that passed */
  wrong: number;
  /** Negatives left out as indistinguishable from the reference */
  skipped: number;
  examples: CaseExample[];
};

export type ScoringEvalResult = {
  glyphs: number;
  strokes: number;
  /** False reject rate over every `pos` and positive retrace case */
  frr: number;
  /** False accept rate over every `neg` case */
  far: number;
  cases: Map<string, CaseStats>;
};

export type Scorer = (user: P[], strokes: P[][], index: number) => GestureScore;

// ---------------------------------------------------------------------------------------------
// Geometry

const seeded = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31;
  return seed / 2 ** 31 - 0.5;
};

const hyp = (a: P, b: P) => Math.hypot(a[0] - b[0], a[1] - b[1]);

const len = (s: P[]) => {
  let l = 0;
  for (let i = 1; i < s.length; i++) l += hyp(s[i], s[i - 1]);
  return l;
};

const centroid = (s: P[]): P => [
  s.reduce((a, p) => a + p[0], 0) / s.length,
  s.reduce((a, p) => a + p[1], 0) / s.length
];

const resample = (s: P[], n = 64): P[] => {
  if (s.length < 2) return Array.from({ length: n }, () => s[0]);
  const cum = [0];
  for (let i = 1; i < s.length; i++) cum.push(cum[i - 1] + hyp(s[i], s[i - 1]));
  const total = cum[cum.length - 1];
  if (total === 0) return Array.from({ length: n }, () => s[0]);
  const out: P[] = [];
  let j = 1;
  for (let i = 0; i < n; i++) {
    const t = (total * i) / (n - 1);
    while (j < s.length - 1 && cum[j] < t) j++;
    const seg = cum[j] - cum[j - 1];
    const f = seg === 0 ? 0 : Math.min(1, Math.max(0, (t - cum[j - 1]) / seg));
    out.push([
      s[j - 1][0] + (s[j][0] - s[j - 1][0]) * f,
      s[j - 1][1] + (s[j][1] - s[j - 1][1]) * f
    ]);
  }
  return out;
};

/** Evenly spaced, so perturbations act the same whatever the stored point density */
const dense = (s: P[]) => resample(s, Math.max(24, Math.min(200, Math.round(len(s) / 3))));

const sliceFrac = (s: P[], from: number, to: number) =>
  resample(s, 200).slice(Math.round(from * 199), Math.round(to * 199) + 1);

const distToPolyline = (p: P, poly: P[]) => {
  let min = hyp(p, poly[0]);
  for (let k = 1; k < poly.length; k++) {
    const a = poly[k - 1];
    const b = poly[k];
    const vx = b[0] - a[0];
    const vy = b[1] - a[1];
    const l2 = vx * vx + vy * vy;
    const t =
      l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / l2));
    min = Math.min(min, Math.hypot(p[0] - a[0] - t * vx, p[1] - a[1] - t * vy));
  }
  return min;
};

const distToAny = (p: P, polys: P[][]) => Math.min(...polys.map((q) => distToPolyline(p, q)));

/** Order-aware mean distance between two drawings — how different they really are */
const pathDiff = (a: P[], b: P[]) => {
  const ra = resample(a);
  const rb = resample(b);
  return ra.reduce((acc, p, i) => acc + hyp(p, rb[i]), 0) / ra.length;
};

/** Like `pathDiff`, but a loop may start anywhere on itself (direction still counts) */
const loopDiff = (a: P[], b: P[]) => {
  const ra = resample(a);
  const rb = resample(b).slice(0, -1);
  let best = Infinity;
  for (let shift = 0; shift < rb.length; shift++) {
    let acc = 0;
    for (let k = 0; k < ra.length; k++) acc += hyp(ra[k], rb[(k + shift) % rb.length]);
    best = Math.min(best, acc / ra.length);
  }
  return best;
};

/** Rotate (degrees), scale and mirror about the centroid, then shift */
const affine = (s: P[], deg: number, scale = 1, dx = 0, dy = 0, mirror = false): P[] => {
  const [cx, cy] = centroid(s);
  const a = (deg * Math.PI) / 180;
  return s.map(([x, y]) => {
    const u = (x - cx) * scale * (mirror ? -1 : 1);
    const v = (y - cy) * scale;
    return [
      cx + u * Math.cos(a) - v * Math.sin(a) + dx,
      cy + u * Math.sin(a) + v * Math.cos(a) + dy
    ];
  });
};

/** Slow hand wobble plus a little pointer noise */
const wobble = (s: P[], amp: number, seed: number): P[] => {
  const rand = seeded(seed);
  const ph1 = rand() * 10;
  const ph2 = rand() * 10;
  const total = len(s) || 1;
  let along = 0;
  return s.map((p, i) => {
    if (i > 0) along += hyp(p, s[i - 1]);
    const t = along / total;
    return [
      p[0] + amp * Math.sin(2 * Math.PI * 1.3 * t + ph1) + rand() * amp * 0.6,
      p[1] + amp * Math.sin(2 * Math.PI * 1.7 * t + ph2) + rand() * amp * 0.6
    ];
  });
};

/** Run on past the end along the end direction by `frac` of the stroke's length */
const overshootEnd = (s: P[], frac: number): P[] => {
  const d = dense(s);
  const total = len(d);
  const a = d[d.length - 6];
  const b = d[d.length - 1];
  const l = hyp(a, b) || 1;
  const tail: P[] = Array.from({ length: 12 }, (_, k) => [
    b[0] + ((b[0] - a[0]) / l) * total * frac * ((k + 1) / 12),
    b[1] + ((b[1] - a[1]) / l) * total * frac * ((k + 1) / 12)
  ]);
  return [...d, ...tail];
};

/** A short hook before the stroke proper, like a pen landing and correcting */
const startHook = (s: P[], frac: number, seed: number): P[] => {
  const d = dense(s);
  const angle = seeded(seed)() * 2 * Math.PI;
  const hook = len(d) * frac;
  const lead: P[] = Array.from({ length: 6 }, (_, k) => [
    d[0][0] + Math.cos(angle) * hook * (1 - k / 6),
    d[0][1] + Math.sin(angle) * hook * (1 - k / 6)
  ]);
  return [...lead, ...d];
};

/** Pointer sampling of a fast stroke: dense at the slow ends, sparse in the middle */
const speedVaried = (s: P[]): P[] => {
  const d = resample(s, 400);
  const out: P[] = [];
  for (let i = 0; i < d.length;) {
    out.push(d[i]);
    i += Math.max(1, Math.round(1 + 18 * Math.sin((Math.PI * i) / d.length)));
  }
  if (out[out.length - 1] !== d[d.length - 1]) out.push(d[d.length - 1]);
  return out;
};

// ---------------------------------------------------------------------------------------------
// Cases

type Case = { name: string; kind: CaseKind; user: P[] };

const strokeCases = (d: P[], glyphSize: number, seed: number): Case[] => {
  const G = glyphSize;
  const w = (s: P[], k = 0) => wobble(s, 2, seed + k);
  return [
    { name: 'pos:wobble2', kind: 'pos', user: w(d) },
    { name: 'pos:wobble4', kind: 'pos', user: wobble(d, 4, seed + 1) },
    { name: 'pos:slant+8', kind: 'pos', user: affine(w(d), 8) },
    { name: 'pos:slant-8', kind: 'pos', user: affine(w(d), -8) },
    { name: 'pos:scale0.88', kind: 'pos', user: affine(w(d), 0, 0.88) },
    { name: 'pos:scale1.15', kind: 'pos', user: affine(w(d), 0, 1.15) },
    { name: 'pos:offset4%', kind: 'pos', user: affine(w(d), 0, 1, 0.028 * G, 0.028 * G) },
    {
      name: 'pos:sparse',
      kind: 'pos',
      user: d.filter((_, k) => k % 7 === 0 || k === d.length - 1)
    },
    { name: 'pos:speed-varied', kind: 'pos', user: speedVaried(w(d)) },
    { name: 'pos:overshoot-end15%', kind: 'pos', user: w(overshootEnd(d, 0.15)) },
    { name: 'pos:short-end8%', kind: 'pos', user: w(sliceFrac(d, 0, 0.92)) },
    { name: 'pos:start-hook5%', kind: 'pos', user: w(startHook(d, 0.05, seed)) },
    {
      name: 'pos:realistic-combo',
      kind: 'pos',
      user: speedVaried(affine(wobble(d, 3, seed + 2), 5, 1.07, 0.025 * G, -0.02 * G))
    },
    { name: 'neg:reversed', kind: 'neg', user: w([...d].reverse()) },
    { name: 'neg:shift40%', kind: 'neg', user: affine(w(d), 0, 1, 0.4 * G, 0) },
    { name: 'neg:shift40%-down', kind: 'neg', user: affine(w(d), 0, 1, 0, 0.4 * G) },
    { name: 'neg:rot90', kind: 'neg', user: affine(w(d), 90) },
    { name: 'neg:mirrorX', kind: 'neg', user: affine(w(d), 0, 1, 0, 0, true) },
    { name: 'neg:scale0.5', kind: 'neg', user: affine(w(d), 0, 0.5) },
    { name: 'neg:scale3', kind: 'neg', user: affine(w(d), 0, 3) },
    { name: 'neg:first55%', kind: 'neg', user: w(sliceFrac(d, 0, 0.55)) },
    { name: 'neg:last55%', kind: 'neg', user: w(sliceFrac(d, 0.45, 1)) },
    { name: 'neg:chord', kind: 'neg', user: w(resample([d[0], d[d.length - 1]], 40)) },
    { name: 'edge:shift25%', kind: 'edge', user: affine(w(d), 0, 1, 0.25 * G, 0) },
    { name: 'edge:shift25%-down', kind: 'edge', user: affine(w(d), 0, 1, 0, 0.25 * G) },
    { name: 'edge:rot45', kind: 'edge', user: affine(w(d), 45) },
    { name: 'edge:scale2', kind: 'edge', user: affine(w(d), 0, 2) }
  ];
};

/** What a truncation case leaves undrawn (to skip it when that is only old ink) */
const dropped = (name: string, d: P[]) =>
  name === 'neg:first55%'
    ? sliceFrac(d, 0.55, 1)
    : name === 'neg:last55%'
      ? sliceFrac(d, 0, 0.45)
      : null;

/**
 * The leading/trailing runs of a stroke lying on earlier strokes' ink (same rule as the scorer):
 * `null` unless at least one run is long enough to skip and enough new ink is left.
 */
const retraceSplit = (d: P[], prior: P[][], tol: number) => {
  const onInk = d.map((p) => distToAny(p, prior) <= tol);
  let a = 0;
  while (a < d.length && onInk[a]) a++;
  let b = d.length - 1;
  while (b >= a && onInk[b]) b--;
  const core = d.slice(a, b + 1);
  const startRun = len(d.slice(0, a + 1));
  const endRun = len(d.slice(b));
  const interior = onInk.slice(a, b + 1).filter(Boolean).length / Math.max(1, b - a + 1);
  const retraced =
    (startRun >= 2 * tol || endRun >= 2 * tol) && len(core) >= Math.max(3 * tol, 0.3 * len(d));
  return { a, b, core, startRun, endRun, interior, retraced };
};

const retraceCases = (d: P[], prior: P[][], tol: number, seed: number): Case[] => {
  const w = (s: P[]) => wobble(dense(s), 2, seed);
  const split = retraceSplit(d, prior, tol);
  const out: Case[] = [];
  if (split.interior > 0.1) out.push({ name: 'cross:full-trace', kind: 'pos', user: w(d) });
  if (!split.retraced) return out;
  const { a, b, core } = split;
  const half = [
    ...d.slice(Math.floor(a / 2), a),
    ...core,
    ...d.slice(b + 1, b + 1 + Math.ceil((d.length - 1 - b) / 2))
  ];
  out.push(
    { name: 'retrace:full', kind: 'pos', user: w(d) },
    { name: 'retrace:skipped', kind: 'pos', user: w(core) },
    { name: 'retrace:half', kind: 'pos', user: w(half) }
  );
  if (split.startRun >= 2 * tol) {
    out.push({ name: 'retrace:only-start-run', kind: 'neg', user: w(d.slice(0, a + 1)) });
  }
  if (split.endRun >= 2 * tol) {
    out.push({ name: 'retrace:only-end-run', kind: 'neg', user: w(d.slice(b)) });
  }
  out.push({ name: 'retrace:core-first55%', kind: 'neg', user: w(sliceFrac(core, 0, 0.55)) });
  return out;
};

// ---------------------------------------------------------------------------------------------
// Runner

const isDot = (s: P[], tol: number) => {
  const xs = s.map((p) => p[0]);
  const ys = s.map((p) => p[1]);
  const box = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  return len(s) < 2 * tol && box < 1.5 * tol;
};

const finitePoints = (s: P[]) => s.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));

/**
 * Every drawing tried for stroke `i`, with the wrong ones that are geometrically the same as the
 * reference (or only leave out ink already on the canvas) set apart as skipped.
 */
const drawingsFor = (strokes: P[][], i: number, glyphSize: number, tol: number, seed: number) => {
  const d = dense(strokes[i]);
  const L = len(d);
  const prior = strokes.slice(0, i);
  const closed = hyp(d[0], d[d.length - 1]) <= Math.max(1.5 * tol, 0.12 * L) && L > 4 * tol;
  const onlyOldInk = (pts: P[]) =>
    prior.length > 0 && pts.filter((p) => distToAny(p, prior) <= tol).length >= 0.7 * pts.length;
  const indistinguishable = (c: Case) => {
    if (c.kind === 'pos') return false;
    const diff = closed ? loopDiff(c.user, d) : pathDiff(c.user, d);
    const drop = dropped(c.name, d);
    return diff < Math.max(2 * tol, 0.12 * L) || (drop !== null && onlyOldInk(drop));
  };

  const all = strokeCases(d, glyphSize, seed);
  for (let j = 0; j < strokes.length; j++) {
    if (j === i || strokes[j].length < 2) continue;
    all.push({
      name: j > i ? 'neg:later-stroke' : 'neg:earlier-stroke',
      kind: 'neg',
      user: wobble(dense(strokes[j]), 2, seed + j)
    });
  }
  const tried = all.filter((c) => !indistinguishable(c));
  const skipped = all.filter(indistinguishable);
  if (i > 0 && L >= 4 * tol) tried.push(...retraceCases(d, prior, tol, seed));
  return { tried, skipped };
};

/** Run the eval over `glyphs`. `scorer` defaults to the current `scoreGlyphStroke`. */
export const evaluateScorer = (
  glyphs: EvalGlyph[],
  scorer: Scorer = scoreGlyphStroke,
  maxExamples = 8
): ScoringEvalResult => {
  const cases = new Map<string, CaseStats>();
  const stat = (name: string, kind: CaseKind) => {
    let s = cases.get(name);
    if (!s) {
      s = { kind, n: 0, wrong: 0, skipped: 0, examples: [] };
      cases.set(name, s);
    }
    return s;
  };
  const run = (c: Case, g: EvalGlyph, strokes: P[][], i: number) => {
    const s = stat(c.name, c.kind);
    const r = scorer(c.user, strokes, i);
    s.n++;
    if (c.kind === 'pos' ? r.passed : !r.passed) return;
    s.wrong++;
    if (s.examples.length < maxExamples) {
      const score = +r.score.toFixed(3);
      s.examples.push({ glyph: g.text, id: g.id, stroke: i, score, issue: r.issue });
    }
  };

  let strokeCount = 0;
  let glyphCount = 0;
  for (const g of glyphs) {
    const strokes = g.strokes.map(finitePoints);
    if (strokes.length === 0 || strokes.some((s) => s.length === 0)) continue;
    glyphCount++;
    const G = glyphSizeOf(strokes);
    const tol = Math.max(10, 0.05 * G);
    for (let i = 0; i < strokes.length; i++) {
      if (strokes[i].length < 2 || isDot(strokes[i], tol)) continue;
      strokeCount++;
      const { tried, skipped } = drawingsFor(strokes, i, G, tol, g.id * 31 + i);
      for (const c of skipped) stat(c.name, c.kind).skipped++;
      for (const c of tried) run(c, g, strokes, i);
    }
  }

  const sum = (kind: CaseKind, field: 'n' | 'wrong') =>
    [...cases.values()].filter((s) => s.kind === kind).reduce((a, s) => a + s[field], 0);
  return {
    glyphs: glyphCount,
    strokes: strokeCount,
    frr: sum('pos', 'wrong') / Math.max(1, sum('pos', 'n')),
    far: sum('neg', 'wrong') / Math.max(1, sum('neg', 'n')),
    cases
  };
};
