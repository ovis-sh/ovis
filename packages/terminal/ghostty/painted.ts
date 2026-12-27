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

/** The letters somebody reads from the first row that shows on, and how many there are from there to the end. */
export interface Place { letters: string; rest: number }

const lettersOf = (screen: ScreenRows, from: number): string[] => Array.from({ length: screen.length - from }, (_, row) => rowOf(screen, from + row).replaceAll(/\s/g, ""));

/** null for who follows the newest line. */
export function placeIn(screen: ScreenRows): Place | null {
  if (screen.viewportY >= screen.baseY) return null;
  const letters = lettersOf(screen, screen.viewportY).join("");
  return { letters: letters.slice(0, 400), rest: letters.length };
}

/** The row where that stands now, though its lines are broken in other places: of several the one that is as far from the end. null where it is gone. */
export function rowOfPlace(screen: ScreenRows, { letters, rest }: Place): number | null {
  const rows = lettersOf(screen, 0), all = rows.join("");
  // what is close to the end may have been drawn anew since
  for (const many of [400, 100, 30]) {
    const part = letters.slice(0, many);
    let best = -1;
    for (let at = part ? all.indexOf(part) : -1; at >= 0; at = all.indexOf(part, at + 1)) if (best < 0 || Math.abs(all.length - at - rest) < Math.abs(all.length - best - rest)) best = at;
    if (best < 0) continue;
    let end = 0;
    return rows.findIndex((row) => (end += row.length) > best);
  }
  return null;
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
  for (let own = -left; line && own > 0;) {
    const cell = line.getCell(column);
    own -= lettersIn(cell?.getChars() ?? "");
    column += cell?.getWidth() || 1;
  }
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
