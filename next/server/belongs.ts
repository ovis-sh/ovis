/** Of a line only its letters and digits: a terminal wraps, marks and colours it, and leaves out what Markdown says with signs. */
const bare = (line: string): string => line.normalize("NFC").replace(/[^\p{L}\p{N}]+/gu, "");

/** So many of its newest lines a record is known by, and so many of the lowest lines on the screen decide between two. */
const NEWEST = 12, LOWEST = 3;
/** A line this long is looked for across rows, by its beginning; a shorter one ("yes") only as a row of its own. */
const LONG = 12, HEAD = 40;

/**
 * Which of these records a terminal shows, by the lines each says it would show, oldest first; -1 for none. The lowest
 * lines decide: those of a conversation that was left stand further up, and one line alone may be anybody's.
 */
export function belongs(terminal: string, records: readonly (readonly string[])[], known = -1): number {
  const rows = terminal.split("\n").map(bare).filter(Boolean), text = rows.join("");
  let length = 0;
  const starts = rows.map((row) => (length += row.length) - row.length);
  const place = (line: string): number => line.length >= LONG ? text.lastIndexOf(line.slice(0, HEAD)) : starts[rows.lastIndexOf(line)] ?? -1;
  const found = records.map((lines) => {
    const newest = [...new Set(lines.map(bare).filter(Boolean).reverse())].slice(0, NEWEST);
    return { all: newest.length, places: new Set(newest.map(place).filter((at) => at >= 0)) };
  });
  const lowest = [...new Set(found.flatMap(({ places }) => [...places]))].sort((a, b) => b - a).slice(0, LOWEST);
  let best = -1, most = [0, 0, 0];
  for (const [index, { all, places }] of found.entries()) {
    if (places.size < (index === known ? 1 : Math.min(all, 2)) || places.size * 3 < all) continue;
    // then how many there are, and how few are missing. Of two that say the same it is the likelier, which comes first
    const here = [lowest.filter((at) => places.has(at)).length, places.size, places.size / all];
    const differs = here.findIndex((value, at) => value !== most[at]);
    if (here[differs]! > most[differs]!) { best = index; most = here; }
  }
  return best;
}

/** Whether `part`, a dialog's own shortened view with its headings and line numbers, is one of `whole`. */
export function holds(whole: string, part: string): boolean {
  const all = bare(whole);
  const lines = part.split("\n").map((line) => bare(line.replace(/^\s*\d+\s/, ""))).filter((line) => line.length > 3);
  return lines.length > 0 && lines.filter((line) => all.includes(line)).length >= lines.length * 0.8;
}
