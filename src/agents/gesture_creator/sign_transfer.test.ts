import { describe, expect, it } from 'vitest';
import { DEFAULTS } from '~/components/pages/gesture_add_edit/gesture_add_edit_state';
import {
  DEFAULT_BATCH_PROMPT,
  isSignTransferToolCallId,
  signTransferToolCallId
} from '~/agents/batch';
import { canTrySignTransfer } from '~/agents/server/sign_transfer';
import type { Gesture } from '~/tools/stroke_data/types';
import { alignBaseStrokes } from './base_strokes';
import { inkClearance, inkLookup, rasterizeGlyph } from './glyph_raster';
import { serverCanvasEnv } from './server_canvas.server';
import { buildSkeletonGraph } from './skeleton';
import { buildStroke, resample } from './strokes';
import {
  extractSignTemplate,
  splitSignText,
  transferSignBetweenGestures,
  type TransferGestureInput
} from './sign_transfer';

type Pt = [number, number];

let nextId = 1;
const makeGlyph = (
  text: string,
  font_family: string,
  font_size: number,
  gestures: Gesture[] = []
): TransferGestureInput => {
  const id = nextId++;
  return {
    id,
    uuid: `00000000-0000-0000-0000-${String(id).padStart(12, '0')}`,
    text,
    script_id: 1,
    font_family,
    font_size,
    text_center_offset: [0, 0],
    gestures
  };
};

const toGestures = (strokes: Pt[][]): Gesture[] =>
  strokes.map((points, index) => ({
    index,
    width: DEFAULTS.GESTURE_BRUSH_WIDTH,
    color: DEFAULTS.GESTURE_BRUSH_COLOR,
    duration: 600,
    anim_fn: 'linear',
    simulate_pressure: false,
    points
  }));

/** Trace a glyph's skeleton edges, merging continuous top horizontal bars into one headline. */
async function traceFromSkeleton(
  text: string,
  font_family: string,
  font_size: number,
  withHeadline = false
): Promise<TransferGestureInput> {
  const g = makeGlyph(text, font_family, font_size);
  const mask = await rasterizeGlyph(g, serverCanvasEnv);
  const graph = buildSkeletonGraph(mask);
  const onStrictInk = inkLookup(mask, 0.5);
  const clearance = inkClearance(mask);
  const [, gy0, , gy1] = graph.box;
  const topBandY = gy0 + Math.max(22, (gy1 - gy0) * 0.22);
  const headlineEdges = withHeadline
    ? graph.edges.filter(
        (e) =>
          !e.closed &&
          e.points.every((p) => p[1] <= topBandY) &&
          Math.max(...e.points.map((p) => p[1])) - Math.min(...e.points.map((p) => p[1])) <= 8
      )
    : [];
  const headlineSet = new Set(headlineEdges.map((e) => e.id));

  const strokes: Pt[][] = [];
  for (const edge of graph.edges) {
    if (headlineSet.has(edge.id)) continue;
    strokes.push(
      buildStroke(
        { path: [edge.from, edge.closed ? `${edge.id}:cw` : edge.id, edge.to] },
        graph,
        onStrictInk,
        clearance
      ).points
    );
  }
  if (headlineEdges.length > 0) {
    const pts = headlineEdges.flatMap((e) => e.points);
    const minX = Math.min(...pts.map((p) => p[0]));
    const maxX = Math.max(...pts.map((p) => p[0]));
    const y = pts.map((p) => p[1]).sort((a, b) => a - b)[Math.floor(pts.length / 2)]!;
    let gapped = false;
    for (let x = minX; x <= maxX; x += 2) {
      if (!onStrictInk([x, y])) {
        gapped = true;
        break;
      }
    }
    if (!gapped && maxX - minX > 15) {
      strokes.push(
        resample(
          [
            [Math.round(minX * 10) / 10, Math.round(y * 10) / 10],
            [Math.round(maxX * 10) / 10, Math.round(y * 10) / 10]
          ],
          2
        )
      );
    } else {
      for (const e of headlineEdges) {
        strokes.push(
          buildStroke({ path: [e.from, e.id, e.to] }, graph, onStrictInk, clearance).points
        );
      }
    }
  }
  for (const d of [...graph.dots].sort((a, b) => a.y - b.y)) {
    strokes.push(buildStroke({ dot: [d.x, d.y] }, graph, onStrictInk, clearance).points);
  }
  g.gestures = toGestures(strokes);
  return g;
}

/** Build a realistic donor expansion on top of `base` (aligned base strokes + sign strokes). */
async function buildDonorOnBase(
  base: TransferGestureInput,
  text: string,
  fontSize: number,
  withHeadline = false
): Promise<TransferGestureInput> {
  const donor = makeGlyph(text, base.font_family, fontSize);
  const [baseMask, donorMask] = await Promise.all([
    rasterizeGlyph(base, serverCanvasEnv),
    rasterizeGlyph(donor, serverCanvasEnv)
  ]);
  const graph = buildSkeletonGraph(donorMask);
  const aligned = alignBaseStrokes({
    baseMask,
    baseFontSize: base.font_size,
    baseStrokes: base.gestures.map((g) => g.points),
    mask: donorMask,
    fontSize
  })!;
  const onStrictInk = inkLookup(donorMask, 0.5);
  const clearance = inkClearance(donorMask);

  const baseStrokes = [...aligned.strokes];
  let headline: Pt[] | null = null;
  let hY = -1;
  if (withHeadline && baseStrokes.length > 0) {
    const last = baseStrokes.at(-1)!;
    const ys = last.map((p) => p[1]);
    const xs = last.map((p) => p[0]);
    if (Math.max(...ys) - Math.min(...ys) <= 8 && Math.max(...xs) - Math.min(...xs) >= 25) {
      headline = baseStrokes.pop()!;
      hY = ys[0]!;
      const topEdges = graph.edges.filter(
        (e) => !e.closed && e.points.every((p) => Math.abs(p[1] - hY) <= 8)
      );
      if (topEdges.length > 0) {
        const txs = topEdges.flatMap((e) => e.points.map((p) => p[0]));
        let minX = Math.min(...txs);
        let maxX = Math.max(...txs);
        // Extend cleanly to the ink tips of the headline bar
        while (onStrictInk([minX - 1, hY])) minX -= 1;
        while (onStrictInk([maxX + 1, hY])) maxX += 1;
        minX += 2;
        maxX -= 2;
        if (maxX - minX > Math.max(...xs) - Math.min(...xs) + 5) {
          headline = resample(
            [
              [Math.round(minX * 10) / 10, Math.round(hY * 10) / 10],
              [Math.round(maxX * 10) / 10, Math.round(hY * 10) / 10]
            ],
            2
          );
        }
      }
    }
  }

  const covered = (p: Pt) => {
    const all = headline ? [...baseStrokes, headline] : baseStrokes;
    return all.some((s) => s.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= 8));
  };

  const beforeBase: Pt[][] = [];
  const beforeHeadline: Pt[][] = [];
  const afterAll: Pt[][] = [];
  const baseMinX = Math.min(...baseStrokes.flatMap((s) => s.map((p) => p[0])));

  for (const edge of graph.edges) {
    const frac = edge.points.filter((p) => !covered(p)).length / Math.max(1, edge.points.length);
    if (frac < 0.45) continue;
    const pts = buildStroke(
      { path: [edge.from, edge.closed ? `${edge.id}:cw` : edge.id, edge.to] },
      graph,
      onStrictInk,
      clearance
    ).points;
    if (withHeadline && headline) {
      const avgY = pts.reduce((a, p) => a + p[1], 0) / pts.length;
      if (avgY < hY - 3) afterAll.push(pts);
      else beforeHeadline.push(pts);
    } else {
      const maxX = Math.max(...pts.map((p) => p[0]));
      if (maxX < baseMinX - 2) beforeBase.push(pts);
      else afterAll.push(pts);
    }
  }
  for (const d of [...graph.dots].sort((a, b) => a.y - b.y)) {
    if (!covered([d.x, d.y])) {
      afterAll.push(buildStroke({ dot: [d.x, d.y] }, graph, onStrictInk, clearance).points);
    }
  }

  donor.gestures = toGestures([
    ...beforeBase,
    ...baseStrokes,
    ...beforeHeadline,
    ...(headline ? [headline] : []),
    ...afterAll
  ]);
  return donor;
}

describe('splitSignText', () => {
  it('splits consonant + trailing signs while keeping nukta and conjuncts intact', () => {
    expect(splitSignText('का')).toEqual({ base: 'क', sign: 'ा' });
    expect(splitSignText('क्षा')).toEqual({ base: 'क्ष', sign: 'ा' });
    expect(splitSignText('क़ा')).toEqual({ base: 'क़', sign: 'ा' });
    expect(splitSignText('कों')).toEqual({ base: 'क', sign: 'ों' });
    // Composed and decomposed two-part Malayalam ോ normalize identically
    expect(splitSignText('കോ')).toEqual(splitSignText('ക\u0D47\u0D3E'));
  });

  it('returns null for bare letters, conjuncts, digits, and lone signs', () => {
    expect(splitSignText('क')).toBeNull();
    expect(splitSignText('क्ष')).toBeNull();
    expect(splitSignText('क़')).toBeNull();
    expect(splitSignText('३')).toBeNull();
    expect(splitSignText('ा')).toBeNull();
  });
});

describe('canTrySignTransfer', () => {
  it('only allows default-prompt, glyph-only, note-free, first-attempt runs for legacy batches', () => {
    const ok = {
      prompt: DEFAULT_BATCH_PROMPT,
      reference: 'none' as const,
      agentNotes: '',
      attempts: 1,
      chatId: null
    };
    expect(canTrySignTransfer(ok)).toBe(true);
    expect(canTrySignTransfer({ ...ok, prompt: 'Draw the headline first' })).toBe(false);
    expect(canTrySignTransfer({ ...ok, reference: 'saved' })).toBe(false);
    expect(canTrySignTransfer({ ...ok, agentNotes: '- Start at the top' })).toBe(false);
    expect(canTrySignTransfer({ ...ok, attempts: 2 })).toBe(false);
    expect(canTrySignTransfer({ ...ok, chatId: 'chat-1' })).toBe(false);
  });

  it('respects explicit reuseConfig toggle even with a custom prompt, while Reference=saved still disables transfer', () => {
    const customPrompt = {
      prompt: 'Prefer traditional curved loop',
      reference: 'none' as const,
      agentNotes: '',
      attempts: 1,
      chatId: null
    };
    expect(
      canTrySignTransfer({
        ...customPrompt,
        reuseConfig: { reuse_base: true, sign_transfer: true }
      })
    ).toBe(true);
    expect(
      canTrySignTransfer({
        ...customPrompt,
        reuseConfig: { reuse_base: true, sign_transfer: false }
      })
    ).toBe(false);
    expect(
      canTrySignTransfer({
        ...customPrompt,
        reference: 'saved',
        reuseConfig: { reuse_base: true, sign_transfer: true }
      })
    ).toBe(false);
  });

  it('recognizes explicit sign-transfer tool call ids and rejects regular or null ids', () => {
    expect(isSignTransferToolCallId(signTransferToolCallId(42))).toBe(true);
    expect(isSignTransferToolCallId('call_abc123')).toBe(false);
    expect(isSignTransferToolCallId(null)).toBe(false);
    expect(isSignTransferToolCallId(undefined)).toBe(false);
  });
});

describe('transferSignBetweenGestures', () => {
  it('transfers multi-part Devanagari ो (ा + extended headline + े) in exact slot order', async () => {
    const ka = await traceFromSkeleton('क', 'Noto_Sans_Devanagari', 15, true);
    const ko = await buildDonorOnBase(ka, 'को', 12, true);
    const ga = await traceFromSkeleton('ग', 'Noto_Sans_Devanagari', 15, true);
    const go = makeGlyph('गो', 'Noto_Sans_Devanagari', 12);

    const res = await transferSignBetweenGestures({
      env: serverCanvasEnv,
      donorBase: ka,
      donorTarget: ko,
      targetBase: ga,
      target: go
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.coverage).toBeGreaterThanOrEqual(0.95);
    expect(res.maxOffInk).toBeLessThanOrEqual(0.03);
    expect(res.retraced).toBeLessThanOrEqual(0.05);
    // H1: every stroke stores the base pace unchanged (the player scales by stroke length)
    expect(res.proposal.gestures.every((g) => g.duration === 600)).toBe(true);
    // Stroke order: base body → ा bar → extended full headline → े top flag
    const strokes = res.proposal.gestures;
    const headline = strokes.at(-2)!;
    const flag = strokes.at(-1)!;
    const bar = strokes.at(-3)!;
    // Headline is flat horizontal spanning full width, drawn before the top flag
    const hYs = headline.points.map((p) => p[1]);
    expect(Math.max(...hYs) - Math.min(...hYs)).toBeLessThanOrEqual(4);
    expect(flag.points.some((p) => p[1] < hYs[0]! - 20)).toBe(true);
    // ा bar sits below headline on the right
    expect(Math.max(...bar.points.map((p) => p[1]))).toBeGreaterThan(hYs[0]! + 60);
  });

  it('transfers identical repeated dots (visarga ः) without colliding onto one dot', async () => {
    const ka = await traceFromSkeleton('क', 'Noto_Sans_Devanagari', 12, true);
    const kah = await buildDonorOnBase(ka, 'कः', 12, true);
    const ga = await traceFromSkeleton('ग', 'Noto_Sans_Devanagari', 12, true);
    const gah = makeGlyph('गः', 'Noto_Sans_Devanagari', 12);

    const res = await transferSignBetweenGestures({
      env: serverCanvasEnv,
      donorBase: ka,
      donorTarget: kah,
      targetBase: ga,
      target: gah
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const topDot = res.proposal.gestures.at(-2)!.points[0]!;
    const botDot = res.proposal.gestures.at(-1)!.points[0]!;
    expect(botDot[1] - topDot[1]).toBeGreaterThan(25);
  });

  it('transfers Malayalam split circumfix ോ across different consonant widths (കോ → ഗോ)', async () => {
    const ka = await traceFromSkeleton('ക', 'Noto_Sans_Malayalam', 11, false);
    const ko = await buildDonorOnBase(ka, 'കോ', 11, false);
    const ga = await traceFromSkeleton('ഗ', 'Noto_Sans_Malayalam', 11, false);
    const go = makeGlyph('ഗോ', 'Noto_Sans_Malayalam', 11);

    const res = await transferSignBetweenGestures({
      env: serverCanvasEnv,
      donorBase: ka,
      donorTarget: ko,
      targetBase: ga,
      target: go
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // Left sign േ comes first (before base), right sign ാ comes last (after base)
    const firstMaxX = Math.max(...res.proposal.gestures[0]!.points.map((p) => p[0]));
    const lastMinX = Math.min(...res.proposal.gestures.at(-1)!.points.map((p) => p[0]));
    expect(lastMinX).toBeGreaterThan(firstMaxX + 40);
  });

  it('falls back safely on broken-headline consonants (था, क्षो)', async () => {
    const ka = await traceFromSkeleton('क', 'Noto_Sans_Devanagari', 12, true);
    const kaa = await buildDonorOnBase(ka, 'का', 12, true);
    const tha = await traceFromSkeleton('थ', 'Noto_Sans_Devanagari', 12, true);
    const thaa = makeGlyph('था', 'Noto_Sans_Devanagari', 12);

    const res = await transferSignBetweenGestures({
      env: serverCanvasEnv,
      donorBase: ka,
      donorTarget: kaa,
      targetBase: tha,
      target: thaa
    });

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('target_partial_headline');
  });

  it('rejects a pre-headline sign when target base has split headlines (H2) or headline-first order (H3)', async () => {
    const ka = await traceFromSkeleton('क', 'Noto_Sans_Devanagari', 12, true);
    const ku = await buildDonorOnBase(ka, 'कु', 12, true);
    const ga = await traceFromSkeleton('ग', 'Noto_Sans_Devanagari', 12, true);
    const gu = makeGlyph('गु', 'Noto_Sans_Devanagari', 12);

    // H2: split target base's single headline into two horizontal strokes
    const hl = ga.gestures.at(-1)!;
    const mid = Math.floor(hl.points.length / 2);
    const gaSplitHeadline: TransferGestureInput = {
      ...ga,
      gestures: [
        ...ga.gestures.slice(0, -1),
        { ...hl, points: hl.points.slice(0, mid + 1) },
        { ...hl, index: ga.gestures.length, points: hl.points.slice(mid) }
      ]
    };
    const resSplit = await transferSignBetweenGestures({
      env: serverCanvasEnv,
      donorBase: ka,
      donorTarget: ku,
      targetBase: gaSplitHeadline,
      target: gu
    });
    expect(resSplit.ok).toBe(false);
    if (!resSplit.ok) expect(resSplit.reason).toBe('target_headline_ambiguous');

    // H3: move target base's headline to stroke 0 (headline-first order)
    const gaHeadlineFirst: TransferGestureInput = {
      ...ga,
      gestures: [hl, ...ga.gestures.slice(0, -1)].map((g, index) => ({ ...g, index }))
    };
    const resFirst = await transferSignBetweenGestures({
      env: serverCanvasEnv,
      donorBase: ka,
      donorTarget: ku,
      targetBase: gaHeadlineFirst,
      target: gu
    });
    expect(resFirst.ok).toBe(false);
    if (!resFirst.ok) expect(resFirst.reason).toBe('target_headline_not_last');
  });

  it('falls back safely when a sign reshapes on a consonant (Devanagari रु) or base reshapes (Gujarati જી)', async () => {
    const ka = await traceFromSkeleton('क', 'Noto_Sans_Devanagari', 12, true);
    const ku = await buildDonorOnBase(ka, 'कु', 12, true);
    const ra = await traceFromSkeleton('र', 'Noto_Sans_Devanagari', 12, true);
    const ru = makeGlyph('रु', 'Noto_Sans_Devanagari', 12);

    const resRu = await transferSignBetweenGestures({
      env: serverCanvasEnv,
      donorBase: ka,
      donorTarget: ku,
      targetBase: ra,
      target: ru
    });
    expect(resRu.ok).toBe(false);
    if (!resRu.ok) expect(resRu.reason).toMatch(/^sign_/);

    const gKa = await traceFromSkeleton('ક', 'Noto_Sans_Gujarati', 15, false);
    const gKi = await buildDonorOnBase(gKa, 'કી', 15, false);
    const gJa = await traceFromSkeleton('જ', 'Noto_Sans_Gujarati', 15, false);
    const gJi = makeGlyph('જી', 'Noto_Sans_Gujarati', 15);

    const resJi = await transferSignBetweenGestures({
      env: serverCanvasEnv,
      donorBase: gKa,
      donorTarget: gKi,
      targetBase: gJa,
      target: gJi
    });
    expect(resJi.ok).toBe(false);
    if (!resJi.ok) expect(resJi.reason).toMatch(/^base_/);
  });

  it('falls back safely on Telugu talakaṭṭu replacement (కి) and wide Gujarati િ mismatch', async () => {
    const tKa = await traceFromSkeleton('క', 'Noto_Sans_Telugu', 14, false);
    // Build కి on top of క (keeping all base strokes of క) so extraction fails specifically
    // because Telugu ి replaces क's talakaṭṭu tick rather than missing base strokes.
    const tKi = await buildDonorOnBase(tKa, 'కి', 14, false);
    const [tKaMask, tKiMask] = await Promise.all([
      rasterizeGlyph(tKa, serverCanvasEnv),
      rasterizeGlyph(tKi, serverCanvasEnv)
    ]);
    expect(tKi.gestures.length).toBeGreaterThan(tKa.gestures.length);
    expect(
      extractSignTemplate({
        donorBase: tKa,
        donorBaseMask: tKaMask,
        donorTarget: tKi,
        donorTargetMask: tKiMask,
        donorTargetGraph: buildSkeletonGraph(tKiMask)
      })
    ).toBeNull();

    const gKa = await traceFromSkeleton('ક', 'Noto_Sans_Gujarati', 15, false);
    const gKi = await buildDonorOnBase(gKa, 'કિ', 15, false);
    const gGa = await traceFromSkeleton('ગ', 'Noto_Sans_Gujarati', 15, false);
    const gGi = makeGlyph('ગિ', 'Noto_Sans_Gujarati', 15);
    const resGi = await transferSignBetweenGestures({
      env: serverCanvasEnv,
      donorBase: gKa,
      donorTarget: gKi,
      targetBase: gGa,
      target: gGi
    });
    expect(resGi.ok).toBe(false);
    if (!resGi.ok) expect(resGi.reason).toMatch(/^sign_/);
  });

  it('rejects a donor that reversed a base stroke', async () => {
    const ka = await traceFromSkeleton('क', 'Noto_Sans_Devanagari', 12, true);
    const ke = await buildDonorOnBase(ka, 'के', 12, true);
    // Reverse stroke 0 in the donor
    ke.gestures[0] = { ...ke.gestures[0]!, points: [...ke.gestures[0]!.points].reverse() };
    const [kaMask, keMask] = await Promise.all([
      rasterizeGlyph(ka, serverCanvasEnv),
      rasterizeGlyph(ke, serverCanvasEnv)
    ]);
    expect(
      extractSignTemplate({
        donorBase: ka,
        donorBaseMask: kaMask,
        donorTarget: ke,
        donorTargetMask: keMask,
        donorTargetGraph: buildSkeletonGraph(keMask)
      })
    ).toBeNull();
  });
});
