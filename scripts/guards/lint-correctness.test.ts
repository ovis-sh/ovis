import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { repo } from "../source-scan.ts";
import { type Diagnostic, ceilingCodes, countCodes, judge, lint, lintDiagnostics } from "../ratchets/lint.ts";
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
  const checkout = (files: Record<string, string>, record: Record<string, number> = { "src/recorded.ts": 2 }) => {
    const root = mkdtempSync(join(tmpdir(), "ovis-lint-ceiling-"));
    const config = { plugins: ["typescript"], categories: { correctness: "error" }, rules: { "no-console": "error", "no-debugger": "error" } };
    for (const [file, text] of Object.entries({ ".oxlintrc.json": JSON.stringify(config), [LINT_CORRECTNESS]: JSON.stringify(record), ...files })) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    return root;
  };
  const regex = (name: string) => `export const ${name} = /\\x01/;\n`;
  const run = (files: Record<string, string>, record?: Record<string, number>): string[] => {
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

describe(LINT_CORRECTNESS, () => {
  const git = (...args: string[]) => spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  const base = (): string | null => {
    const named = process.env["RATCHET_BASE"];
    if (named) return named;
    const found = git("merge-base", "HEAD", "origin/main");
    return found.status === 0 ? found.stdout.trim() : null;
  };

  it("never rises above the one at the ratchets' base: tighten.ts lowers it, and a new violation is fixed instead", () => {
    const at = base();
    const shown = at === null ? null : git("show", `${at}:${LINT_CORRECTNESS}`);
    if (shown === null || shown.status !== 0) return;
    const before = JSON.parse(shown.stdout) as Record<string, number>;
    const now = JSON.parse(readFileSync(join(repo, LINT_CORRECTNESS), "utf8")) as Record<string, number>;
    expect(Object.entries(now).filter(([file, count]) => count > (before[file] ?? 0)).map(([file, count]) => `${file}: ${count}, the base has ${before[file] ?? 0}`)).toEqual([]);
  });
});
