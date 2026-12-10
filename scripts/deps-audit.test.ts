import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RECORD, advisories, auditProblems, readRecord, type AuditJson } from "./deps-audit.ts";

const repo = join(import.meta.dir, "..");
const record = readRecord(readFileSync(join(repo, RECORD), "utf8"));
const git = (...args: string[]) => spawnSync("git", args, { cwd: repo, encoding: "utf8" });

function base(env: Record<string, string | undefined> = process.env): string | null {
  const named = env["RATCHET_BASE"];
  if (named) {
    if (git("cat-file", "-e", `${named}^{commit}`).status !== 0) throw new Error(`RATCHET_BASE ${named} is not in this checkout: fetch it first`);
    return named;
  }
  const found = git("merge-base", "HEAD", "origin/main");
  return found.status === 0 ? found.stdout.trim() : null;
}

const advisory = (id: string, title = "a title") => ({ url: `https://github.com/advisories/${id}`, title, severity: "moderate", vulnerable_versions: "<1.0.0" });
const audit: AuditJson = { glob: [advisory("GHSA-aaaa-bbbb-cccc")], uuid: [advisory("GHSA-dddd-eeee-ffff")] };
const accepted = (...ids: string[]) => ({ about: "", accepted: Object.fromEntries(ids.map((id) => [id, { package: "p", reason: "r" }])) });

describe("bun audit against the accepted list", () => {
  it("reads each advisory's GHSA id and package", () => {
    expect(advisories(audit).map(({ id, package: pkg }) => [id, pkg])).toEqual([["GHSA-aaaa-bbbb-cccc", "glob"], ["GHSA-dddd-eeee-ffff", "uuid"]]);
    expect(() => advisories({ x: [{ ...advisory("GHSA-aaaa-bbbb-cccc"), url: "https://example.com/1" }] })).toThrow("no GHSA id");
  });

  it("passes when bun audit reports exactly the accepted advisories", () => {
    expect(auditProblems(advisories(audit), accepted("GHSA-aaaa-bbbb-cccc", "GHSA-dddd-eeee-ffff"))).toEqual([]);
  });

  it("fails a new advisory, naming it and the fix", () => {
    const problems = auditProblems(advisories(audit), accepted("GHSA-aaaa-bbbb-cccc"));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("GHSA-dddd-eeee-ffff");
    expect(problems[0]).toContain("Fix: update the package");
  });

  it("fails an accepted advisory bun audit no longer reports, so the list shrinks", () => {
    const problems = auditProblems(advisories({ glob: audit["glob"]! }), accepted("GHSA-aaaa-bbbb-cccc", "GHSA-dddd-eeee-ffff"));
    expect(problems).toEqual([`p: GHSA-dddd-eeee-ffff is accepted in ${RECORD} but bun audit no longer reports it. Fix: remove its entry`]);
  });
});

describe(RECORD, () => {
  it("gives every accepted advisory a GHSA id, its package and a reason", () => {
    for (const [id, entry] of Object.entries(record.accepted)) {
      expect(id).toMatch(/^GHSA-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}$/);
      expect(entry.package.length).toBeGreaterThan(0);
      expect(entry.reason.length).toBeGreaterThan(0);
    }
  });

  it("accepts no advisory the base commit did not", () => {
    const at = base();
    if (at === null) return;
    const shown = git("show", `${at}:${RECORD}`);
    if (shown.status !== 0) return;
    const before = new Set(Object.keys(readRecord(shown.stdout).accepted));
    const added = Object.keys(record.accepted).filter((id) => !before.has(id));
    expect(added, `${RECORD} accepts advisories the base did not: fix them instead (bun update, or an override in package.json)`).toEqual([]);
  });
});
