// Lowers the ratchet records to what the code measures now, and never raises one: an entry above its measure comes down
// to it, an entry the code no longer makes goes, and nothing new is added. The conventions test holds each measure at or
// below its record and fails on a raise or a new entry, so a pull request that cuts something leaves the records alone;
// this script tightens them in a pull request of its own, and prints that pull request's body.
//
//   bun scripts/ratchets/tighten.ts [--measured <out.json>] [--since <previous.json>]
//     --measured  writes what each recorded entry measures now, for the next run's --since
//     --since     lists the entries that measure more than at that run (slack regained under the ceiling)
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { repo } from "../source-scan.ts";
import { AGENT_FOLDERS, CYCLES, LONG_FILES, type LongFiles, VIOLATIONS, agentFolderCrossings, countByFile, cycleGraph, fileLengths, importCycles, layerEdges } from "./measure.ts";

/** The long-file entries at their files' lengths, each file at or under the limit (or gone) left out. */
export function tightenLongFiles(record: LongFiles, lengths: ReadonlyMap<string, number>): LongFiles {
  const files: Record<string, number> = {};
  for (const [file, entry] of Object.entries(record.files)) {
    const lines = lengths.get(file);
    if (lines !== undefined && lines > record.limit) files[file] = Math.min(entry, lines);
  }
  return { ...record, files };
}

/** Each recorded count at what its file makes now, a file that makes none left out. */
export function tightenCounts(record: Readonly<Record<string, number>>, now: Readonly<Record<string, number>>): Record<string, number> {
  const kept: Record<string, number> = {};
  for (const [file, count] of Object.entries(record)) {
    const lowered = Math.min(count, now[file] ?? 0);
    if (lowered > 0) kept[file] = lowered;
  }
  return kept;
}

const holderOf = (record: readonly (readonly string[])[], cycle: readonly string[]): number =>
  record.findIndex((known) => cycle.every((file) => known.includes(file)));

/** The cycles found now that lie within a recorded one, each in the place of the first recorded cycle that holds it. */
export function tightenCycles(record: readonly (readonly string[])[], now: readonly (readonly string[])[]): string[][] {
  return now.filter((cycle) => holderOf(record, cycle) >= 0).map((cycle) => [...cycle].sort())
    .sort((a, b) => holderOf(record, a) - holderOf(record, b) || a.join(" ").localeCompare(b.join(" ")));
}

/**
 * What each recorded entry measures now, keyed by record and entry: a long file's lines, a file's count, and for a
 * recorded cycle the files of the cycles it holds now.
 */
export function measuredEntries(records: { longFiles: LongFiles; violations: Record<string, number>; agentFolders: Record<string, number>; cycles: readonly (readonly string[])[] },
  now: { lengths: ReadonlyMap<string, number>; violations: Record<string, number>; agentFolders: Record<string, number>; cycles: readonly (readonly string[])[] }): Record<string, number> {
  const entries: Record<string, number> = {};
  for (const file of Object.keys(records.longFiles.files)) entries[`${LONG_FILES} ${file}`] = now.lengths.get(file) ?? 0;
  for (const file of Object.keys(records.violations)) entries[`${VIOLATIONS} ${file}`] = now.violations[file] ?? 0;
  for (const file of Object.keys(records.agentFolders)) entries[`${AGENT_FOLDERS} ${file}`] = now.agentFolders[file] ?? 0;
  records.cycles.forEach((known, at) => {
    entries[`${CYCLES} ${known.join(" ")}`] = new Set(now.cycles.filter((cycle) => holderOf(records.cycles, cycle) === at).flat()).size;
  });
  return entries;
}

/** The entries that measure more now than at an earlier run, each with both values. */
export function regained(before: Readonly<Record<string, number>>, now: Readonly<Record<string, number>>): string[] {
  return Object.entries(now).filter(([entry, value]) => entry in before && value > before[entry]!).map(([entry, value]) => `${entry}: ${before[entry]} -> ${value}`);
}

/** The lines of a count record that tightening changed, each with its old and new value. */
export function lowered(path: string, before: Readonly<Record<string, number>>, after: Readonly<Record<string, number>>): string[] {
  return Object.entries(before).filter(([file, count]) => after[file] !== count).map(([file, count]) => `${path} ${file}: ${count} -> ${after[file] ?? "removed"}`);
}

const readJson = <T>(path: string): T => JSON.parse(readFileSync(join(repo, path), "utf8")) as T;

function writeRecord(path: string, value: unknown): void {
  // long-files.json keeps its roles on one line
  const text = `${JSON.stringify(value, null, 2).replace(/"roles": \[[^\]]*\]/, () => `"roles": ${JSON.stringify((value as LongFiles).roles).replaceAll(",", ", ")}`)}\n`;
  if (readFileSync(join(repo, path), "utf8") !== text) writeFileSync(join(repo, path), text);
}

if (import.meta.main) {
  const option = (name: string): string | undefined => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1]; };
  const records = { longFiles: readJson<LongFiles>(LONG_FILES), violations: readJson<Record<string, number>>(VIOLATIONS), agentFolders: readJson<Record<string, number>>(AGENT_FOLDERS), cycles: readJson<string[][]>(CYCLES) };
  const now = { lengths: fileLengths(records.longFiles.roles), violations: countByFile(layerEdges()), agentFolders: countByFile(agentFolderCrossings()), cycles: importCycles(cycleGraph()) };
  const tight = {
    longFiles: tightenLongFiles(records.longFiles, now.lengths),
    violations: tightenCounts(records.violations, now.violations),
    agentFolders: tightenCounts(records.agentFolders, now.agentFolders),
    cycles: tightenCycles(records.cycles, now.cycles),
  };
  writeRecord(LONG_FILES, tight.longFiles);
  writeRecord(VIOLATIONS, tight.violations);
  writeRecord(AGENT_FOLDERS, tight.agentFolders);
  writeRecord(CYCLES, tight.cycles);
  const kept = new Set(tight.cycles.map((cycle) => cycle.join(" ")));
  const changes = [
    ...lowered(LONG_FILES, records.longFiles.files, tight.longFiles.files),
    ...lowered(VIOLATIONS, records.violations, tight.violations),
    ...lowered(AGENT_FOLDERS, records.agentFolders, tight.agentFolders),
    ...records.cycles.filter((cycle) => !kept.has(cycle.join(" "))).map((cycle) => `${CYCLES} ${cycle.join(" ")}: ${tight.cycles.filter((left) => holderOf([cycle], left) === 0).map((left) => left.join(" ")).join("; ") || "cut"}`),
  ];
  const measured = measuredEntries(records, now);
  const measuredOut = option("--measured");
  if (measuredOut !== undefined) writeFileSync(measuredOut, `${JSON.stringify(measured, null, 2)}\n`);
  const since = option("--since");
  const slack = since === undefined ? [] : regained(JSON.parse(readFileSync(since, "utf8")) as Record<string, number>, measured);
  console.log([
    "Lowers the ratchet records to what the code measures now (`bun scripts/ratchets/tighten.ts`); it never raises one.",
    "",
    "## Lowered",
    "",
    ...changes.length ? changes.map((line) => `- ${line}`) : ["Nothing: every record is at its measure."],
    ...since === undefined ? [] : ["", "## Regained slack since the previous tighten", "", ...slack.length ? slack.map((line) => `- ${line}`) : ["None."]],
  ].join("\n"));
}
