#!/usr/bin/env bun
// bun audit against scripts/deps-audit.json, the advisories accepted for now.
//
//   bun scripts/deps-audit.ts   exit 0 when bun audit reports exactly the accepted advisories, 1 with one line per
//                               problem, 2 when bun audit could not run
//
// A new advisory fails until it is fixed; an accepted one bun audit no longer reports fails until its entry goes, so the
// list only shrinks. scripts/deps-audit.test.ts also holds the list to the one at the base commit.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const RECORD = "scripts/deps-audit.json";
export type AuditRecord = { about: string; accepted: { [id: string]: { package: string; reason: string } } };
type Advisory = { url: string; title: string; severity: string; vulnerable_versions: string };
export type AuditJson = { [pkg: string]: Advisory[] };
export type Found = { id: string; package: string; title: string; severity: string; url: string };

const GHSA = /\/(GHSA-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4})$/;

export function advisories(audit: AuditJson): Found[] {
  return Object.entries(audit).flatMap(([pkg, list]) => list.map((advisory) => {
    const id = GHSA.exec(advisory.url)?.[1];
    if (id === undefined) throw new Error(`bun audit named an advisory of ${pkg} with no GHSA id: ${advisory.url}`);
    return { id, package: pkg, title: advisory.title, severity: advisory.severity, url: advisory.url };
  }));
}

export function auditProblems(found: readonly Found[], record: AuditRecord): string[] {
  const problems: string[] = [];
  const seen = new Set(found.map((advisory) => advisory.id));
  for (const advisory of found) {
    if (record.accepted[advisory.id]) continue;
    problems.push(`${advisory.package}: ${advisory.severity} ${advisory.id} ${advisory.title} (${advisory.url}). Fix: update the package past the vulnerable range (bun update, or an override in package.json); a new advisory is not added to ${RECORD}`);
  }
  for (const [id, entry] of Object.entries(record.accepted)) {
    if (!seen.has(id)) problems.push(`${entry.package}: ${id} is accepted in ${RECORD} but bun audit no longer reports it. Fix: remove its entry`);
  }
  return problems;
}

export const readRecord = (text: string): AuditRecord => JSON.parse(text) as AuditRecord;

if (import.meta.main) {
  const audit = Bun.spawnSync(["bun", "audit", "--json"], { cwd: join(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe" });
  let parsed: AuditJson | null = null;
  try {
    parsed = JSON.parse(audit.stdout.toString() || "{}") as AuditJson;
  } catch {
    parsed = null;
  }
  if (parsed === null) {
    console.error(`bun audit --json did not print JSON (exit ${audit.exitCode}): ${audit.stderr.toString().trim()}`);
    process.exit(2);
  }
  if (audit.exitCode !== 0 && Object.keys(parsed).length === 0) {
    console.error(`bun audit failed (exit ${audit.exitCode}): ${audit.stderr.toString().trim()}`);
    process.exit(2);
  }
  const problems = auditProblems(advisories(parsed), readRecord(readFileSync(join(import.meta.dir, "..", RECORD), "utf8")));
  for (const problem of problems) console.log(problem);
  if (!problems.length) console.log(`bun audit: only the advisories accepted in ${RECORD}`);
  process.exit(problems.length ? 1 : 0);
}
