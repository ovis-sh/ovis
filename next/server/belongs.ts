/** Of a line only its letters and digits: a terminal wraps, marks and colours it, and leaves out what Markdown says with signs, or draws `a^2` as `a²`. */
const bare = (line: string): string => line.normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "");

/** A line as Codex draws it: of a link to a file only its words are there, and of one to a page not its title. */
const linked = (line: string): string => line.replace(/\[((?:[^[\]]|\[[^[\]]*\])+)\]\(\s*(<[^<>]*>|(?:[^\s()]|\([^\s()]*\))+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g,
  (_, words: string, to: string) => /^<?[a-z][a-z\d+.-]+:/i.test(to) ? `${words} ${to}` : words);

const times = (lines: readonly string[], line: string): number => lines.filter((other) => other === line).length;

/** So many of its newest lines a record is known by, and so many of the lowest lines on the screen decide between two. */
const NEWEST = 12, LOWEST = 3;
/**
 * A line this long is looked for across rows, by its beginning, as a terminal may cut the rest; a shorter one ("yes") only
 * as a row of its own.
 */
const LONG = 12, HEAD = 40;
/** A terminal with no more rows than these that have words is low: an answer, how long it took, and what stands around the line for messages. */
const LOW = 8;

/**
 * Which of these records a terminal shows, by the lines each says it would show, oldest first; `at` -1 for none. The lowest
 * lines decide: those of a conversation that was left stand further up, and one line alone may be anybody's. Where lines
 * of two records begin alike, a place is only that one's which goes on there as the terminal does. `known` is the one
 * that agreed last, `just` when that was only a moment ago. `ahead`: it is `known`, though a fork of it has more of what is
 * there. `thin`: so little speaks for it that the program itself knows better, where it tells. `said` stands in the line for
 * messages and is no evidence: any conversation may have had the same words. `named`: herdr names the first of
 * them. That is no word against the known one, as Codex names another only once something is said in it, and a fork never.
 */
export function belongs(terminal: string, records: readonly (readonly string[])[], known = -1, just = false, said = "", named = false): { at: number; ahead: boolean; thin: boolean } {
  const rows = terminal.split("\n").map(bare).filter(Boolean), text = rows.join("");
  let length = 0;
  const starts = rows.map((row) => (length += row.length) - row.length);
  /** The place where most of a line stands, the lowest of several, and how much; all of it counts for more than its length. */
  const place = (line: string): [at: number, much: number] => {
    if (line.length < LONG) return [starts[rows.lastIndexOf(line)] ?? -1, line.length + LONG];
    const head = line.slice(0, HEAD);
    let best = -1, most = 0;
    for (let at = text.lastIndexOf(head); at >= 0; at = at > 0 ? text.lastIndexOf(head, at - 1) : -1) {
      let much = head.length;
      while (much < line.length && text[at + much] === line[much]) much++;
      if (much === line.length) much += LONG;
      if (much > most) { best = at; most = much; }
    }
    return [best, most];
  };
  /**
   * That of a line which began above the terminal, whose first or second row then goes on in the middle of it: in the first
   * Codex keeps what was asked. How that row goes on and how the line ends are enough, as a link between may be drawn otherwise.
   */
  const rest = (line: string): [at: number, much: number] => {
    const end = line.length > HEAD ? text.lastIndexOf(line.slice(-HEAD)) : -1, at = starts.slice(0, 2).find((row) => row <= end && line.includes(text.slice(row, row + HEAD)));
    return at === undefined ? [-1, 0] : [at, end + HEAD - at];
  };
  const likely = known < 0 && named ? 0 : known;
  const top = new Map<number, number>(), unsent = said.split("\n").map(bare);
  const found = records.map((lines, index) => {
    const all = lines.map(bare).filter(Boolean).reverse(), newest = [...new Set(all)].slice(0, NEWEST).filter((line) => !unsent.includes(line)), isNamed = named && index === 0, places = new Map<number, number>();
    // each has its lines as they are drawn too, or one that a fork went on from would have more of them than the fork
    const drawn = new Map(lines.map((line) => [bare(line), bare(linked(line))])), alike = new Set<string>();
    const stand = newest.map((line) => { const as = place(line), other = drawn.get(line); if (as[0] >= 0 || !other || other === line) return as; alike.add(line); return place(other); });
    // other lines may end like it, so that counts only for the likely one, and only where all that came later is there
    const above = index === likely ? stand.findIndex(([at]) => at < 0) : -1;
    if (above >= 0) stand[above] = rest(newest[above]!);
    const written = new Set<number>(), last = newest[0] ?? "";
    for (const [nth, [at, much]] of stand.entries()) {
      if (at < 0) continue;
      if (!alike.has(newest[nth]!)) written.add(at);
      places.set(at, Math.max(much, places.get(at) ?? 0));
      top.set(at, Math.max(much, top.get(at) ?? 0));
    }
    // on a small terminal only so many of them have room
    let room = text.length;
    const fit = Math.min(rows.length, newest.filter((line) => (room -= line.length) >= 0).length);
    // where the likely one ends in nothing but lines that are on the screen ("go on", "Done.", "go on", "Done."), each time
    // they stand there counts: they leave no room for the others
    const there = new Set([...unsent, ...newest.filter((_, at) => stand[at]![0] >= 0)]), end = index === likely ? all.slice(0, [...all, ""].findIndex((line) => !line || !there.has(line))) : [];
    const more = end.length === 0 ? 0 : newest.reduce((sum, line) => sum + Math.max(1, Math.min(times(end, line), line.length < LONG ? times(rows, line) : text.split(line).length - 1)) - 1, 0);
    return { all: newest.length, fit, more, places, written, at: stand[0]?.[0] ?? -1, last: (alike.has(last) ? drawn.get(last)! : last).length, isAlike: alike.has(last), isNamed };
  });
  const lowest = [...top.keys()].sort((a, b) => b - a).slice(0, LOWEST), alone = found.filter(({ places }) => places.has(lowest[0]!)).length === 1;
  /** Where the newest lines are the same, as of two agents that gave the same long answer: in how many places they stand with those before them. */
  const older = (index: number, least = 1): number => new Set([...new Set(records[index]!.map(bare))].flatMap((line) => line.length >= least && !unsent.includes(line) ? place(line)[0] : []).filter((at) => at >= 0)).size;
  /** On a low terminal nothing else has room: the short last answer of the one that is known and named, in rows of its own, that no other has. */
  const lastOnly = ({ at, last }: (typeof found)[number]): boolean => rows.length <= LOW && last >= LONG && starts.includes(at) && [...starts, text.length].includes(at + last) && found.filter(({ places }) => places.has(at)).length === 1;
  let best = -1, most = [0, 0, 0, 0, 0], agrees = false, proven = false;
  for (const [index, one] of found.entries()) {
    const { all, fit, at, isAlike, last, places, written, more: again, isNamed } = one, ends = at >= 0;
    const more = places.has(lowest[0]!) ? again : 0;
    // a third of those that have room, or of all where that is one. Or the very last one with another, or alone where it is
    // a long one of the known record: a diagram is drawn as no record has it, and may push the rest away
    const enough = (count: number, ends: boolean): boolean => (count >= (index === known ? 1 : Math.min(all, 2)) && (count + more) * 3 >= (fit + more > 1 ? fit : all))
      || (ends && ((index === known && last >= HEAD) || count > 1 || older(index, LONG) > (last < LONG ? 0 : 1)));
    if (!enough(places.size, ends) && !(isNamed && index === known && lastOnly(one))) continue;
    const own = [...places].flatMap(([at, much]) => much === top.get(at) ? [at] : []);
    if (own.length === 0) continue;
    if (index === known) agrees = true;
    // then whether all of it is there and it alone has the lowest, as a fork in which the last words were said again. Then how many
    // there are, then whether it ends there and is known and named, then how few are missing. Of two that say the same it is the
    // known one, then the likelier, which comes first
    const here = [lowest.filter((at) => own.includes(at)).length, Number(alone && places.size === all && own.includes(lowest[0]!)), own.length, Number(ends && isNamed && index === known), own.length / all];
    const differs = here.findIndex((value, at) => value !== most[at]);
    if (differs < 0 ? older(index) + (index === known ? 0.5 : 0) > older(best) : here[differs]! > most[differs]!) {
      // two may differ in nothing but where a link goes: what is only drawn alike is proof for none but the known one and the named one
      best = index; most = here; proven = index === likely || isNamed || enough(written.size, ends && !isAlike);
    }
  }
  const told = (at: number, ahead = false) => ({ at, ahead, thin: at >= 0 && found[at]!.places.size * 3 < found[at]!.all });
  // what was said just now is on the screen before it is in the pane's own record. One that began as that did, a fork say,
  // may have the same words ("go on") and be ahead by them: the pane is in that one only if its newest line is there too
  if (best === known || !just || !agrees || found[best]!.at >= 0) return told(proven ? best : -1);
  const shown = [...found[best]!.places.keys()], shared = shown.filter((at) => found[known]!.places.has(at)).length;
  return shared * 2 >= shown.length ? { at: known, ahead: shared < shown.length, thin: true } : told(proven ? best : -1);
}

/** Whether `part`, a dialog's own shortened view with its headings and line numbers, is one of `whole`. */
export function holds(whole: string, part: string): boolean {
  const all = bare(whole);
  const lines = part.split("\n").map((line) => bare(line.replace(/^\s*\d+\s/, ""))).filter((line) => line.length > 3);
  return lines.length > 0 && lines.filter((line) => all.includes(line)).length >= lines.length * 0.8;
}
