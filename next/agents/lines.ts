import { hunksOf } from "../protocol/patch.ts";
import type { Json } from "./jsonl.ts";

/** What a file is made of after some edits, from its first line on: so many lines from before them, so many new ones, and so on; and how many from before are gone. */
export interface Lines { runs: { n: number; old: boolean }[]; gone: number }

export const newIn = ({ runs }: Lines): number => runs.reduce((sum, { n, old }) => old ? sum : sum + n, 0);
const linesIn = (all: string): number => all.split("\n").length - (all === "" || all.endsWith("\n") ? 1 : 0);

/** How many runs make up the first `lines` lines, where the one that goes beyond them is cut in two. -1 where there are not so many lines. */
function cut(runs: Lines["runs"], lines: number): number {
  for (let i = 0; ; i++) {
    const run = runs[i];
    if (lines === 0) return i;
    if (!run || !(lines > 0)) return -1;
    if (run.n > lines) runs.splice(i, 1, { ...run, n: lines }, { ...run, n: run.n - lines });
    lines -= runs[i]!.n;
  }
}

/** The parts of a patch, in Git's words or as Claude Code keeps them: from which line on, as the file is after it, and the sign of each line. */
const partsOf = (patch: unknown): { from: number; signs: (string | undefined)[] }[] => typeof patch === "string" ? hunksOf(patch).map(({ from, lines }) => ({ from, signs: lines.map(({ sign }) => sign) }))
  : (patch as Json[]).map(({ newStart, lines }) => ({ from: newStart, signs: (lines as string[]).filter((line) => !line.startsWith("\\")).map(([sign]) => sign) }));

/**
 * A file after one edit more, which is worked into `last`, by what the record has of that: `all` that stands in a new file
 * or stood in one that is gone, or a `patch`. A new line that changes again is new once, and one that goes again was never
 * there. null where nothing tells it, or where the patch does not fit as a command changed the file meanwhile; and so from
 * then on.
 */
export function linesAfter(last: Lines | null | undefined, { deleted, patch, all }: Json): Lines | null {
  if (last === null) return null;
  if (typeof all === "string") {
    if (deleted) return { runs: [], gone: last ? last.gone + Math.max(0, linesIn(all) - newIn(last)) : linesIn(all) };
    // of a file that was there nobody knows what became of its lines
    return last?.runs.some(({ old }) => old) ? null : { runs: [{ n: linesIn(all), old: false }], gone: last?.gone ?? 0 };
  }
  // no record says how long a file is that was there before
  const now = last ?? { runs: [{ n: Infinity, old: true }], gone: 0 }, { runs } = now;
  let changed = false;
  try {
    for (const { from, signs } of partsOf(patch)) {
      let before = from - 1;
      for (const sign of signs) {
        if (sign !== "-" && sign !== "+") { before++; continue; }
        const i = cut(runs, before), above = runs[i - 1], run = runs[i];
        if (i < 0 || (sign === "-" && !run)) return null;
        changed = true;
        if (sign === "+") {
          if (above?.old === false) above.n++; else runs.splice(i, 0, { n: 1, old: false });
          before++;
        } else {
          if (run!.old) now.gone++;
          if (run!.n > 1) run!.n--; else runs.splice(i, 1);
        }
      }
    }
  } catch { return null; }
  return changed ? now : null;
}
