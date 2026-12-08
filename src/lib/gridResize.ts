/**
 * Whether a pane-geometry frame resized the grid this page knew. Attaching announces the grid first (a mirror's fixed
 * one, or the shared one a chat lens keeps): with none known yet, that frame is no resize.
 */
export function resizedGrid(known: { cols: number; rows: number } | null, frame: { cols: number; rows: number }): boolean {
  return known !== null && (known.cols !== frame.cols || known.rows !== frame.rows);
}
