import { CANVAS_DIMS, type Gesture } from '~/tools/stroke_data/types';
import { DEFAULTS } from '~/components/pages/gesture_add_edit/gesture_add_edit_state';
import {
  alignBaseStrokes,
  dilateMask,
  findBestInkShift,
  maskBounds,
  splitAkshara,
  type AksharaSplit
} from './base_strokes';
import { evaluateDraft } from './evaluate';
import { inkLookup, rasterizeGlyph, type GlyphSource } from './glyph_raster';
import type { CanvasEnv } from './canvas_env';
import type { ProposedGesture } from './schemas';
import { buildSkeletonGraph, type GlyphMask, type SkeletonGraph } from './skeleton';
import { pathLength, resample } from './strokes';

/**
 * Conservative deterministic sign transfer for Expansions: once one consonant's expansion is
 * approved in a script (e.g. कृ built on क, or को built on क), extract the sign's strokes and
 * their order slot (before base, before headline, after all; plus optional full-headline
 * extension), slide them onto another consonant's leftover sign ink (ग → गृ, ग → गो), and only
 * accept when strict base, per-sign two-way ink match, and full-glyph `evaluateDraft` gates all
 * pass. Any ligature, reshaped base, broken headline, stretched arch, or borderline score returns
 * null so the caller falls back to the LLM Gesture Creator.
 */

type Pt = [number, number];
type Box = [number, number, number, number];

/** Conservative thresholds — biased toward falling back to the LLM on any borderline case. */
export const TRANSFER_THRESHOLDS = {
  /** Base glyph ink preserved inside both donor and target */
  baseMatch: 0.94,
  /** Every kept base stroke must sit at least this cleanly on target ink */
  baseStrokeFit: 0.95,
  /** Bidirectional polyline overlap to recognize a donor stroke as an exact base stroke */
  donorStrokeOverlap: 0.88,
  /** Moved donor sign ink landing on target's leftover sign ink (forward match) */
  signForwardFit: 0.94,
  /** Share of target's leftover sign ink covered by all placed donor sign components */
  signReverseCoverage: 0.92,
  /** Strict full-glyph `evaluateDraft` gates (tighter than the LLM's 0.92 / 0.08 / 0.10) */
  finalCoverage: 0.95,
  finalMaxOffInk: 0.03,
  finalMaxRetrace: 0.05
} as const;

const SPACING = 2;
const MIN_COMPONENT_PIXELS = 20;

const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const round1 = (v: number) => Math.round(v * 10) / 10;

export type SignSplit = AksharaSplit;

/**
 * Split an akṣara into its base and trailing sign(s), keeping nukta with its consonant and
 * preserving conjunct bases (e.g. क्षा → क्ष + ा). Returns null for bare letters, bare conjuncts,
 * digits, or lone marks.
 */
export const splitSignText = splitAkshara;

export type TransferGestureInput = GlyphSource & {
  id: number;
  uuid: string;
  script_id: number;
  gestures: Gesture[];
};

type SignSlot = 'before_base' | 'before_headline' | 'after_all';

type DonorSignStroke = {
  slot: SignSlot;
  orderInSlot: number;
  points: Pt[];
};

type SignComponent = {
  /** Canvas-unit ink points of this sign piece on the donor glyph */
  ink: Pt[];
  /** Centroid of this component in donor canvas coordinates */
  centroid: Pt;
  /** Sign strokes belonging to this connected ink component */
  strokes: DonorSignStroke[];
};

export type SignTemplate = {
  donorText: string;
  donorBaseText: string;
  sign: string;
  /** The donor pair's font: a template is only applied to gestures in the same font */
  donorFontFamily: string;
  donorFontSize: number;
  donorBaseCenter: Pt;
  /** Donor extended a full-width top horizontal headline stroke */
  extendsHeadline: boolean;
  /** Donor placed at least one sign stroke before the base's headline stroke */
  hasPreHeadlineSign: boolean;
  components: SignComponent[];
  strokeCount: number;
};

export type TransferOutcome =
  | {
      ok: true;
      proposal: ProposedGesture;
      donorText: string;
      baseText: string;
      baseMatch: number;
      signForwardFit: number;
      signReverseCoverage: number;
      coverage: number;
      retraced: number;
      maxOffInk: number;
    }
  | { ok: false; reason: string };

const sortedStrokes = (gestures: readonly Gesture[]) =>
  [...gestures].sort((a, b) => a.index - b.index).filter((g) => g.points.length >= 2);

const cleanStroke = (pts: readonly Pt[]): Pt[] =>
  pathLength(pts) < 10
    ? pts.map(([x, y]): Pt => [round1(x), round1(y)])
    : resample(pts, SPACING).map(([x, y]): Pt => [round1(x), round1(y)]);

const median = (values: readonly number[]) => {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

function strokeBounds(pts: readonly Pt[]): Box {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

function transformBox(box: Box, scale: number, shift: Pt): Box {
  return [
    box[0] * scale + shift[0],
    box[1] * scale + shift[1],
    box[2] * scale + shift[0],
    box[3] * scale + shift[1]
  ];
}

function nearestDist(p: Pt, pts: readonly Pt[]): number {
  let best = Infinity;
  for (const q of pts) {
    const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

/** Share of polyline `a` lying within `tol` of polyline `b`. */
function oneWayOverlap(a: readonly Pt[], b: readonly Pt[], tol: number): number {
  const sa = resample(a, 3);
  const sb = resample(b, 3);
  if (sa.length === 0 || sb.length === 0) return 0;
  return sa.filter((p) => nearestDist(p, sb) <= tol).length / sa.length;
}

/** True when `a` and `b` run in roughly the same start→end direction (not reversed). */
function sameDirection(a: readonly Pt[], b: readonly Pt[]): boolean {
  const same = dist(a[0]!, b[0]!) + dist(a.at(-1)!, b.at(-1)!);
  const rev = dist(a[0]!, b.at(-1)!) + dist(a.at(-1)!, b[0]!);
  return same <= rev + 6;
}

/** True when `pts` is a flat, monotonic horizontal bar (no backtracking). */
function isHorizontalBar(pts: readonly Pt[]): boolean {
  const len = pathLength(pts);
  if (len < 18) return false;
  const [x0, y0, x1, y1] = strokeBounds(pts);
  return y1 - y0 <= Math.max(10, len * 0.16) && x1 - x0 >= len * 0.75;
}

/** True when `pts` is a flat horizontal bar near the top of `glyphBox`. */
function isTopHorizontalStroke(pts: readonly Pt[], glyphBox: Box): boolean {
  if (!isHorizontalBar(pts)) return false;
  const [x0, , x1] = strokeBounds(pts);
  const [gx0, gy0, gx1, gy1] = glyphBox;
  const yMed = median(pts.map((p) => p[1]));
  const glyphHeight = Math.max(1, gy1 - gy0);
  return yMed <= gy0 + Math.max(24, glyphHeight * 0.28) && x1 >= gx0 && x0 <= gx1;
}

/** True when a top horizontal stroke spans most of the glyph's width (not a broken/partial bar). */
function isFullWidthHeadline(pts: readonly Pt[], glyphBox: Box): boolean {
  if (!isTopHorizontalStroke(pts, glyphBox)) return false;
  const [x0, , x1] = strokeBounds(pts);
  return (x1 - x0) / Math.max(1, glyphBox[2] - glyphBox[0]) >= 0.65;
}

type HeadlineBand = { x0: number; x1: number; y: number; halfHeight: number };

/**
 * Subtract a scaled+shifted mask (dilated by `dilatePx` raster pixels) and an optional horizontal
 * headline band from `targetMask`.
 */
function subtractBaseAndHeadline(input: {
  targetMask: GlyphMask;
  baseMask: GlyphMask;
  scale: number;
  shift: Pt;
  dilatePx: number;
  headlineBand?: HeadlineBand;
}): GlyphMask {
  const { targetMask, baseMask, scale, shift, dilatePx, headlineBand } = input;
  const { width, height, scale: rScale } = targetMask;

  const placedBase = new Uint8Array(width * height);
  const [tx, ty] = shift;
  for (let by = 0; by < baseMask.height; by++) {
    for (let bx = 0; bx < baseMask.width; bx++) {
      if (!baseMask.data[by * baseMask.width + bx]) continue;
      const px = Math.round(((bx / baseMask.scale) * scale + tx) * rScale);
      const py = Math.round(((by / baseMask.scale) * scale + ty) * rScale);
      if (px >= 0 && py >= 0 && px < width && py < height) placedBase[py * width + px] = 1;
    }
  }
  const grownBase = dilateMask({ data: placedBase, width, height, scale: rScale }, dilatePx);
  const out = new Uint8Array(targetMask.data);
  for (let i = 0; i < out.length; i++) if (grownBase[i]) out[i] = 0;
  if (headlineBand) {
    const px0 = Math.max(0, Math.floor((headlineBand.x0 - 2) * rScale));
    const px1 = Math.min(width - 1, Math.ceil((headlineBand.x1 + 2) * rScale));
    const py0 = Math.max(0, Math.floor((headlineBand.y - headlineBand.halfHeight) * rScale));
    const py1 = Math.min(
      height - 1,
      Math.ceil((headlineBand.y + headlineBand.halfHeight) * rScale)
    );
    for (let y = py0; y <= py1; y++) {
      for (let x = px0; x <= px1; x++) out[y * width + x] = 0;
    }
  }
  return { data: out, width, height, scale: rScale };
}

type ConnectedBlob = { pixels: number[]; ink: Pt[]; centroid: Pt };

/** Flood-fill one 4-connected blob starting at `start`. */
function floodBlob(
  mask: GlyphMask,
  visited: Uint8Array,
  queue: Int32Array,
  start: number
): ConnectedBlob | null {
  const { data, width, height, scale } = mask;
  let head = 0,
    tail = 0;
  queue[tail++] = start;
  visited[start] = 1;
  const pixels: number[] = [];
  let sx = 0,
    sy = 0;
  const tryPush = (idx: number) => {
    if (data[idx] && !visited[idx]) {
      visited[idx] = 1;
      queue[tail++] = idx;
    }
  };
  while (head < tail) {
    const idx = queue[head++]!;
    pixels.push(idx);
    const x = idx % width;
    const y = (idx - x) / width;
    sx += x / scale;
    sy += y / scale;
    if (x > 0) tryPush(idx - 1);
    if (x + 1 < width) tryPush(idx + 1);
    if (y > 0) tryPush(idx - width);
    if (y + 1 < height) tryPush(idx + width);
  }
  if (pixels.length < MIN_COMPONENT_PIXELS) return null;

  const ink: Pt[] = [];
  for (const idx of pixels) {
    const x = idx % width;
    const y = (idx - x) / width;
    if ((x & 1) === 0 && (y & 1) === 0) ink.push([x / scale, y / scale]);
  }
  if (ink.length === 0) {
    for (const idx of pixels) {
      const x = idx % width;
      ink.push([x / scale, (idx - x) / width / scale]);
    }
  }
  return { pixels, ink, centroid: [sx / pixels.length, sy / pixels.length] };
}

/** 4-connected components of a binary mask, dropping tiny junction erosion specks. */
function connectedBlobs(mask: GlyphMask): ConnectedBlob[] {
  const visited = new Uint8Array(mask.data.length);
  const queue = new Int32Array(mask.data.length);
  const blobs: ConnectedBlob[] = [];
  for (let start = 0; start < mask.data.length; start++) {
    if (!mask.data[start] || visited[start]) continue;
    const blob = floodBlob(mask, visited, queue, start);
    if (blob) blobs.push(blob);
  }
  return blobs;
}

/** Build a clean mask containing only pixels from the kept (non-speck) blobs. */
function maskFromBlobs(base: GlyphMask, blobs: readonly ConnectedBlob[]): GlyphMask {
  const data = new Uint8Array(base.data.length);
  for (const blob of blobs) for (const idx of blob.pixels) data[idx] = 1;
  return { data, width: base.width, height: base.height, scale: base.scale };
}

type DonorRole =
  | { kind: 'base'; baseIdx: number }
  | { kind: 'extended_headline'; baseIdx: number }
  | { kind: 'sign' };

/** Match one donor stroke against unmatched base strokes (exact match or extended headline). */
function matchDonorStroke(input: {
  stroke: readonly Pt[];
  baseStrokes: readonly Pt[][];
  matchedBase: ReadonlySet<number>;
  movedBaseBox: Box;
  matchTol: number;
  strokeWidth: number;
}): DonorRole | 'reversed_base' {
  const { stroke, baseStrokes, matchedBase, movedBaseBox, matchTol, strokeWidth } = input;
  let bestRole: DonorRole = { kind: 'sign' };
  let bestScore = 0;

  for (let bi = 0; bi < baseStrokes.length; bi++) {
    if (matchedBase.has(bi)) continue;
    const bPts = baseStrokes[bi]!;
    const bInT = oneWayOverlap(bPts, stroke, matchTol);
    const tInB = oneWayOverlap(stroke, bPts, matchTol);
    if (
      bInT >= TRANSFER_THRESHOLDS.donorStrokeOverlap &&
      tInB >= TRANSFER_THRESHOLDS.donorStrokeOverlap
    ) {
      if (!sameDirection(bPts, stroke)) return 'reversed_base';
      const score = Math.min(bInT, tInB);
      if (score > bestScore) {
        bestScore = score;
        bestRole = { kind: 'base', baseIdx: bi };
      }
      continue;
    }
    // Extended full-width headline (Devanagari / Bengali). Top flags/arches (ो ौ ि ी) can raise
    // targetBox far above the headline, so check flatness + y-alignment against the base headline.
    const yDiff = Math.abs(median(bPts.map((p) => p[1])) - median(stroke.map((p) => p[1])));
    if (
      bInT >= TRANSFER_THRESHOLDS.donorStrokeOverlap &&
      isFullWidthHeadline(bPts, movedBaseBox) &&
      isHorizontalBar(stroke) &&
      pathLength(stroke) > pathLength(bPts) * 1.06 &&
      yDiff <= Math.max(6, strokeWidth * 0.55) &&
      sameDirection(bPts, stroke) &&
      bInT > bestScore
    ) {
      bestScore = bInT;
      bestRole = { kind: 'extended_headline', baseIdx: bi };
    }
  }
  return bestRole;
}

/** Map every donor sign stroke into its ordering slot while verifying base strokes stay monotonic. */
function assignDonorSignSlots(input: {
  roles: readonly DonorRole[];
  targetSaved: readonly Gesture[];
  headlineRoleIdx: number;
  firstBasePos: number;
  lastNonHeadlineBasePos: number;
  lastAnyBasePos: number;
}): { signStrokes: DonorSignStroke[]; hasPreHeadlineSign: boolean } | null {
  const {
    roles,
    targetSaved,
    headlineRoleIdx,
    firstBasePos,
    lastNonHeadlineBasePos,
    lastAnyBasePos
  } = input;
  const allowPreHeadline = headlineRoleIdx !== -1 && headlineRoleIdx === lastAnyBasePos;
  let prevBaseIdx = -1;
  const signStrokes: DonorSignStroke[] = [];
  const slotCounters = { before_base: 0, before_headline: 0, after_all: 0 };

  for (let i = 0; i < roles.length; i++) {
    const role = roles[i]!;
    if (role.kind !== 'sign') {
      if (role.baseIdx < prevBaseIdx) return null;
      prevBaseIdx = role.baseIdx;
      continue;
    }
    let slot: SignSlot;
    if (i < firstBasePos) slot = 'before_base';
    else if (allowPreHeadline && i > lastNonHeadlineBasePos && i < headlineRoleIdx)
      slot = 'before_headline';
    else if (i > lastAnyBasePos) slot = 'after_all';
    else return null; // sign interleaved inside consonant body strokes

    signStrokes.push({
      slot,
      orderInSlot: slotCounters[slot]++,
      points: targetSaved[i]!.points
    });
  }
  if (signStrokes.length === 0) return null;
  return { signStrokes, hasPreHeadlineSign: slotCounters.before_headline > 0 };
}

/** Classify every donor stroke into base / extended_headline / slotted sign strokes. */
function classifyDonorStrokes(input: {
  targetSaved: readonly Gesture[];
  baseStrokes: readonly Pt[][];
  movedBaseBox: Box;
  strokeWidth: number;
}): {
  signStrokes: DonorSignStroke[];
  extendedHeadlineStroke: Pt[] | null;
  hasPreHeadlineSign: boolean;
} | null {
  const { targetSaved, baseStrokes, movedBaseBox, strokeWidth } = input;
  const matchTol = Math.max(6, strokeWidth * 0.75);
  const roles: DonorRole[] = [];
  const matchedBase = new Set<number>();
  let extendedHeadlineIdx = -1;
  let extendedHeadlineStroke: Pt[] | null = null;

  for (const tStroke of targetSaved) {
    const role = matchDonorStroke({
      stroke: tStroke.points,
      baseStrokes,
      matchedBase,
      movedBaseBox,
      matchTol,
      strokeWidth
    });
    if (role === 'reversed_base') return null;
    if (role.kind === 'base') matchedBase.add(role.baseIdx);
    else if (role.kind === 'extended_headline') {
      if (extendedHeadlineIdx !== -1) return null;
      matchedBase.add(role.baseIdx);
      extendedHeadlineIdx = roles.length;
      extendedHeadlineStroke = tStroke.points;
    }
    roles.push(role);
  }
  if (matchedBase.size !== baseStrokes.length) return null;

  const topHorizRoles = roles.flatMap((r, i) =>
    r.kind === 'base' && isTopHorizontalStroke(baseStrokes[r.baseIdx]!, movedBaseBox) ? [i] : []
  );
  const headlineRoleIdx =
    extendedHeadlineIdx !== -1
      ? extendedHeadlineIdx
      : topHorizRoles.length === 1
        ? topHorizRoles[0]!
        : -1;
  const firstBasePos = roles.findIndex((r) => r.kind !== 'sign');
  if (firstBasePos === -1) return null;
  const lastNonHeadlineBasePos = roles.reduce(
    (last, r, i) => (r.kind !== 'sign' && i !== headlineRoleIdx ? i : last),
    -1
  );
  const lastAnyBasePos = roles.reduce((last, r, i) => (r.kind !== 'sign' ? i : last), -1);
  // Headline-aware placement assumes the headline is the final base stroke (standard order);
  // bail out if the donor draws its headline before body strokes so we never reorder a base.
  if (extendedHeadlineIdx !== -1 && extendedHeadlineIdx !== lastAnyBasePos) return null;

  const slotted = assignDonorSignSlots({
    roles,
    targetSaved,
    headlineRoleIdx,
    firstBasePos,
    lastNonHeadlineBasePos,
    lastAnyBasePos
  });
  return slotted ? { ...slotted, extendedHeadlineStroke } : null;
}

/** Group donor sign strokes with the connected ink blobs they cover. */
function groupSignComponents(
  blobs: readonly ConnectedBlob[],
  signStrokes: readonly DonorSignStroke[],
  strokeWidth: number
): SignComponent[] | null {
  if (blobs.length === 0) return null;
  const parent = blobs.map((_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x]!)));
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  const blobTol = Math.max(5, strokeWidth * 0.65);
  const strokeToBlob: number[] = [];
  const claimed = new Set<number>();

  for (const s of signStrokes) {
    const sampled = resample(s.points, 3);
    const touched: number[] = [];
    for (let bi = 0; bi < blobs.length; bi++) {
      if (sampled.some((p) => nearestDist(p, blobs[bi]!.ink) <= blobTol)) touched.push(bi);
    }
    if (touched.length === 0) return null;
    for (let k = 1; k < touched.length; k++) union(touched[0]!, touched[k]!);
    touched.forEach((bi) => claimed.add(bi));
    strokeToBlob.push(touched[0]!);
  }
  if (claimed.size !== blobs.length) return null;

  const grouped = new Map<number, { ink: Pt[]; strokes: DonorSignStroke[] }>();
  for (let bi = 0; bi < blobs.length; bi++) {
    const root = find(bi);
    const entry = grouped.get(root) ?? { ink: [], strokes: [] };
    entry.ink.push(...blobs[bi]!.ink);
    grouped.set(root, entry);
  }
  signStrokes.forEach((s, i) => grouped.get(find(strokeToBlob[i]!))!.strokes.push(s));

  return [...grouped.values()].map(({ ink, strokes }) => {
    let sx = 0,
      sy = 0;
    for (const [x, y] of ink) {
      sx += x;
      sy += y;
    }
    return { ink, centroid: [sx / ink.length, sy / ink.length], strokes };
  });
}

/**
 * Extract a reusable `SignTemplate` from an approved `(donorBase, donorTarget)` pair.
 * Returns null if the donor is a ligature, splits/reorders base strokes, or has ambiguous ink.
 */
export function extractSignTemplate(input: {
  donorBase: TransferGestureInput;
  donorBaseMask: GlyphMask;
  donorTarget: TransferGestureInput;
  donorTargetMask: GlyphMask;
  donorTargetGraph: SkeletonGraph;
}): SignTemplate | null {
  const { donorBase, donorBaseMask, donorTarget, donorTargetMask, donorTargetGraph } = input;
  const split = splitSignText(donorTarget.text);
  if (!split || split.base !== donorBase.text.normalize('NFC')) return null;
  // sizes compare by font_size, which only holds within one font
  if (donorBase.font_family !== donorTarget.font_family) return null;

  const baseSaved = sortedStrokes(donorBase.gestures);
  const targetSaved = sortedStrokes(donorTarget.gestures);
  if (baseSaved.length === 0 || targetSaved.length <= baseSaved.length) return null;

  const baseAlign = alignBaseStrokes({
    baseMask: donorBaseMask,
    baseFontSize: donorBase.font_size,
    baseStrokes: baseSaved.map((g) => g.points),
    mask: donorTargetMask,
    fontSize: donorTarget.font_size
  });
  if (!baseAlign || baseAlign.match < TRANSFER_THRESHOLDS.baseMatch) return null;

  const baseBox = maskBounds(donorBaseMask);
  if (!baseBox) return null;
  const movedBaseBox = transformBox(baseBox, baseAlign.scale, baseAlign.shift);

  const classified = classifyDonorStrokes({
    targetSaved,
    baseStrokes: baseAlign.strokes,
    movedBaseBox,
    strokeWidth: donorTargetGraph.strokeWidth
  });
  if (!classified) return null;

  const headlineBand: HeadlineBand | undefined = classified.extendedHeadlineStroke
    ? (() => {
        const [hx0, , hx1] = strokeBounds(classified.extendedHeadlineStroke);
        return {
          x0: hx0,
          x1: hx1,
          y: median(classified.extendedHeadlineStroke.map((p) => p[1])),
          halfHeight: Math.max(4, donorTargetGraph.strokeWidth * 0.65)
        };
      })()
    : undefined;

  const donorSignMask = subtractBaseAndHeadline({
    targetMask: donorTargetMask,
    baseMask: donorBaseMask,
    scale: baseAlign.scale,
    shift: baseAlign.shift,
    dilatePx: Math.ceil(2.5 * donorTargetMask.scale),
    headlineBand
  });
  const components = groupSignComponents(
    connectedBlobs(donorSignMask),
    classified.signStrokes,
    donorTargetGraph.strokeWidth
  );
  if (!components) return null;

  return {
    donorText: donorTarget.text,
    donorBaseText: donorBase.text,
    sign: split.sign,
    donorFontFamily: donorTarget.font_family,
    donorFontSize: donorTarget.font_size,
    donorBaseCenter: [
      (movedBaseBox[0] + movedBaseBox[2]) / 2,
      (movedBaseBox[1] + movedBaseBox[3]) / 2
    ],
    extendsHeadline: classified.extendedHeadlineStroke !== null,
    hasPreHeadlineSign: classified.hasPreHeadlineSign,
    components,
    strokeCount: classified.signStrokes.length
  };
}

/** True when every x across `[x0, x1]` has ink within `bandR` raster pixels of `yLine`. */
function hasContinuousHeadlineInk(
  mask: GlyphMask,
  x0: number,
  x1: number,
  yLine: number,
  strokeWidth: number
): boolean {
  const bandR = Math.ceil(Math.max(4, strokeWidth * 0.45) * mask.scale);
  const cy = Math.round(yLine * mask.scale);
  for (let x = x0; x <= x1; x += 2) {
    const px = Math.round(x * mask.scale);
    if (px < 0 || px >= mask.width) return false;
    let hit = false;
    for (let dy = -bandR; dy <= bandR; dy++) {
      const py = cy + dy;
      if (py >= 0 && py < mask.height && mask.data[py * mask.width + px]) {
        hit = true;
        break;
      }
    }
    if (!hit) return false;
  }
  return true;
}

/** Walk `dir` (-1 or +1) from `startX` along `yLine` up to `maxReach` while staying on ink. */
function reachHeadlineTip(
  startX: number,
  yLine: number,
  dir: -1 | 1,
  maxReach: number,
  onStrictInk: (p: Pt) => boolean
): number {
  let x = startX;
  for (let step = 1; step <= maxReach && onStrictInk([startX + dir * step, yLine]); step += 1) {
    x = startX + dir * step;
  }
  return x;
}

/**
 * Build a single continuous horizontal headline stroke from `targetGraph` along `yRef`.
 * Returns null if the headline has any gap (broken/partial headline) or does not extend cleanly.
 */
function buildExtendedHeadline(input: {
  targetMask: GlyphMask;
  targetGraph: SkeletonGraph;
  movedBaseHeadline: readonly Pt[];
  onStrictInk: (p: Pt) => boolean;
}): { points: Pt[]; x0: number; x1: number; y: number } | null {
  const { targetMask, targetGraph, movedBaseHeadline, onStrictInk } = input;
  const sw = targetGraph.strokeWidth;
  const yRef = median(movedBaseHeadline.map((p) => p[1]));
  const [bx0, , bx1] = strokeBounds(movedBaseHeadline);
  const leftToRight = movedBaseHeadline[0]![0] <= movedBaseHeadline.at(-1)![0];

  const yTol = Math.max(7, sw * 0.65);
  const headlinePts = targetGraph.edges
    .filter((edge) => !edge.closed && edge.points.every((p) => Math.abs(p[1] - yRef) <= yTol))
    .flatMap((edge) => edge.points);
  if (headlinePts.length < 2) return null;

  const [hMinX, , hMaxX] = strokeBounds(headlinePts);
  const yLine = round1(median(headlinePts.map((p) => p[1])));
  if (hMinX > bx0 + 8 || hMaxX < bx1 - 8 || hMaxX - hMinX < (bx1 - bx0) * 1.04) return null;
  if (!hasContinuousHeadlineInk(targetMask, hMinX, hMaxX, yLine, sw)) return null;

  const maxReach = sw * 0.7;
  const inset = Math.min(2, sw * 0.12);
  const xLeft = round1(reachHeadlineTip(hMinX, yLine, -1, maxReach, onStrictInk) + inset);
  const xRight = round1(reachHeadlineTip(hMaxX, yLine, 1, maxReach, onStrictInk) - inset);
  if (xRight <= xLeft + 10) return null;

  const ends: Pt[] = leftToRight
    ? [
        [xLeft, yLine],
        [xRight, yLine]
      ]
    : [
        [xRight, yLine],
        [xLeft, yLine]
      ];
  return { points: cleanStroke(ends), x0: xLeft, x1: xRight, y: yLine };
}

/** Erase a placed component's ink points (grown by `radiusPx`) from `mask`. */
function erasePlacedInk(mask: GlyphMask, ink: readonly Pt[], radiusPx: number) {
  const { data, width, height, scale } = mask;
  for (const [x, y] of ink) {
    const cx = Math.round(x * scale);
    const cy = Math.round(y * scale);
    for (let dy = -radiusPx; dy <= radiusPx; dy++) {
      const py = cy + dy;
      if (py < 0 || py >= height) continue;
      for (let dx = -radiusPx; dx <= radiusPx; dx++) {
        const px = cx + dx;
        if (px >= 0 && px < width) data[py * width + px] = 0;
      }
    }
  }
}

const countMaskPixels = (mask: GlyphMask) => {
  let n = 0;
  for (let i = 0; i < mask.data.length; i++) if (mask.data[i]) n++;
  return n;
};

/** Resolve target base's headline index and build the extended headline when the donor extends one. */
function resolveTargetHeadline(input: {
  template: SignTemplate;
  baseStrokes: readonly Pt[][];
  movedBaseBox: Box;
  targetMask: GlyphMask;
  targetGraph: SkeletonGraph;
}):
  | {
      ok: true;
      headlineIdx: number;
      extended: { points: Pt[]; x0: number; x1: number; y: number } | null;
    }
  | { ok: false; reason: string } {
  const { template, baseStrokes, movedBaseBox, targetMask, targetGraph } = input;
  const topHoriz = baseStrokes.flatMap((pts, i) =>
    isTopHorizontalStroke(pts, movedBaseBox) ? [i] : []
  );
  if (!template.extendsHeadline) {
    if (!template.hasPreHeadlineSign) return { ok: true, headlineIdx: -1, extended: null };
    if (topHoriz.length !== 1) return { ok: false, reason: 'target_headline_ambiguous' };
    const headlineIdx = topHoriz[0]!;
    if (headlineIdx !== baseStrokes.length - 1) {
      return { ok: false, reason: 'target_headline_not_last' };
    }
    return { ok: true, headlineIdx, extended: null };
  }
  if (topHoriz.length !== 1)
    return { ok: false, reason: `target_headline_count:${topHoriz.length}` };
  const headlineIdx = topHoriz[0]!;
  if (headlineIdx !== baseStrokes.length - 1) {
    return { ok: false, reason: 'target_headline_not_last' };
  }
  if (!isFullWidthHeadline(baseStrokes[headlineIdx]!, movedBaseBox)) {
    return { ok: false, reason: 'target_partial_headline' };
  }
  const extended = buildExtendedHeadline({
    targetMask,
    targetGraph,
    movedBaseHeadline: baseStrokes[headlineIdx]!,
    onStrictInk: inkLookup(targetMask, 0.5)
  });
  return extended
    ? { ok: true, headlineIdx, extended }
    : { ok: false, reason: 'headline_extension_failed' };
}

/** Place every donor sign component onto `cleanSignMask` with bidirectional forward/reverse gates. */
function placeSignComponents(input: {
  template: SignTemplate;
  cleanSignMask: GlyphMask;
  targetFontSize: number;
  movedBaseBox: Box;
}):
  | {
      ok: true;
      strokes: DonorSignStroke[];
      minForwardFit: number;
      reverseCoverage: number;
    }
  | { ok: false; reason: string } {
  const { template, cleanSignMask, targetFontSize, movedBaseBox } = input;
  const totalSignPixels = countMaskPixels(cleanSignMask);
  if (totalSignPixels === 0) return { ok: false, reason: 'no_target_sign_ink' };

  const unclaimed: GlyphMask = {
    data: new Uint8Array(cleanSignMask.data),
    width: cleanSignMask.width,
    height: cleanSignMask.height,
    scale: cleanSignMask.scale
  };
  const signScale = targetFontSize / template.donorFontSize;
  const targetBaseCenter: Pt = [
    (movedBaseBox[0] + movedBaseBox[2]) / 2,
    (movedBaseBox[1] + movedBaseBox[3]) / 2
  ];
  const preferShift: Pt = [
    targetBaseCenter[0] - template.donorBaseCenter[0] * signScale,
    targetBaseCenter[1] - template.donorBaseCenter[1] * signScale
  ];

  const ordered = [...template.components].sort((a, b) => b.ink.length - a.ink.length);
  const strokes: DonorSignStroke[] = [];
  let minForwardFit = 1;

  for (const comp of ordered) {
    const scaledInk = comp.ink.map(([x, y]): Pt => [x * signScale, y * signScale]);
    const grown = dilateMask(unclaimed, unclaimed.scale);
    const best = findBestInkShift(scaledInk, unclaimed, grown, preferShift);
    if (!best || best.score < TRANSFER_THRESHOLDS.signForwardFit) {
      return {
        ok: false,
        reason: `sign_forward_fit_low:${best ? Math.round(best.score * 100) / 100 : 0}`
      };
    }
    minForwardFit = Math.min(minForwardFit, best.score);
    erasePlacedInk(
      unclaimed,
      scaledInk.map(([x, y]): Pt => [x + best.tx, y + best.ty]),
      Math.ceil(3.5 * unclaimed.scale)
    );
    for (const s of comp.strokes) {
      const cleaned = cleanStroke(
        s.points.map(([x, y]): Pt => [x * signScale + best.tx, y * signScale + best.ty])
      );
      if (
        cleaned.some(([x, y]) => x < 0 || y < 0 || x > CANVAS_DIMS.width || y > CANVAS_DIMS.height)
      ) {
        return { ok: false, reason: 'sign_out_of_bounds' };
      }
      strokes.push({ slot: s.slot, orderInSlot: s.orderInSlot, points: cleaned });
    }
  }

  const reverseCoverage = (totalSignPixels - countMaskPixels(unclaimed)) / totalSignPixels;
  if (reverseCoverage < TRANSFER_THRESHOLDS.signReverseCoverage) {
    return {
      ok: false,
      reason: `sign_reverse_coverage_low:${Math.round(reverseCoverage * 100) / 100}`
    };
  }
  return { ok: true, strokes, minForwardFit, reverseCoverage };
}

/** Splice base body, optional headline, and slotted sign strokes into final writing order. */
function assembleFinalStrokes(input: {
  baseStrokes: readonly Pt[][];
  headlineIdx: number;
  extendedHeadline: Pt[] | null;
  signStrokes: readonly DonorSignStroke[];
}): Pt[][] {
  const { baseStrokes, headlineIdx, extendedHeadline, signStrokes } = input;
  const bySlot = (slot: SignSlot) =>
    signStrokes
      .filter((s) => s.slot === slot)
      .sort((a, b) => a.orderInSlot - b.orderInSlot)
      .map((s) => s.points);

  const baseBody: Pt[][] = [];
  let headlinePts: Pt[] | null = null;
  baseStrokes.forEach((pts, i) => {
    if (i === headlineIdx) headlinePts = extendedHeadline ?? cleanStroke(pts);
    else baseBody.push(cleanStroke(pts));
  });
  return [
    ...bySlot('before_base'),
    ...baseBody,
    ...bySlot('before_headline'),
    ...(headlinePts ? [headlinePts] : []),
    ...bySlot('after_all')
  ];
}

/** Package final strokes into a ProposedGesture using the base's pace, width, and easing. */
function buildTransferProposal(input: {
  target: TransferGestureInput;
  targetBase: TransferGestureInput;
  template: SignTemplate;
  baseSaved: readonly Gesture[];
  finalStrokes: readonly Pt[][];
  signStrokeCount: number;
  extendedHeadline: boolean;
}): ProposedGesture {
  const {
    target,
    targetBase,
    template,
    baseSaved,
    finalStrokes,
    signStrokeCount,
    extendedHeadline
  } = input;
  const pace = baseSaved[0]!.duration || 600;
  const width = baseSaved[0]!.width || DEFAULTS.GESTURE_BRUSH_WIDTH;
  const anim_fn = baseSaved[0]!.anim_fn ?? DEFAULTS.GESTURE_ANIMATION_FUNCTION;
  // `duration` is already a pace (ms per 200 canvas units); the player scales by length on render.
  const gestures: Gesture[] = finalStrokes.map((points, index) => ({
    index,
    width,
    color: DEFAULTS.GESTURE_BRUSH_COLOR,
    duration: pace,
    anim_fn,
    simulate_pressure: DEFAULTS.GESTURE_SIMULATE_PRESSURE,
    points: [...points]
  }));
  return {
    gesture_id: target.id,
    uuid: target.uuid,
    text: target.text,
    script_id: target.script_id,
    font_family: target.font_family,
    font_size: target.font_size,
    text_center_offset: [...target.text_center_offset],
    gestures,
    summary: `Transferred ${template.sign} from ${template.donorText} onto ${targetBase.text} (${baseSaved.length} base${extendedHeadline ? ', extended headline' : ''} + ${signStrokeCount} sign strokes · 0 LLM calls).`
  };
}

/**
 * Attempt a strictly gated deterministic transfer of `template` onto `target` built on `targetBase`.
 * Returns `{ ok: false, reason }` whenever any gate fails so the caller falls back to the LLM.
 */
export function applySignTemplate(input: {
  template: SignTemplate;
  targetBase: TransferGestureInput;
  targetBaseMask: GlyphMask;
  target: TransferGestureInput;
  targetMask: GlyphMask;
  targetGraph: SkeletonGraph;
}): TransferOutcome {
  const { template, targetBase, targetBaseMask, target, targetMask, targetGraph } = input;
  const split = splitSignText(target.text);
  if (!split || split.base !== targetBase.text.normalize('NFC') || split.sign !== template.sign) {
    return { ok: false, reason: 'sign_mismatch' };
  }
  // base and sign strokes scale by font_size ratios, which only hold within one font
  if (
    targetBase.font_family !== target.font_family ||
    template.donorFontFamily !== target.font_family
  ) {
    return { ok: false, reason: 'font_mismatch' };
  }
  const baseSaved = sortedStrokes(targetBase.gestures);
  if (baseSaved.length === 0) return { ok: false, reason: 'base_empty' };

  const baseAlign = alignBaseStrokes({
    baseMask: targetBaseMask,
    baseFontSize: targetBase.font_size,
    baseStrokes: baseSaved.map((g) => g.points),
    mask: targetMask,
    fontSize: target.font_size
  });
  if (!baseAlign || baseAlign.match < TRANSFER_THRESHOLDS.baseMatch) {
    return { ok: false, reason: `base_match_low:${baseAlign?.match ?? 0}` };
  }
  const baseBox = maskBounds(targetBaseMask);
  if (!baseBox) return { ok: false, reason: 'base_empty_mask' };
  const movedBaseBox = transformBox(baseBox, baseAlign.scale, baseAlign.shift);

  const headline = resolveTargetHeadline({
    template,
    baseStrokes: baseAlign.strokes,
    movedBaseBox,
    targetMask,
    targetGraph
  });
  if (!headline.ok) return headline;

  const badStroke = baseAlign.fit.findIndex(
    (fit, i) =>
      !(i === headline.headlineIdx && headline.extended) && fit < TRANSFER_THRESHOLDS.baseStrokeFit
  );
  if (badStroke !== -1) {
    return {
      ok: false,
      reason: `base_stroke_fit_low:${badStroke + 1}:${baseAlign.fit[badStroke]}`
    };
  }

  const headlineBand: HeadlineBand | undefined = headline.extended
    ? {
        x0: headline.extended.x0,
        x1: headline.extended.x1,
        y: headline.extended.y,
        halfHeight: Math.max(4, targetGraph.strokeWidth * 0.65)
      }
    : undefined;
  const rawSignMask = subtractBaseAndHeadline({
    targetMask,
    baseMask: targetBaseMask,
    scale: baseAlign.scale,
    shift: baseAlign.shift,
    dilatePx: Math.ceil(2.5 * targetMask.scale),
    headlineBand
  });
  const targetBlobs = connectedBlobs(rawSignMask);
  if (targetBlobs.length === 0) return { ok: false, reason: 'no_target_sign_ink' };

  const placed = placeSignComponents({
    template,
    cleanSignMask: maskFromBlobs(rawSignMask, targetBlobs),
    targetFontSize: target.font_size,
    movedBaseBox
  });
  if (!placed.ok) return placed;

  const finalStrokes = assembleFinalStrokes({
    baseStrokes: baseAlign.strokes,
    headlineIdx: headline.headlineIdx,
    extendedHeadline: headline.extended?.points ?? null,
    signStrokes: placed.strokes
  });
  const graded = gradeTransferredStrokes(targetGraph, targetMask, finalStrokes);
  if (!graded.ok) return graded;

  return {
    ok: true,
    proposal: buildTransferProposal({
      target,
      targetBase,
      template,
      baseSaved,
      finalStrokes,
      signStrokeCount: placed.strokes.length,
      extendedHeadline: headline.extended !== null
    }),
    donorText: template.donorText,
    baseText: targetBase.text,
    baseMatch: baseAlign.match,
    signForwardFit: Math.round(placed.minForwardFit * 100) / 100,
    signReverseCoverage: Math.round(placed.reverseCoverage * 100) / 100,
    coverage: graded.coverage,
    retraced: graded.retraced,
    maxOffInk: graded.maxOffInk
  };
}

/** Strict Gate 3 check on the full, unmodified target glyph. */
function gradeTransferredStrokes(
  targetGraph: SkeletonGraph,
  targetMask: GlyphMask,
  finalStrokes: Pt[][]
):
  | { ok: true; coverage: number; retraced: number; maxOffInk: number }
  | { ok: false; reason: string } {
  const evaluation = evaluateDraft({
    graph: targetGraph,
    strokes: finalStrokes,
    onInk: inkLookup(targetMask, 2)
  });
  const maxOffInk = Math.max(0, ...evaluation.perStroke.map((s) => s.off_ink));
  if (
    !evaluation.ok ||
    evaluation.coverage < TRANSFER_THRESHOLDS.finalCoverage ||
    maxOffInk > TRANSFER_THRESHOLDS.finalMaxOffInk ||
    evaluation.retraced > TRANSFER_THRESHOLDS.finalMaxRetrace ||
    evaluation.missed_dots.length > 0
  ) {
    return {
      ok: false,
      reason: `eval_failed:cov=${evaluation.coverage},off=${maxOffInk},ret=${evaluation.retraced},dots=${evaluation.missed_dots.length}`
    };
  }
  return { ok: true, coverage: evaluation.coverage, retraced: evaluation.retraced, maxOffInk };
}

/**
 * End-to-end helper: rasterize masks, extract the donor template, and try transferring it onto
 * `target` using `targetBase`.
 */
export async function transferSignBetweenGestures(input: {
  env: CanvasEnv;
  donorBase: TransferGestureInput;
  donorTarget: TransferGestureInput;
  targetBase: TransferGestureInput;
  target: TransferGestureInput;
}): Promise<TransferOutcome> {
  const { env, donorBase, donorTarget, targetBase, target } = input;
  const [donorBaseMask, donorTargetMask, targetBaseMask, targetMask] = await Promise.all([
    rasterizeGlyph(donorBase, env),
    rasterizeGlyph(donorTarget, env),
    rasterizeGlyph(targetBase, env),
    rasterizeGlyph(target, env)
  ]);
  const template = extractSignTemplate({
    donorBase,
    donorBaseMask,
    donorTarget,
    donorTargetMask,
    donorTargetGraph: buildSkeletonGraph(donorTargetMask)
  });
  if (!template) return { ok: false, reason: 'donor_not_extractable' };

  return applySignTemplate({
    template,
    targetBase,
    targetBaseMask,
    target,
    targetMask,
    targetGraph: buildSkeletonGraph(targetMask)
  });
}
