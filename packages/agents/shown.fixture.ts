/** For tests of what a card shows of a command: how a terminal draws that, and whether a card has all of it. */

/** The words of a line as a terminal wraps them at `columns`: behind a blank and behind what else `parts` ends a part with, and in the midst of one that is wider than a row. */
export function wrapped(line: string, columns: number, parts = /[^ ]* *|$/g): string[] {
  const rows = [""];
  for (const part of line.match(parts) ?? []) {
    let rest = part;
    if (rows.at(-1) && Bun.stringWidth(rows.at(-1)! + rest.trimEnd()) > columns) rows.push("");
    for (; Bun.stringWidth(rest.trimEnd()) > columns; rest = rest.slice(columns)) rows.splice(-1, 1, rows.at(-1)! + rest.slice(0, columns), "");
    rows[rows.length - 1] += rest;
  }
  return rows.map((row) => row.trimEnd());
}

const bare = (text: string): string => text.replace(/\s+/g, ""), indentOf = (line: string): string => /^\s*/.exec(line)![0];

/**
 * Whether `shown` has each line of the command, set in as it is and with no other line on its rows: a terminal may break a line
 * further, but two that are drawn as one, or a word that is drawn as two, are another command. Empty lines count for nothing.
 */
export function shows(shown: string | null, command: string): boolean {
  const rows = (shown ?? "").split("\n").filter((row) => row.trim()), lines = command.split("\n").filter((line) => line.trim());
  let at = 0;
  return lines.every((line) => {
    if (at < rows.length && indentOf(rows[at]!) !== indentOf(line)) return false;
    let got = "";
    while (at < rows.length && got !== bare(line) && bare(line).startsWith(got + bare(rows[at]!))) got += bare(rows[at++]!);
    return got === bare(line);
  }) && at === rows.length;
}
