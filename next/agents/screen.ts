/** What the agents' folders share for reading a screen. */
import type { Screen } from "./agent.ts";

/** The screen's lines without colours and without the spaces at their ends. */
export const linesOf = (screen: Screen): string[] => Bun.stripANSI(screen).split(/\r?\n/).map((line) => line.trimEnd());

/** `line` as far as column `columns`: a Hangul syllable takes two. */
export function upTo(line: string, columns: number): string {
  if (Bun.stringWidth(line) <= columns) return line;
  let width = 0, kept = "";
  for (const { segment } of new Intl.Segmenter().segment(line)) {
    width += Bun.stringWidth(segment);
    if (width > columns) break;
    kept += segment;
  }
  return kept.trimEnd();
}

/** Lines a terminal wrapped, as one. */
export const joined = (lines: readonly string[]): string => lines.map((line) => line.trim()).filter(Boolean).join(" ");

/** Text as it can be compared with what a terminal made of it: without any space, as that is where it wraps. */
export const unspaced = (text: string): string => text.replace(/\s+/g, "");

/** Lines parted where one is empty. */
export function paragraphs(lines: readonly string[]): string[][] {
  const parts: string[][] = [[]];
  for (const line of lines) if (line.trim()) parts.at(-1)!.push(line); else if (parts.at(-1)!.length > 0) parts.push([]);
  return parts.filter((part) => part.length > 0);
}

export interface Cell { char: string; dim: boolean; inverse: boolean }

/** A line's characters with the two styles that tell a program's own words from typed ones. */
export function cells(line: string): Cell[] {
  let dim = false, inverse = false;
  return line.split(/(\x1b\[[\d;:]*m)/).flatMap((part) => {
    if (!part.startsWith("\x1b[")) return [...part].map((char) => ({ char, dim, inverse }));
    const codes = part.slice(2, -1).split(/[;:]/).map(Number);
    for (let at = 0; at < codes.length; at++) {
      const code = codes[at]!;
      if (code === 0) dim = inverse = false;
      else if (code === 2) dim = true;
      else if (code === 22) dim = false;
      else if (code === 7 || code === 27) inverse = code === 7;
      // the numbers of a colour are no styles
      else if (code === 38 || code === 48 || code === 58) at += codes[at + 1] === 5 ? 2 : 4;
    }
    return [];
  });
}
