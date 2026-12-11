import { describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript-api";
import { HOME, SOURCE_EXTENSIONS, fail, isTestCode, ofRoles, read, relativeImports, repo, resolveSource } from "../../scripts/source-scan.ts";

/**
 * The types Ovis hands the browser, the terminal screen and herdr-core are its own (packages/protocol/runtime-api.ts),
 * not legacy herdr's: herdr's, generated from its schema, are in LEGACY_TYPES, which only legacy herdr's folder imports
 * (its compat test holds the two equal). No export of the protocol package resolves to a declaration there, however
 * re-exported, and nothing outside that folder imports the file, test code (scripts/source-scan.ts isTestCode) aside.
 */
const { host, shared } = HOME;
const LEGACY = `${host}/herdr/legacy/`;
const LEGACY_TYPES = `${LEGACY}herdr-api.generated.ts`;
const GENERATED_NAME = "herdr-api.generated.ts";

/** Every file of the repository, tracked or new and not ignored, as git lists it. */
function repositoryFiles(): string[] {
  const listed = Bun.spawnSync(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: repo, stdout: "pipe", stderr: "pipe" });
  if (listed.exitCode !== 0) throw new Error(`git ls-files failed: ${listed.stderr.toString()}`);
  return listed.stdout.toString().split("\0").filter((file) => file !== "" && existsSync(join(repo, file))).sort();
}

/** Each export of `files` (paths from `root`) whose declaration, followed through every re-export, is in a file named GENERATED_NAME. */
function generatedExports(files: readonly string[], root: string = repo): string[] {
  const program = ts.createProgram(files.map((file) => join(root, file)), {
    noEmit: true, allowImportingTsExtensions: true, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ESNext, skipLibCheck: true, types: [],
  });
  const checker = program.getTypeChecker();
  return files.flatMap((file) => {
    const source = program.getSourceFile(join(root, file));
    const module = source && checker.getSymbolAtLocation(source);
    if (!module) return [];
    return checker.getExportsOfModule(module).flatMap((symbol) => {
      const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      return (target.declarations ?? []).some((declaration) => declaration.getSourceFile().fileName.endsWith(`/${GENERATED_NAME}`)) ? [`${file}: ${symbol.name}`] : [];
    });
  });
}

describe("runtime types", () => {
  it(`exports no type of the protocol package from ${GENERATED_NAME}`, () => {
    const protocol = ofRoles([shared], "**/*.ts").filter((file) => file.startsWith(`${shared}/`) && !isTestCode(file));
    fail(generatedExports(protocol),
      `The protocol package exports Ovis's own runtime types (${shared}/runtime-api.ts), never legacy herdr's (${LEGACY_TYPES}): declare the type in runtime-api.ts and add it to ${LEGACY}herdr-api.compat.test.ts, which holds it equal to herdr's.`);
    expect(protocol).toContain(`${shared}/runtime-api.ts`);
  });

  it(`imports ${LEGACY_TYPES} only from ${LEGACY}`, () => {
    const all = repositoryFiles();
    const known = new Set(all.filter((file) => SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension))));
    expect(known.has(LEGACY_TYPES)).toBe(true);
    const imports = [...known].filter((file) => !file.startsWith(LEGACY) && !isTestCode(file)).flatMap((file) => {
      const code = read(file);
      return relativeImports(file, code)
        .filter((use) => (resolveSource(use.target, known) ?? use.target).endsWith(`/${GENERATED_NAME}`))
        .map((use) => `${file}:${use.line}: ${code.split("\n")[use.line - 1]!.trim().slice(0, 160)}`);
    });
    fail(imports,
      `Import the runtime's types from ${shared}/runtime-api.ts (or ${shared}/protocol.ts). Legacy herdr's generated types are for ${LEGACY} alone, so that folder can go as one piece.`);
  });

  it("follows a re-export to the declaration it names", () => {
    const root = mkdtempSync(join(tmpdir(), "runtime-types-"));
    try {
      const files: Record<string, string> = {
        [GENERATED_NAME]: "export interface PaneInfo { pane_id: string }\nexport type AgentStatus = \"idle\" | (string & {});",
        "named.ts": `export type { PaneInfo } from "./${GENERATED_NAME}";`,
        "star.ts": "export * from \"./named.ts\";",
        "imported.ts": `import type { AgentStatus } from "./${GENERATED_NAME}";\nexport type { AgentStatus };`,
        "own.ts": "export interface PaneInfo { pane_id: string }\nexport type Status = string;",
      };
      for (const [name, code] of Object.entries(files)) writeFileSync(join(root, name), code);
      expect(generatedExports(["named.ts", "star.ts", "imported.ts", "own.ts"], root).sort()).toEqual(["imported.ts: AgentStatus", "named.ts: PaneInfo", "star.ts: PaneInfo"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
