import { describe, expect, it } from "bun:test";
import { HOME, read, relativeImports, repo, SOURCE_EXTENSIONS, stripComments } from "../../../../scripts/source-scan.ts";
import { FOLDERS } from "../../layers.ts";

const FAP = `${HOME.host}/services/fap`;

/** The host's agent core: every folder the layer table puts in the agents or panes layer. */
const CORE = Object.entries(FOLDERS).filter(([, layer]) => layer === "agents" || layer === "panes").map(([folder]) => `${HOME.host}/${folder}/`);

/** Every tracked file under these folders, tests and fixtures included: what git holds is what a build can load. */
function tracked(...folders: string[]): string[] {
  const listed = Bun.spawnSync(["git", "ls-files", "-z", "--", ...folders], { cwd: repo, stdout: "pipe", stderr: "pipe" });
  if (listed.exitCode !== 0) throw new Error(`git ls-files failed: ${listed.stderr.toString()}`);
  return listed.stdout.toString().split("\0").filter((file) => file !== "");
}

const isSource = (file: string): boolean => SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension));

/** A file's text, or undefined for one that is not text (a NUL in it). */
function text(file: string): string | undefined {
  const content = read(file);
  return content.includes("\0") ? undefined : content;
}

/** Each relative import from these files into `prefix` (the folder itself, its index, or a file in it), as `file:line: specifier`. */
function importsInto(sources: readonly { file: string; code: string }[], prefix: string): string[] {
  return sources.flatMap(({ file, code }) => relativeImports(file, code)
    .filter(({ target }) => target === prefix || target.startsWith(`${prefix}/`))
    .map(({ line, specifier }) => `${file}:${line}: ${specifier}`));
}

/**
 * Each file of the agent core that reaches services/fap: by an import the parser reads, or by naming the folder at all
 * outside a comment (`import x = require(...)`, `module.require`, an absolute path, a string built for a dynamic import).
 * The core has no reason to name the bridge's folder in any form.
 */
function coreReachesFap(sources: readonly { file: string; code: string }[]): string[] {
  const inCore = sources.filter(({ file }) => CORE.some((folder) => file.startsWith(folder)));
  const named = inCore.filter(({ code }) => /services\/fap\b/.test(stripComments(code))).map(({ file }) => `${file}: names services/fap`);
  return [...new Set([...importsInto(inCore, FAP), ...named])];
}

/** Each file outside services/fap that names omo-harness: the bridge alone knows which program it starts. */
function namesOmoHarness(sources: readonly { file: string; code: string }[]): string[] {
  return sources.filter(({ file, code }) => !file.startsWith(`${FAP}/`) && /omo-harness/i.test(code)).map(({ file }) => file);
}

describe("the agent link's boundaries", () => {
  const core = tracked(...CORE).filter(isSource).map((file) => ({ file, code: read(file) }));

  it("reads every folder of the agent core, and parses its imports", () => {
    expect(CORE).toContain(`${HOME.host}/agents/`);
    expect(CORE).toContain(`${HOME.host}/pane-models/`);
    for (const folder of CORE) expect([folder, core.filter(({ file }) => file.startsWith(folder)).length > 0]).toEqual([folder, true]);
    // the agents layer imports its own files: a scan that read nothing, or a parser that found nothing, would find none
    expect(importsInto(core, `${HOME.host}/agents`).length).toBeGreaterThan(0);
  });

  it("finds no file of the agent core reaching services/fap, and reports each planted way", () => {
    expect(coreReachesFap(core)).toEqual([]);
    const planted = [
      { file: `${HOME.host}/agents/a.ts`, code: "import { hostBridge } from \"../services/fap/bridge.ts\";\n" },
      { file: `${HOME.host}/pane-models/b.ts`, code: "import type { LinkError } from \"../services/fap/pipe-link.ts\";\n" },
      { file: `${HOME.host}/panes/c.mjs`, code: "export * from \"../services/fap\";\n" },
      { file: `${HOME.host}/dialogs/d.test.ts`, code: "import bridge = require(\"../services/fap/bridge.ts\");\n" },
      { file: `${HOME.host}/approvals/e.ts`, code: "const load = () => import(`/repo/apps/host/services/fap/${'bridge'}.ts`);\n" },
      { file: `${HOME.host}/agents/f.ts`, code: "// a note on services/fap is not a use of it\nexport const f = 1;\n" },
    ];
    expect(coreReachesFap(planted)).toEqual([
      `${HOME.host}/agents/a.ts:1: ../services/fap/bridge.ts`,
      `${HOME.host}/pane-models/b.ts:1: ../services/fap/pipe-link.ts`,
      `${HOME.host}/panes/c.mjs:1: ../services/fap`,
      `${HOME.host}/agents/a.ts: names services/fap`,
      `${HOME.host}/pane-models/b.ts: names services/fap`,
      `${HOME.host}/panes/c.mjs: names services/fap`,
      `${HOME.host}/dialogs/d.test.ts: names services/fap`,
      `${HOME.host}/approvals/e.ts: names services/fap`,
    ]);
  });

  it("finds the name omo-harness in apps/host and packages only under services/fap, in a file of any kind", () => {
    const tree = tracked(HOME.host, "packages").flatMap((file) => {
      const code = text(file);
      return code === undefined ? [] : [{ file, code }];
    });
    // the scan reads files of every kind, and the bridge itself is among them
    expect(tree.some(({ file }) => file.startsWith("packages/"))).toBe(true);
    expect(tree.some(({ file }) => !isSource(file) && !file.endsWith(".json") && !file.endsWith(".md"))).toBe(true);
    expect(tree.filter(({ file, code }) => file.startsWith(`${FAP}/`) && /omo-harness/i.test(code)).length).toBeGreaterThan(0);
    expect(namesOmoHarness(tree)).toEqual([]);
    expect(namesOmoHarness([
      { file: `${HOME.host}/panes/planted.ts`, code: "// runs omo-harness link serve" },
      { file: "packages/fap-link/config.toml", code: "command = \"omo-harness\"" },
      { file: `${FAP}/bridge.ts`, code: "// omo-harness" },
    ])).toEqual([`${HOME.host}/panes/planted.ts`, "packages/fap-link/config.toml"]);
  });
});
