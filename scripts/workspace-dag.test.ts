import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fail, importClosure, lineOf, read, repo, stripComments } from "./source-scan.ts";

/**
 * The files each package of the workspace move (W0) takes from where they are today, one list the file mover reads too.
 * Until the moves land, the package boundaries are held here by file.
 */
const ROWS = "scripts/ratchets/package-files.json";
const rows = JSON.parse(read(ROWS)) as Record<string, string[]>;
/** The shared/ files that go to crypto, mux and ghostty-wasm rather than protocol; the mover's root map replaces this pattern. */
const OTHER_PACKAGE = /^shared\/(?:vendor\/|ghostty\/|relay-(?:mux|mux-engine|e2ee|channel|offer|device|code-offer|wake|pair-sas|pair-code|server-proof)\.ts$|account-(?:records|service-fake)\.ts$)/;
const inProtocol = (path: string, protocolRows: ReadonlySet<string>): boolean =>
  protocolRows.has(path) || (path.startsWith("shared/") && !OTHER_PACKAGE.test(path));
/** `import(x)`, `require(x)` and `import.meta.resolve(x)` with a computed name: the walk cannot read where they lead. */
const COMPUTED = /\b(?:import|require)\s*\(\s*(?!["'`])|\bimport\.meta\.resolve(?:Sync)?\s*\(/g;

/** Each import of an hc file that leaves hc and protocol, and each import the walk cannot read. */
function hcLeaks(hc: ReadonlySet<string>, protocolRows: ReadonlySet<string>, source: (path: string) => string | undefined): string[] {
  // only hc files are read, so the walk stops at protocol and does not follow what protocol imports
  const { offenders } = importClosure([...hc], (path) => hc.has(path) ? source(path) : undefined, (path) => hc.has(path) || inProtocol(path, protocolRows));
  const computed = [...hc].flatMap((file) => {
    const code = stripComments(source(file) ?? "");
    return [...code.matchAll(COMPUTED)].map((match) => `${file}:${lineOf(code, match.index)}: an import with a computed name`);
  });
  return [...offenders, ...computed];
}

describe("packages/hc", () => {
  const hc = new Set(rows["packages/hc"]);
  const protocol = new Set(rows["packages/protocol"]);

  it("lists only files that exist", () => {
    fail([...hc, ...protocol].filter((file) => !existsSync(join(repo, file))), `Take these rows out of ${ROWS}: the files are gone or were renamed.`);
  });

  it("imports only its own files and protocol", () => {
    fail(hcLeaks(hc, protocol, (path) => existsSync(join(repo, path)) ? read(path) : undefined),
      `These files become packages/hc, which the terminal screen imports, so they may import only each other and protocol (shared/, and the packages/protocol rows of ${ROWS}). For each line: move the function or type the hc file needs into an hc file and import it from there on both sides, or, when the whole file belongs to hc, add its row to ${ROWS}. A type-only import counts. Never import the server's own code from an hc file.`);
  });

  it("finds a value, a type, a dynamic and a computed import that leave hc, and does not follow protocol", () => {
    const graph: Record<string, string> = {
      "server/herdr-core/a.ts": 'import { b } from "./b.ts";\nimport type { T } from "../conversation.ts";\nimport { p } from "../../shared/protocol.ts";\nimport { m } from "../../shared/relay-mux.ts";',
      "server/herdr-core/b.ts": 'export const b = () => import("../index.ts");\nexport const c = (name: string) => import(name);',
      "shared/protocol.ts": 'import "./account-records.ts";',
    };
    expect(hcLeaks(new Set(["server/herdr-core/a.ts", "server/herdr-core/b.ts"]), new Set(), (path) => graph[path])).toEqual([
      "server/herdr-core/a.ts:2: ../conversation.ts (server/conversation.ts)",
      "server/herdr-core/a.ts:4: ../../shared/relay-mux.ts (shared/relay-mux.ts)",
      "server/herdr-core/b.ts:1: ../index.ts (server/index.ts)",
      "server/herdr-core/b.ts:2: an import with a computed name",
    ]);
  });
});
