/**
 * Layout of a printable stroke-order sheet: a grid of gesture cells under a title, in "sheet
 * units" (an A4-wide page 800 units across). Pure, so the preview, the PNG and the PDF pages
 * (and the tests) all place cells the same way.
 */

type Pt = readonly [number, number];

export const SHEET_WIDTH = 800;
/** A4 portrait at the sheet's width (210 × 297 mm) */
export const PAGE_HEIGHT = Math.round((SHEET_WIDTH * 297) / 210);
export const SHEET_MARGIN = 44;
export const TITLE_HEIGHT = 72;
export const CAPTION_HEIGHT = 36;
/** Room kept at the bottom of a PDF page for its page number */
export const FOOTER_HEIGHT = 22;
export const GAP_X = 16;
export const GAP_Y = 18;

export const COLUMN_CHOICES = [3, 4, 5] as const;
export type SheetColumns = (typeof COLUMN_CHOICES)[number];

export type SheetGrid = {
  columns: number;
  /** Side of a (square) cell */
  cell: number;
  /** A cell plus its caption */
  rowHeight: number;
  rows: number;
};

export function sheetGrid(count: number, columns: number): SheetGrid {
  const cols = Math.max(1, Math.floor(columns));
  const cell = (SHEET_WIDTH - 2 * SHEET_MARGIN - (cols - 1) * GAP_X) / cols;
  return {
    columns: cols,
    cell,
    rowHeight: cell + CAPTION_HEIGHT,
    rows: Math.ceil(Math.max(0, count) / cols)
  };
}

/** Height of `rows` rows stacked with gaps between them. */
export const rowsHeight = (grid: SheetGrid, rows: number) =>
  rows <= 0 ? 0 : rows * grid.rowHeight + (rows - 1) * GAP_Y;

/** Height of the whole sheet as one image: title and every row, within the margins. */
export const fullSheetHeight = (grid: SheetGrid) =>
  SHEET_MARGIN * 2 + TITLE_HEIGHT + rowsHeight(grid, grid.rows);

/** Top-left of the cell in grid slot `slot` (row-major), with the first row at `top`. */
export function cellOrigin(grid: SheetGrid, slot: number, top: number) {
  const row = Math.floor(slot / grid.columns);
  const col = slot % grid.columns;
  return {
    x: SHEET_MARGIN + col * (grid.cell + GAP_X),
    y: top + row * (grid.rowHeight + GAP_Y)
  };
}

/** Rows `[start, end)` on one page; the first page also carries the title. */
export type PageRows = { start: number; end: number; withTitle: boolean };

/** How many rows fit in `space` units, never fewer than one (a lone row is cut, not dropped). */
const rowsThatFit = (grid: SheetGrid, space: number) =>
  Math.max(1, Math.floor((space + GAP_Y) / (grid.rowHeight + GAP_Y)));

/**
 * Splits the rows over A4 pages: whole rows only (a cell is never cut across pages), the title
 * on the first page, and room for the page number at the bottom. An empty sheet is one page.
 */
export function paginateRows(grid: SheetGrid, pageHeight = PAGE_HEIGHT): PageRows[] {
  const content = pageHeight - 2 * SHEET_MARGIN - FOOTER_HEIGHT;
  const pages: PageRows[] = [];
  let start = 0;
  do {
    const withTitle = pages.length === 0;
    const end = Math.min(
      grid.rows,
      start + rowsThatFit(grid, content - (withTitle ? TITLE_HEIGHT : 0))
    );
    pages.push({ start, end, withTitle });
    start = end;
  } while (start < grid.rows);
  return pages;
}

/** The square of the 400×400 gesture canvas each cell shows. */
export type CanvasView = { x0: number; y0: number; side: number };

export const FULL_VIEW: CanvasView = { x0: 0, y0: 0, side: 400 };

/**
 * One square view, shared by every cell so all akṣaras keep the same scale, around the points of
 * all their strokes with `pad` units to spare, at least `minSide` across and within the canvas:
 * the glyph sits mid-canvas with much empty room around it, which a printed cell needn't keep.
 */
export function fitView(
  strokes: Iterable<readonly Pt[]>,
  { pad = 30, minSide = 180, canvas = 400 } = {}
): CanvasView {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const pts of strokes) {
    for (const [x, y] of pts) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  if (x1 < x0) return { x0: 0, y0: 0, side: canvas };
  const side = Math.min(canvas, Math.max(minSide, x1 - x0 + 2 * pad, y1 - y0 + 2 * pad));
  const start = (lo: number, hi: number) =>
    Math.min(canvas - side, Math.max(0, (lo + hi) / 2 - side / 2));
  return { x0: start(x0, x1), y0: start(y0, y1), side };
}

const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function polylineLength(pts: readonly Pt[]) {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += dist(pts[i - 1]!, pts[i]!);
  return total;
}

/** A stroke this short (canvas units) is drawn as a dot (a bindu, a nukta). */
export const DOT_LENGTH = 8;

/**
 * Arrowheads every `every` units along a stroke and one at its end, each pointing along the
 * stroke (angle in radians) as measured over the last `lookBack` units, so dense, smoothed
 * centerlines don't make the arrows wobble. After the draft editor's `arrowsAlong`.
 */
export function arrowsAlong(
  pts: readonly Pt[],
  every = 70,
  lookBack = 8
): { at: Pt; angle: number }[] {
  if (pts.length < 2) return [];
  const cumulative = [0];
  for (let i = 1; i < pts.length; i++)
    cumulative.push(cumulative[i - 1]! + dist(pts[i - 1]!, pts[i]!));
  const total = cumulative.at(-1)!;
  const angleAt = (i: number) => {
    let j = i;
    while (j > 0 && cumulative[i]! - cumulative[j]! < lookBack) j--;
    const a = pts[j]!;
    const b = pts[i]!;
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  };
  const out: { at: Pt; angle: number }[] = [];
  let next = every;
  for (let i = 1; i < pts.length; i++) {
    // keep mid-stroke arrows clear of the one at the end
    if (cumulative[i]! > total - every * 0.4) break;
    if (cumulative[i]! >= next) {
      out.push({ at: pts[i]!, angle: angleAt(i) });
      next = cumulative[i]! + every;
    }
  }
  if (total > 0) out.push({ at: pts.at(-1)!, angle: angleAt(pts.length - 1) });
  return out;
}

/** `<script>-<category>-strokes.<ext>`, kept to file-name-safe characters (Unicode letters stay). */
export function sheetFileName(script: string, category: string, ext: 'png' | 'pdf') {
  const slug = (s: string) =>
    s
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '');
  return [slug(script), slug(category), 'strokes'].filter(Boolean).join('-') + `.${ext}`;
}
