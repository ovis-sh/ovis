// A pull request in Fast checks is checked out at its merge commit. RATCHET_BASE is that commit's first parent.
// Count a move as a deletion and an addition so a move across areas or from source to tests lands in both columns.
import { SOURCE_EXTENSIONS, folderOf, repo } from "../source-scan.ts";
import { gitIn } from "./count-moves.ts";
import { isTestFile } from "./measure.ts";

const extensions = [...SOURCE_EXTENSIONS, ".java", ".swift", ".rs"];

export function netLines(numstat: string): Map<string, { source: number; tests: number }> {
  const areas = new Map<string, { source: number; tests: number }>();
  for (const row of numstat.split("\0")) {
    const match = /^(\d+)\t(\d+)\t(.+)$/s.exec(row);
    if (!match) continue; // binary or the final empty field
    const file = match[3]!;
    if (!extensions.some((ext) => file.endsWith(ext))) continue;
    const area = folderOf(file) ?? (file.startsWith("formal/") ? "formal" : "other");
    const totals = areas.get(area) ?? { source: 0, tests: 0 };
    totals[isTestFile(file) ? "tests" : "source"] += Number(match[1]) - Number(match[2]);
    areas.set(area, totals);
  }
  return areas;
}

export function lineReport(base: string | undefined, cwd = repo): string {
  if (!base) return "Net lines unavailable (no pull request base).";
  const diff = gitIn(cwd, "diff", "--numstat", "-z", "--no-renames", base, "HEAD", "--");
  if (diff.status !== 0) return "Net lines unavailable (could not compare the pull request with its base).";
  const areas = netLines(diff.stdout);
  const width = Math.max(4, ...[...areas.keys()].map((area) => area.length));
  const row = (area: string, source: string, tests: string) => `${area.padEnd(width)}  ${source.padStart(9)}  ${tests.padStart(9)}`;
  const signed = (n: number) => n > 0 ? `+${n}` : String(n);
  return [
    "Net lines added by this pull request",
    row("Area", "Source", "Tests"),
    ...[...areas.keys()].sort().map((area) => {
      const { source, tests } = areas.get(area)!;
      return row(area, signed(source), signed(tests));
    }),
    ...areas.size ? [] : ["No source or test files changed."],
  ].join("\n");
}

if (import.meta.main) console.log(lineReport(process.env["RATCHET_BASE"]));
