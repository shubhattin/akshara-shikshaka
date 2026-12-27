import type { QueryClient } from '@tanstack/react-query';
import { createClientOnlyFn } from '@tanstack/react-start';
import { placeBadges, strokeHeading } from '~/tools/stroke_data/badge_layout';
import { browserCanvasEnv } from '~/agents/gesture_creator/browser_canvas';
import { strokeColor } from '~/agents/gesture_creator/draft_plan';
import {
  glyphInkBox,
  rasterizeGlyph,
  type GlyphSource
} from '~/agents/gesture_creator/glyph_raster';
import { renderGlyphBackground } from '~/agents/gesture_creator/render_images';
import { loadGestureFont } from '~/state/font_list';
import { parseFontFamily } from '~/state/font_scripts';
import { getStrokeRender } from '~/tools/stroke_data/stroke_render';
import { CANVAS_DIMS, type Gesture } from '~/tools/stroke_data/types';
import {
  arrowsAlong,
  CAPTION_HEIGHT,
  cellOrigin,
  DOT_LENGTH,
  fitView,
  fullSheetHeight,
  PAGE_HEIGHT,
  paginateRows,
  polylineLength,
  SHEET_MARGIN,
  SHEET_WIDTH,
  sheetGrid,
  TITLE_HEIGHT,
  type CanvasView,
  type PageRows,
  type SheetGrid
} from './sheet_layout';

/**
 * Draws the stroke-order sheet on a 2D canvas, the one renderer behind the dialog's preview, the
 * PNG and each PDF page. Each cell is the draft editor's coloured view rebuilt from the saved
 * gesture: the glyph as a light grey guide, every stroke in its own colour along its smoothed
 * centerline, arrows along it and a numbered badge at its start. Browser only (canvas, fonts).
 */

type Pt = readonly [number, number];

export type SheetStroke = { points: Pt[]; dot: boolean };

export type SheetCell = {
  id: number;
  text: string;
  /** The gesture's font (loaded), for the caption */
  fontFamily: string | null;
  strokes: SheetStroke[];
  /** The glyph guide on the 400×400 canvas, or null when it can't be drawn */
  glyph: CanvasImageSource | null;
  /** Where the glyph's ink is, [x0, y0, x1, y1] on the canvas, to keep it inside the view */
  inkBox: readonly [number, number, number, number] | null;
};

export type SheetOptions = {
  columns: number;
  numbers: boolean;
  arrows: boolean;
  glyph: boolean;
  strokeCount: boolean;
};

export type SheetText = { title: string; subtitle: string };

const INK = '#18181b';
const MUTED = '#71717a';
const RULE = '#e4e4e7';
const CELL_BORDER = '#d4d4d8';
const UI_FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

/** A dot stroke's radius, in canvas units for a full cell (times `k`) */
const DOT_R = 9;

/** Saved strokes in writing order, as drawn: the smoothed centerline the stroke was built on. */
export function sheetStrokes(gestures: readonly Gesture[]): SheetStroke[] {
  return [...gestures]
    .sort((a, b) => a.index - b.index)
    .filter((g) => g.points.length > 0)
    .map((g) => {
      const spine = getStrokeRender(g).spine;
      const points: Pt[] = spine.length >= 2 ? spine : g.points;
      return { points, dot: polylineLength(points) < DOT_LENGTH };
    });
}

const center = (pts: readonly Pt[]): Pt => {
  const n = pts.length || 1;
  return [pts.reduce((s, p) => s + p[0], 0) / n, pts.reduce((s, p) => s + p[1], 0) / n];
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function tracePolyline(ctx: CanvasRenderingContext2D, pts: readonly Pt[]) {
  ctx.beginPath();
  ctx.moveTo(pts[0]![0], pts[0]![1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]![0], pts[i]![1]);
}

/**
 * Marks are sized in canvas units for a full 400-unit cell; a zoomed-in view shrinks them by
 * `k`, though less than the zoom, so they grow a little with the strokes but never crowd them.
 */
const markScale = (view: CanvasView) => Math.sqrt(view.side / CANVAS_DIMS.width);

function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: SheetStroke,
  color: string,
  arrows: boolean,
  k: number
) {
  if (stroke.dot) {
    const [x, y] = center(stroke.points);
    ctx.beginPath();
    ctx.arc(x, y, DOT_R * k, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    return;
  }
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  tracePolyline(ctx, stroke.points);
  ctx.globalAlpha = 0.2;
  ctx.lineWidth = 16 * k;
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.lineWidth = 4.5 * k;
  ctx.stroke();
  if (!arrows) return;
  for (const { at, angle } of arrowsAlong(stroke.points)) {
    ctx.save();
    ctx.translate(at[0], at[1]);
    ctx.rotate(angle);
    ctx.scale(1.7 * k, 1.7 * k);
    ctx.beginPath();
    ctx.moveTo(6, 0);
    ctx.lineTo(-5, -5);
    ctx.lineTo(-5, 5);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    ctx.restore();
  }
}

/** Where a stroke's number wants to sit: its start, or beside a dot so the dot stays visible. */
function badgeAnchor(stroke: SheetStroke, view: CanvasView, k: number): Pt {
  if (!stroke.dot) return stroke.points[0]!;
  const [x, y] = center(stroke.points);
  const r = 16 * k;
  return [
    clamp(x - 20 * k, view.x0 + r, view.x0 + view.side - r),
    clamp(y - 20 * k, view.y0 + r, view.y0 + view.side - r)
  ];
}

/** Badge radius with its white ring, in canvas units for a full cell (times `k`) */
const BADGE_R = 15;

/** Every stroke's number, moved apart where two would overlap (`placeBadges`). */
export function sheetBadges(strokes: readonly SheetStroke[], view: CanvasView, k: number) {
  const anchors = strokes.map((stroke) => ({
    at: badgeAnchor(stroke, view, k),
    heading: stroke.dot ? null : strokeHeading(stroke.points),
    path: stroke.dot ? undefined : stroke.points
  }));
  const placed = placeBadges(anchors, {
    r: BADGE_R * k,
    gap: 2 * k,
    bounds: [view.x0, view.y0, view.x0 + view.side, view.y0 + view.side],
    // no number covers a dot, its own or another stroke's
    obstacles: strokes.flatMap((stroke) =>
      stroke.dot ? [{ at: center(stroke.points), r: DOT_R * k }] : []
    )
  });
  // a leader runs to where the stroke is: a dot's centre, else its start
  return placed.map((badge, i) => ({
    ...badge,
    from: strokes[i]!.dot ? center(strokes[i]!.points) : anchors[i]!.at
  }));
}

/** A thin line from a number moved clear of its stroke back to where the stroke starts. */
function drawLeader(ctx: CanvasRenderingContext2D, from: Pt, to: Pt, color: string, k: number) {
  ctx.beginPath();
  ctx.moveTo(from[0], from[1]);
  ctx.lineTo(to[0], to[1]);
  ctx.lineCap = 'round';
  ctx.lineWidth = 2 * k;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(from[0], from[1], 3.5 * k, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

function drawBadge(ctx: CanvasRenderingContext2D, at: Pt, n: number, color: string, k: number) {
  ctx.beginPath();
  ctx.arc(at[0], at[1], 14 * k, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 2 * k;
  ctx.strokeStyle = '#fff';
  ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.font = `700 ${(n > 9 ? 13 : 16) * k}px ${UI_FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(n), at[0], at[1] + 0.5);
}

/** One gesture: the `view` square of its 400×400 canvas, scaled into a `size` square at (x, y). */
function drawCellCanvas(
  ctx: CanvasRenderingContext2D,
  cell: SheetCell,
  x: number,
  y: number,
  size: number,
  options: SheetOptions,
  view: CanvasView
) {
  const radius = Math.min(10, size * 0.06);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, size, size, radius);
  ctx.fillStyle = '#fff';
  ctx.fill();
  ctx.clip();
  ctx.translate(x, y);
  ctx.scale(size / view.side, size / view.side);
  ctx.translate(-view.x0, -view.y0);
  const k = markScale(view);
  if (options.glyph && cell.glyph)
    ctx.drawImage(cell.glyph, 0, 0, CANVAS_DIMS.width, CANVAS_DIMS.height);
  cell.strokes.forEach((stroke, i) => drawStroke(ctx, stroke, strokeColor(i), options.arrows, k));
  // numbers last, so a later stroke never covers an earlier number; apart, so none covers another
  if (options.numbers) {
    const badges = sheetBadges(cell.strokes, view, k);
    badges.forEach((badge, i) => {
      if (badge.leader) drawLeader(ctx, badge.from, badge.at, strokeColor(i), k);
    });
    badges.forEach((badge, i) => drawBadge(ctx, badge.at, i + 1, strokeColor(i), k));
  }
  ctx.restore();

  ctx.beginPath();
  ctx.roundRect(x + 0.5, y + 0.5, size - 1, size - 1, radius);
  ctx.lineWidth = 1;
  ctx.strokeStyle = CELL_BORDER;
  ctx.stroke();
}

function drawCaption(
  ctx: CanvasRenderingContext2D,
  cell: SheetCell,
  x: number,
  y: number,
  size: number,
  options: SheetOptions
) {
  const fonts = cell.fontFamily ? `${cell.fontFamily}, ${UI_FONT}` : UI_FONT;
  const main = `22px ${fonts}`;
  const extra = options.strokeCount
    ? `  ·  ${cell.strokes.length} stroke${cell.strokes.length === 1 ? '' : 's'}`
    : '';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = main;
  const textW = ctx.measureText(cell.text).width;
  ctx.font = `13px ${UI_FONT}`;
  const extraW = extra ? ctx.measureText(extra).width : 0;
  const start = x + (size - Math.min(size, textW + extraW)) / 2;
  const mid = y + size + CAPTION_HEIGHT / 2 + 1;
  ctx.fillStyle = INK;
  ctx.font = main;
  ctx.fillText(cell.text, start, mid, size);
  if (extra) {
    ctx.fillStyle = MUTED;
    ctx.font = `13px ${UI_FONT}`;
    ctx.fillText(extra, start + textW, mid + 1, Math.max(0, size - textW));
  }
}

function drawTitle(ctx: CanvasRenderingContext2D, text: SheetText, fonts: string) {
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = INK;
  ctx.font = `700 26px ${fonts}`;
  ctx.fillText(text.title, SHEET_MARGIN, SHEET_MARGIN + 26, SHEET_WIDTH - 2 * SHEET_MARGIN);
  ctx.fillStyle = MUTED;
  ctx.font = `14px ${fonts}`;
  ctx.fillText(text.subtitle, SHEET_MARGIN, SHEET_MARGIN + 50, SHEET_WIDTH - 2 * SHEET_MARGIN);
  ctx.fillStyle = RULE;
  ctx.fillRect(SHEET_MARGIN, SHEET_MARGIN + 62, SHEET_WIDTH - 2 * SHEET_MARGIN, 1);
}

/** What a cell's view must show: its strokes, and its glyph when drawn. */
function framedPoints(cell: SheetCell, options: SheetOptions): Pt[][] {
  const out = cell.strokes.map((s) => s.points);
  if (options.glyph && cell.glyph && cell.inkBox) {
    const [x0, y0, x1, y1] = cell.inkBox;
    out.push([
      [x0, y0],
      [x1, y1]
    ]);
  }
  return out;
}

export type SheetPage = {
  rows: PageRows;
  /** Height of the drawn area: the full sheet, or an A4 page */
  height: number;
  /** e.g. "2 / 3", bottom right */
  footer?: string;
};

/** Draws one page (or the whole sheet) in sheet units; scale the context first for resolution. */
export function drawSheet(
  ctx: CanvasRenderingContext2D,
  cells: readonly SheetCell[],
  grid: SheetGrid,
  options: SheetOptions,
  text: SheetText,
  page: SheetPage
) {
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, SHEET_WIDTH, page.height);
  const families = [...new Set(cells.map((c) => c.fontFamily).filter(Boolean))];
  const titleFonts = [UI_FONT, ...families].join(', ');
  if (page.rows.withTitle) drawTitle(ctx, text, titleFonts);
  const top = SHEET_MARGIN + (page.rows.withTitle ? TITLE_HEIGHT : 0);
  // from every cell, not just this page's, so each PDF page keeps the same scale
  const view = fitView(cells.flatMap((c) => framedPoints(c, options)));
  const first = page.rows.start * grid.columns;
  const last = Math.min(cells.length, page.rows.end * grid.columns);
  for (let slot = first; slot < last; slot++) {
    const cell = cells[slot]!;
    const { x, y } = cellOrigin(grid, slot - first, top);
    drawCellCanvas(ctx, cell, x, y, grid.cell, options, view);
    drawCaption(ctx, cell, x, y, grid.cell, options);
  }
  if (page.footer) {
    ctx.fillStyle = MUTED;
    ctx.font = `12px ${UI_FONT}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(page.footer, SHEET_WIDTH - SHEET_MARGIN, page.height - SHEET_MARGIN + 4);
  }
}

/** Largest canvas side and area browsers reliably allocate (Safari caps the area at ~16.7 MP). */
const MAX_SIDE = 16_000;
const MAX_AREA = 16_000_000;

/** `wanted` pixels per sheet unit, lowered if the canvas would be too large to allocate. */
export function safeScale(height: number, wanted: number) {
  const byArea = Math.sqrt(MAX_AREA / (SHEET_WIDTH * Math.max(1, height)));
  return Math.min(wanted, byArea, MAX_SIDE / Math.max(SHEET_WIDTH, height));
}

/** A canvas of `height` sheet units at `scale` pixels per unit, drawn by `draw` in sheet units. */
export function renderSheetCanvas(
  height: number,
  scale: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
  target: HTMLCanvasElement = document.createElement('canvas')
) {
  const s = safeScale(height, scale);
  target.width = Math.round(SHEET_WIDTH * s);
  target.height = Math.round(height * s);
  const ctx = target.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is not available');
  ctx.setTransform(s, 0, 0, s, 0, 0);
  draw(ctx);
  return target;
}

/** The whole sheet as one image (preview and PNG). */
export function renderFullSheet(
  cells: readonly SheetCell[],
  options: SheetOptions,
  text: SheetText,
  scale: number,
  target?: HTMLCanvasElement
) {
  const grid = sheetGrid(cells.length, options.columns);
  const height = fullSheetHeight(grid);
  return renderSheetCanvas(
    height,
    scale,
    (ctx) =>
      drawSheet(ctx, cells, grid, options, text, {
        rows: { start: 0, end: grid.rows, withTitle: true },
        height
      }),
    target
  );
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadSheetPng(
  cells: readonly SheetCell[],
  options: SheetOptions,
  text: SheetText,
  fileName: string
) {
  const canvas = renderFullSheet(cells, options, text, 2);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Could not encode the PNG');
  downloadBlob(blob, fileName);
}

/** Pixels per sheet unit of a PDF page image: 2000 px across A4, about 240 dpi. */
const PDF_SCALE = 2.5;
const A4_MM = { width: 210, height: 297 } as const;

/** Client-only so the server build leaves jsPDF (and html2canvas, canvg) out. */
const importJsPdf = createClientOnlyFn(() => import('jspdf'));

/** A4 portrait pages, each an image of its whole rows; jsPDF is loaded only now. */
export async function downloadSheetPdf(
  cells: readonly SheetCell[],
  options: SheetOptions,
  text: SheetText,
  fileName: string
) {
  const { jsPDF } = await importJsPdf();
  const grid = sheetGrid(cells.length, options.columns);
  const pages = paginateRows(grid);
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
  pdf.setProperties({ title: text.title });
  const canvas = document.createElement('canvas');
  for (const [i, rows] of pages.entries()) {
    if (i > 0) pdf.addPage('a4', 'portrait');
    renderSheetCanvas(
      PAGE_HEIGHT,
      PDF_SCALE,
      (ctx) =>
        drawSheet(ctx, cells, grid, options, text, {
          rows,
          height: PAGE_HEIGHT,
          footer: pages.length > 1 ? `${i + 1} / ${pages.length}` : undefined
        }),
      canvas
    );
    pdf.addImage(canvas, 'PNG', 0, 0, A4_MM.width, A4_MM.height, undefined, 'FAST');
    // let the dialog breathe between pages of a long sheet
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  pdf.save(fileName);
}

function loadImage(src: string) {
  const img = new Image();
  img.src = src;
  return img.decode().then(() => img);
}

/**
 * The glyph guide of a gesture, rendered like the editor (same key as `useGlyphBackgroundQuery`,
 * so a glyph the cards already drew comes from the cache), as a drawable image.
 */
async function glyphImage(queryClient: QueryClient, glyph: GlyphSource) {
  const source: GlyphSource = {
    text: glyph.text,
    font_family: glyph.font_family,
    font_size: glyph.font_size,
    text_center_offset: glyph.text_center_offset
  };
  const url = await queryClient.fetchQuery({
    queryKey: ['agent_glyph_background', source, 'guide'],
    queryFn: async () =>
      renderGlyphBackground(
        browserCanvasEnv,
        await rasterizeGlyph(source, browserCanvasEnv),
        'guide'
      ),
    staleTime: Infinity,
    retry: false
  });
  return loadImage(url);
}

/** A saved gesture made ready to draw: its strokes, its glyph image and its caption font. */
export async function prepareSheetCell(
  queryClient: QueryClient,
  row: GlyphSource & { id: number; gestures: Gesture[] }
): Promise<SheetCell> {
  const font = parseFontFamily(row.font_family);
  const [glyph, inkBox, fontLoaded] = await Promise.all([
    glyphImage(queryClient, row).catch(() => null),
    glyphInkBox(row, browserCanvasEnv).catch(() => null),
    font
      ? loadGestureFont(font).then(
          () => true,
          () => false
        )
      : Promise.resolve(false)
  ]);
  return {
    id: row.id,
    text: row.text,
    fontFamily: fontLoaded ? row.font_family : null,
    strokes: sheetStrokes(row.gestures),
    glyph,
    inkBox
  };
}
