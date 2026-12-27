import type { ScreenRows } from "../terminalScreen.ts";
import { ghosttyRows } from "./screenRows.ts";
import { GhosttyVt } from "./vt.ts";

/** `text`: the letters of a screen and where its cursor is. `letters`: how many stand on the main screen, without blanks, under so many `empty` rows. */
export interface Painted { text: string; letters: number; empty: number }

/** What shows a full-screen program in place of the main screen. */
const OVER = "\x1b[?1049h";
const rowOf = (screen: ScreenRows, y: number): string => screen.getLine(y)?.translateToString().trimEnd() ?? "";
const lettersIn = (row: string): number => row.replaceAll(/\s/g, "").length;

export function screenText(screen: ScreenRows, rows: number): string {
  return JSON.stringify([Array.from({ length: rows }, (_, row) => rowOf(screen, screen.baseY + row)), screen.cursorX, screen.cursorY]);
}

/** What an empty terminal of that size shows once `paint` was written to it: the main screen, and a full-screen program's over it. */
export async function readPaint(paint: Uint8Array, cols: number, rows: number): Promise<Painted> {
  const vt = await GhosttyVt.create(cols, rows), all = new TextDecoder().decode(paint), over = all.lastIndexOf(OVER), main = over < 0 ? all.length : over;
  try {
    vt.write(all.slice(0, main));
    const screen = ghosttyRows(vt), each = Array.from({ length: rows }, (_, row) => lettersIn(rowOf(screen, screen.baseY + row))), first = each.findIndex((many) => many > 0);
    vt.write(all.slice(main));
    return { text: screenText(ghosttyRows(vt), rows), letters: each.reduce((sum, many) => sum + many, 0), empty: first < 0 ? rows : first };
  } finally { vt.dispose(); }
}

/**
 * Makes room for a paint of the main screen: what it shows is taken away from the end of what stands here, and all before
 * that is above the screen. Both hold the same text, broken in other places, so its letters tell where that is.
 */
export function clearTail(vt: GhosttyVt, { letters, empty }: Painted, resize: (rows: number) => void): void {
  const { rows } = vt;
  vt.write(`\x18\x1b[?1049l\x1b[!p\x1b[${rows};1H`);
  let screen = ghosttyRows(vt), row = screen.length, left = letters;
  while (row > 0 && left > 0) left -= lettersIn(rowOf(screen, --row));
  for (let rest = left < 0 ? 0 : empty; rest > 0 && row > 0 && lettersIn(rowOf(screen, row - 1)) === 0; rest--) row--;
  // the letters of this row that are not in the paint
  let column = 0;
  const line = screen.getLine(row);
  for (let own = -left; line && own > 0; column++) own -= lettersIn(line.getCell(column)?.getChars() ?? "");
  // a taller screen takes rows back that are above it
  if (row < screen.baseY) {
    resize(rows + screen.baseY - row);
    screen = ghosttyRows(vt);
  }
  const at = row - screen.baseY, above = column > 0 ? at + 1 : at;
  if (column > 0) vt.write(`\x1b[${at + 1};${column + 1}H\x1b[K`);
  vt.write(`\x1b[${vt.rows};1H${"\n".repeat(Math.max(0, above))}\x1b[H\x1b[2J`);
  if (vt.rows !== rows) resize(rows);
}
