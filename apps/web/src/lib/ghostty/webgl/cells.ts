/**
 * The columns a cell of `cells` columns starting at column `x` shows in a grid `cols` wide: all of them inside the grid,
 * the half that fits for a wide cell on the last column (the DOM rows clip it there), none past the edge.
 */
export function shownCells(x: number, cells: number, cols: number): number {
  return Math.max(0, Math.min(cells, cols - x));
}

type Span = readonly [number, number] | null;

/**
 * The selection a row draws, as the DOM draws it: the selection's rectangle under the row (`rect`, layers.ts
 * paintSelection), and the cells painted selected over it (`cells`, which give up their backgrounds and get readable
 * ink). The row over the first (`y` -1) shows its strip of the rectangle under cells painted unselected, as the DOM edge
 * row is built (domRows.ts).
 */
export function selectionSpans(y: number, selected: Span): { rect: Span; cells: Span } {
  return { rect: selected, cells: y < 0 ? null : selected };
}
