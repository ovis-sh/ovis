import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { repo } from "../source-scan.ts";
import { type Diagnostic, LintSetupError, type OxlintRun, ceilingCodes, countCodes, judge, lint, lintDiagnostics, readCeilingRecord, readReport, readRules } from "../ratchets/lint.ts";
import { LINT_CORRECTNESS, lintArguments } from "../ratchets/measure.ts";
import { tightenCounts } from "../ratchets/tighten.ts";

const diagnostic = (filename: string, code: string): Diagnostic => ({ filename, code, message: "planted", severity: "error" });

describe("the lint ceilings", () => {
  const rules = [
    { scope: "eslint", value: "no-control-regex", category: "correctness" },
    { scope: "typescript", value: "await-thenable", category: "correctness" },
    { scope: "eslint", value: "no-console", category: "restriction" },
  ];
  const codes = ceilingCodes(rules, "correctness", ["typescript/await-thenable"]);
  const held = (counts: Record<string, number>) => [{ record: LINT_CORRECTNESS, codes, counts }];

  it("holds the category's rules, less those .oxlintrc.json turns on by name", () => {
    expect([...codes]).toEqual(["eslint(no-control-regex)"]);
  });

  it("fails a file above its ceiling and a file the record leaves out, and passes one at or under it", () => {
    const at = [diagnostic("a.ts", "eslint(no-control-regex)"), diagnostic("a.ts", "eslint(no-control-regex)")];
    expect(judge(at, held({ "a.ts": 2 }))).toEqual({ others: [], over: [] });
    expect(judge(at.slice(1), held({ "a.ts": 2 }))).toEqual({ others: [], over: [] });
    expect(judge([...at, diagnostic("a.ts", "eslint(no-control-regex)")], held({ "a.ts": 2 })).over.map(({ file, count, ceiling }) => [file, count, ceiling])).toEqual([["a.ts", 3, 2]]);
    expect(judge([diagnostic("b.ts", "eslint(no-control-regex)")], held({ "a.ts": 2 })).over.map(({ file, ceiling }) => [file, ceiling])).toEqual([["b.ts", 0]]);
  });

  it("fails every diagnostic no ceiling holds, a rule turned on by name included, in a file with room under its ceiling", () => {
    const found = [diagnostic("a.ts", "eslint(no-console)"), diagnostic("a.ts", "typescript(await-thenable)")];
    expect(judge(found, held({ "a.ts": 5 })).others).toEqual(found);
  });

  it("reads the lint script as the wrapper or as plain oxlint, and nothing else", () => {
    const manifest = (lint: string) => JSON.stringify({ scripts: { lint } });
    expect(lintArguments(manifest("bun scripts/ratchets/lint.ts --type-aware apps scripts"))).toEqual(["--type-aware", "apps", "scripts"]);
    expect(lintArguments(manifest("oxlint src"))).toEqual(["src"]);
    expect(() => lintArguments(manifest("eslint src"))).toThrow("the lint script is not");
  });
});

describe("lint with planted violations", () => {
  /** A checkout with correctness on and no-console and no-debugger turned on by name, src/recorded.ts given two in its record. */
  const checkout = (files: Record<string, string>, record: Record<string, unknown> = { "src/recorded.ts": 2 }) => {
    const root = mkdtempSync(join(tmpdir(), "ovis-lint-ceiling-"));
    const config = { plugins: ["typescript"], categories: { correctness: "error" }, rules: { "no-console": "error", "no-debugger": "error" } };
    const manifest = { scripts: { lint: "bun scripts/ratchets/lint.ts src" } };
    for (const [file, text] of Object.entries({ "package.json": JSON.stringify(manifest), ".oxlintrc.json": JSON.stringify(config), [LINT_CORRECTNESS]: JSON.stringify(record), ...files })) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    return root;
  };
  const regex = (name: string) => `export const ${name} = /\\x01/;\n`;
  const run = (files: Record<string, string>, record?: Record<string, unknown>): string[] => {
    const root = checkout(files, record);
    try {
      return lint(["src"], root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  const recorded = regex("a") + regex("b");

  it("passes the files at their ceilings", () => {
    expect(run({ "src/recorded.ts": recorded, "src/clean.ts": "export const clean = 1;\n" })).toEqual([]);
  });

  it("fails a new violation in a clean file", () => {
    const failures = run({ "src/recorded.ts": recorded, "src/clean.ts": regex("c") });
    expect(failures[0]).toStartWith("src/clean.ts: 1 diagnostics its ceiling");
    expect(failures.slice(1).every((line) => line.includes("src/clean.ts:1:") && line.includes("eslint(no-control-regex)"))).toBe(true);
  });

  it("fails one more violation in a recorded file", () => {
    expect(run({ "src/recorded.ts": recorded + regex("c") })[0]).toStartWith("src/recorded.ts: 3 diagnostics its ceiling");
  });

  it("fails a rule outside the category, and one turned on by name, in a recorded file under its ceiling", () => {
    const failures = run({ "src/recorded.ts": `${regex("a")}console.log(a);\nexport function stop(): void {\n  debugger;\n}\n` });
    expect(failures.map((line) => line.split(" ")[1]).sort()).toEqual(["eslint(no-console)", "eslint(no-debugger)"]);
  });

  it("refuses a record whose count is no number, which would allow the file any number of violations", () => {
    const many = recorded + regex("c") + regex("d");
    expect(() => run({ "src/recorded.ts": many }, { "src/recorded.ts": "9" })).toThrow(LintSetupError);
    expect(() => run({ "src/recorded.ts": many }, { "src/recorded.ts": 2, "src/gone/../other.ts": 1 })).toThrow("no path from the repository's root");
  });

  it("passes a fixed violation, and tighten lowers the record to what is left", () => {
    expect(run({ "src/recorded.ts": regex("a") })).toEqual([]);
    const root = checkout({ "src/recorded.ts": regex("a") });
    try {
      const now = countCodes(lintDiagnostics(["src"], root), new Set(["eslint(no-control-regex)"]));
      expect(tightenCounts({ "src/recorded.ts": 2 }, now)).toEqual({ "src/recorded.ts": 1 });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("an oxlint run that did not finish", () => {
  const budgeted = { filename: "src/recorded.ts", code: "eslint(no-control-regex)", message: "m", severity: "error" };
  const whole = JSON.stringify({ diagnostics: [budgeted], number_of_files: 2, number_of_rules: 300 });
  const run = (over: Partial<OxlintRun>): OxlintRun => ({ stdout: whole, stderr: "", exitCode: 1, signalCode: null, ...over });

  it("reads the report of a run that ended with findings or none", () => {
    expect(readReport(run({}))).toEqual([budgeted]);
    expect(readReport(run({ exitCode: 0, stdout: JSON.stringify({ diagnostics: [], number_of_files: 2, number_of_rules: 300 }) }))).toEqual([]);
  });

  it("fails a crash, a signal or an unknown exit code, though the report holds only a diagnostic the ceiling allows", () => {
    expect(() => readReport(run({ exitCode: 101 }))).toThrow(LintSetupError);
    expect(() => readReport(run({ exitCode: null, signalCode: "SIGKILL" }))).toThrow("signal SIGKILL");
    expect(() => readReport(run({ exitCode: 2 }))).toThrow("no end oxlint gives");
  });

  it("fails a report cut short or not whole, and an exit code the report does not bear out", () => {
    expect(() => readReport(run({ stdout: whole.slice(0, -5) }))).toThrow("no whole report");
    expect(() => readReport(run({ stdout: JSON.stringify({ diagnostics: [budgeted] }) }))).toThrow("lacks its diagnostics, file count or rule count");
    expect(() => readReport(run({ stdout: JSON.stringify({ diagnostics: [], number_of_files: 0, number_of_rules: 300 }), exitCode: 0 }))).toThrow("read no file");
    expect(() => readReport(run({ stdout: JSON.stringify({ diagnostics: [{ code: "x" }], number_of_files: 2, number_of_rules: 300 }) }))).toThrow("lacks its file");
    expect(() => readReport(run({ stdout: JSON.stringify({ diagnostics: [], number_of_files: 2, number_of_rules: 300 }) }))).toThrow("exited 1 with nothing found");
    expect(() => readReport(run({ exitCode: 0 }))).toThrow("exited 0 with an error found");
  });

  it("fails a list of rules from a run that failed or printed none", () => {
    const rules = JSON.stringify([{ scope: "eslint", value: "no-control-regex", category: "correctness" }]);
    expect(readRules({ stdout: rules, stderr: "", exitCode: 0, signalCode: null })).toHaveLength(1);
    expect(() => readRules({ stdout: rules, stderr: "", exitCode: 1, signalCode: null })).toThrow(LintSetupError);
    expect(() => readRules({ stdout: "[]", stderr: "", exitCode: 0, signalCode: null })).toThrow(LintSetupError);
  });

  it("makes the lint script exit 2, not 0 or 1, when oxlint cannot run as asked", () => {
    const failed = spawnSync(process.execPath, [join(repo, "scripts", "ratchets", "lint.ts"), "--no-such-oxlint-flag", "scripts/guards"], { cwd: repo, encoding: "utf8" });
    expect(failed.status).toBe(2);
    expect(failed.stderr).toContain("lint: ");
  });
});

describe("a ceiling record", () => {
  const reads = (file: string) => file.startsWith("src/") && file.endsWith(".ts");

  it("reads a plain object of non-negative whole counts by code file", () => {
    expect(readCeilingRecord('{"src/a.ts": 2, "src/b.ts": 0}', "r.json", reads)).toEqual({ "src/a.ts": 2, "src/b.ts": 0 });
  });

  it("refuses a count that is no non-negative safe integer, and a key that is no code file the lint run reads", () => {
    for (const count of ['"2"', "-1", "1.5", "null", "true", "[1]", "1e300"]) expect(() => readCeilingRecord(`{"src/a.ts": ${count}}`, "r.json", reads)).toThrow("is no count");
    for (const file of ["/src/a.ts", "../src/a.ts", "src/./a.ts", "src\\\\a.ts"]) expect(() => readCeilingRecord(JSON.stringify({ [file]: 1 }), "r.json", reads)).toThrow("no path from the repository's root");
    expect(() => readCeilingRecord('{"docs/a.md": 1}', "r.json", reads)).toThrow("no code file the lint run reads");
    for (const text of ["[]", "null", "3", "{"]) expect(() => readCeilingRecord(text, "r.json", reads)).toThrow(LintSetupError);
  });
});

type Git = (...args: string[]) => { status: number | null; stdout: string; stderr: string };
const realGit: Git = (...args) => spawnSync("git", args, { cwd: repo, encoding: "utf8" });

/**
 * The record at the ratchets' base (RATCHET_BASE, or where HEAD left origin/main), read by readCeilingRecord; null when
 * the base's tree has no record, as before this record was introduced. A base that is not there or cannot be read fails.
 */
function baseCeilings(env: Record<string, string | undefined> = process.env, git: Git = realGit): Record<string, number> | null {
  const named = env["RATCHET_BASE"];
  let at: string | null = null;
  if (named) {
    if (git("cat-file", "-e", `${named}^{commit}`).status !== 0) throw new Error(`RATCHET_BASE ${named} is not in this checkout: fetch it first`);
    at = named;
  } else {
    const found = git("merge-base", "HEAD", "origin/main");
    if (found.status === 0) at = found.stdout.trim();
  }
  if (at === null) throw new Error("no base commit to compare with: set RATCHET_BASE or fetch origin/main");
  const listed = git("ls-tree", "--name-only", at, "--", LINT_CORRECTNESS);
  if (listed.status !== 0) throw new Error(`git ls-tree ${at} failed: ${listed.stderr}`);
  if (listed.stdout.trim() === "") return null;
  const shown = git("show", `${at}:${LINT_CORRECTNESS}`);
  if (shown.status !== 0) throw new Error(`git show ${at}:${LINT_CORRECTNESS} failed: ${shown.stderr}`);
  return readCeilingRecord(shown.stdout, `${LINT_CORRECTNESS} at ${at}`);
}

describe(LINT_CORRECTNESS, () => {
  it("never rises above the one at the ratchets' base: tighten.ts lowers it, and a new violation is fixed instead", () => {
    const before = baseCeilings();
    const now = readCeilingRecord(readFileSync(join(repo, LINT_CORRECTNESS), "utf8"), LINT_CORRECTNESS);
    if (before === null) return;
    expect(Object.entries(now).filter(([file, count]) => count > (before[file] ?? 0)).map(([file, count]) => `${file}: ${count}, the base has ${before[file] ?? 0}`)).toEqual([]);
  });

  it("takes a base without the record as its introduction, and fails a base it cannot read", () => {
    const root = realGit("rev-list", "--max-parents=0", "HEAD").stdout.trim().split("\n")[0]!;
    expect(baseCeilings({ RATCHET_BASE: root })).toBeNull();
    const answer = (over: Record<string, { status: number; stdout?: string }>): Git => (...args) => ({ stdout: "", stderr: "failed", ...over[args[0]!] ?? { status: 0 } });
    const base = { RATCHET_BASE: "abc" };
    expect(baseCeilings(base, answer({ "ls-tree": { status: 0, stdout: "" } }))).toBeNull();
    expect(() => baseCeilings(base, answer({ "cat-file": { status: 128 } }))).toThrow("is not in this checkout");
    expect(() => baseCeilings(base, answer({ "ls-tree": { status: 128 } }))).toThrow("git ls-tree abc failed");
    expect(() => baseCeilings(base, answer({ "ls-tree": { status: 0, stdout: LINT_CORRECTNESS }, show: { status: 128 } }))).toThrow("git show abc");
    expect(() => baseCeilings(base, answer({ "ls-tree": { status: 0, stdout: LINT_CORRECTNESS }, show: { status: 0, stdout: '{"src/a.ts": "many"}' } }))).toThrow("is no count");
    expect(baseCeilings(base, answer({ "ls-tree": { status: 0, stdout: LINT_CORRECTNESS }, show: { status: 0, stdout: '{"src/a.ts": 3}' } }))).toEqual({ "src/a.ts": 3 });
    expect(() => baseCeilings({}, answer({ "merge-base": { status: 1 } }))).toThrow("no base commit");
  });
});
