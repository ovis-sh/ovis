import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { repo } from "../source-scan.ts";
import { LintSetupError, lint, lintCounts, readReport } from "../ratchets/lint.ts";
import { LINT_CORRECTNESS } from "../ratchets/measure.ts";

describe("the declarations a type-aware lint reads", () => {
  const LIMIT = 60_000;
  const options = { strict: true, target: "ES2022", module: "ESNext", moduleResolution: "bundler", allowImportingTsExtensions: true };
  /**
   * A checkout as a fresh clone has it, nothing built: src/ imports lib/, a project tsconfig.build.json builds into
   * .tsbuild/, through tsconfig.json's reference with disableSourceOfProjectReferenceRedirect, as the repository's
   * vendor boundary is. src/use.ts is clean once lib's declarations are there, and holds an error type while they are not.
   */
  const fresh = (lib: string) => {
    const root = mkdtempSync(join(tmpdir(), "ovis-lint-declarations-"));
    const files = {
      "package.json": JSON.stringify({ scripts: { lint: "bun scripts/ratchets/lint.ts --type-aware src" } }),
      ".oxlintrc.json": JSON.stringify({ plugins: ["typescript"], categories: { correctness: "error" } }),
      [LINT_CORRECTNESS]: "{}",
      "tsconfig.json": JSON.stringify({ compilerOptions: { ...options, noEmit: true, disableSourceOfProjectReferenceRedirect: true }, include: ["src"], references: [{ path: "./lib" }] }),
      "tsconfig.build.json": JSON.stringify({ files: [], references: [{ path: "./lib" }] }),
      "lib/tsconfig.json": JSON.stringify({ compilerOptions: { ...options, composite: true, emitDeclarationOnly: true, rootDir: ".", outDir: "../.tsbuild/lib" }, include: ["*.ts"] }),
      "lib/value.ts": lib,
      "src/use.ts": 'import type { Value } from "../lib/value.ts";\nexport type Either = Value | string;\n',
    };
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    symlinkSync(join(repo, "node_modules"), join(root, "node_modules"), "dir");
    return root;
  };
  const inFresh = (check: (root: string) => void, lib = "export type Value = { n: number };\n") => () => {
    const root = fresh(lib);
    try {
      check(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  const built = (root: string) => existsSync(join(root, ".tsbuild", "lib", "value.d.ts"));

  it("are built before lint judges a checkout that has none, which then passes as it does after typecheck", inFresh((root) => {
    // what oxlint alone reports there: the import is an error type while lib's declarations are missing
    const bare = spawnSync(join(repo, "node_modules", ".bin", "oxlint"), ["--type-aware", "src", "--format", "json"], { cwd: root, encoding: "utf8" });
    expect(readReport({ stdout: bare.stdout, stderr: bare.stderr, exitCode: bare.status, signalCode: bare.signal }).map(({ code, message }) => `${code} ${message}`))
      .toEqual(["typescript(no-redundant-type-constituents) 'Value' is an 'error' type that acts as 'any' and overrides all other types in this union type."]);
    expect(built(root)).toBe(false);
    expect(lint(["--type-aware", "src"], root, () => ({}))).toEqual([]);
    expect(built(root)).toBe(true);
    // built once, a second run finds them there and still passes
    expect(lint(["--type-aware", "src"], root, () => ({}))).toEqual([]);
  }), LIMIT);

  it("that do not build stop lint as a setup error, in one line naming the build, before any type rule is judged", inFresh((root) => {
    let thrown: unknown;
    try {
      lint(["--type-aware", "src"], root, () => ({}));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(LintSetupError);
    const message = (thrown as Error).message;
    expect(message.split("\n")).toHaveLength(1);
    expect(message).toContain("tsc -b tsconfig.build.json --emitDeclarationOnly");
    expect(message).toMatch(/value\.ts\(2,14\): error TS2322:/);
  }, 'export type Value = { n: number };\nexport const broken: number = "text";\n'), LIMIT);

  it("are built before the tighten measure counts, so it never counts an error type", inFresh((root) => {
    expect(built(root)).toBe(false);
    expect(lintCounts("correctness", root)).toEqual({});
    expect(built(root)).toBe(true);
  }), LIMIT);
});
