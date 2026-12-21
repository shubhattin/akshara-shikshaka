import { describe, expect, it } from 'vitest';
import {
  arrowsAlong,
  cellOrigin,
  fitView,
  FOOTER_HEIGHT,
  fullSheetHeight,
  GAP_X,
  GAP_Y,
  PAGE_HEIGHT,
  paginateRows,
  rowsHeight,
  SHEET_MARGIN,
  SHEET_WIDTH,
  sheetFileName,
  sheetGrid,
  TITLE_HEIGHT
} from './sheet_layout';

describe('sheetGrid', () => {
  it('fills the width between the margins', () => {
    for (const columns of [3, 4, 5]) {
      const grid = sheetGrid(10, columns);
      const used = columns * grid.cell + (columns - 1) * GAP_X;
      expect(used).toBeCloseTo(SHEET_WIDTH - 2 * SHEET_MARGIN);
      expect(grid.rows).toBe(Math.ceil(10 / columns));
    }
  });

  it('has no rows for no gestures', () => {
    expect(sheetGrid(0, 4).rows).toBe(0);
    expect(rowsHeight(sheetGrid(0, 4), 0)).toBe(0);
  });

  it('places cells row-major', () => {
    const grid = sheetGrid(8, 4);
    expect(cellOrigin(grid, 0, 100)).toEqual({ x: SHEET_MARGIN, y: 100 });
    expect(cellOrigin(grid, 5, 100)).toEqual({
      x: SHEET_MARGIN + grid.cell + GAP_X,
      y: 100 + grid.rowHeight + GAP_Y
    });
  });

  it('sizes the one-image sheet to title and rows', () => {
    const grid = sheetGrid(9, 3);
    expect(fullSheetHeight(grid)).toBeCloseTo(
      2 * SHEET_MARGIN + TITLE_HEIGHT + 3 * grid.rowHeight + 2 * GAP_Y
    );
  });
});

describe('paginateRows', () => {
  const content = PAGE_HEIGHT - 2 * SHEET_MARGIN - FOOTER_HEIGHT;

  it('covers every row once, in order, title on the first page only', () => {
    for (const columns of [3, 4, 5]) {
      for (const count of [1, 7, 30, 101]) {
        const grid = sheetGrid(count, columns);
        const pages = paginateRows(grid);
        expect(pages[0]!.start).toBe(0);
        expect(pages.at(-1)!.end).toBe(grid.rows);
        for (let i = 1; i < pages.length; i++) expect(pages[i]!.start).toBe(pages[i - 1]!.end);
        expect(pages.map((p) => p.withTitle)).toEqual(pages.map((_, i) => i === 0));
      }
    }
  });

  it('never runs a row past the page', () => {
    for (const columns of [3, 4, 5]) {
      const grid = sheetGrid(200, columns);
      for (const page of paginateRows(grid)) {
        const height = rowsHeight(grid, page.end - page.start);
        expect(height).toBeLessThanOrEqual(content - (page.withTitle ? TITLE_HEIGHT : 0));
        expect(page.end).toBeGreaterThan(page.start);
      }
    }
  });

  it('packs as many rows as fit', () => {
    const grid = sheetGrid(200, 4);
    const [, second] = paginateRows(grid);
    const n = second!.end - second!.start;
    expect(rowsHeight(grid, n + 1)).toBeGreaterThan(content);
  });

  it('is one empty page for an empty sheet', () => {
    expect(paginateRows(sheetGrid(0, 4))).toEqual([{ start: 0, end: 0, withTitle: true }]);
  });
});

describe('arrowsAlong', () => {
  const line = Array.from({ length: 201 }, (_, i): [number, number] => [i, 50]);

  it('spaces arrows along the stroke and ends with one at its end', () => {
    const arrows = arrowsAlong(line, 70);
    expect(arrows.map((a) => a.at[0])).toEqual([70, 140, 200]);
    for (const a of arrows) expect(a.angle).toBeCloseTo(0);
  });

  it('points the way the stroke goes', () => {
    const down = Array.from({ length: 50 }, (_, i): [number, number] => [10, i * 2]);
    expect(arrowsAlong(down).at(-1)!.angle).toBeCloseTo(Math.PI / 2);
  });

  it('has none for a single point', () => {
    expect(arrowsAlong([[1, 1]])).toEqual([]);
  });
});

describe('sheetFileName', () => {
  it('slugs script and category', () => {
    expect(sheetFileName('Devanagari', 'Vowels & Matras', 'pdf')).toBe(
      'devanagari-vowels-matras-strokes.pdf'
    );
    expect(sheetFileName('Tamil', 'உயிர்', 'png')).toBe('tamil-உயிர்-strokes.png');
    expect(sheetFileName('Telugu', '  ', 'png')).toBe('telugu-strokes.png');
  });
});

describe('fitView', () => {
  it('frames every stroke with padding, as a square', () => {
    const view = fitView(
      [
        [
          [150, 160],
          [250, 200]
        ],
        [[180, 300]]
      ],
      { pad: 20, minSide: 0 }
    );
    expect(view.side).toBe(180);
    expect(view.x0).toBeLessThanOrEqual(130);
    expect(view.x0 + view.side).toBeGreaterThanOrEqual(270);
    expect(view.y0).toBeLessThanOrEqual(140);
    expect(view.y0 + view.side).toBeGreaterThanOrEqual(320);
  });

  it('keeps a minimum size and stays on the canvas', () => {
    expect(fitView([[[5, 5]]], { pad: 10, minSide: 100 })).toEqual({ x0: 0, y0: 0, side: 100 });
    expect(
      fitView([
        [
          [0, 0],
          [400, 400]
        ]
      ])
    ).toEqual({ x0: 0, y0: 0, side: 400 });
  });

  it('is the whole canvas with no strokes', () => {
    expect(fitView([])).toEqual({ x0: 0, y0: 0, side: 400 });
  });
});
