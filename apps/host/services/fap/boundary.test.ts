import { describe, expect, it } from "bun:test";
import { HOME, isTestCode, read, relativeImports, repo, SOURCE_EXTENSIONS, under } from "../../../../scripts/source-scan.ts";
import { FOLDERS } from "../../layers.ts";

const FAP = `${HOME.host}/services/fap/`;

/** Every extension Bun loads as source (scripts/source-scan.ts), and for the name check also JSON and Markdown. */
const SOURCE = `**/*.{${SOURCE_EXTENSIONS.map((extension) => extension.slice(1)).join(",")}}`;
const NAMED = `**/*.{${[...SOURCE_EXTENSIONS.map((extension) => extension.slice(1)), "json", "md"].join(",")}}`;

/** The host's agent core: every folder the layer table puts in the agents or panes layer. */
const CORE = Object.entries(FOLDERS).filter(([, layer]) => layer === "agents" || layer === "panes").map(([folder]) => `${HOME.host}/${folder}/`);

/** Each import from the agent core into services/fap, value or type, as `file:line: specifier`. */
function coreReachesFap(sources: readonly { file: string; code: string }[]): string[] {
  return sources
    .filter(({ file }) => CORE.some((folder) => file.startsWith(folder)) && !isTestCode(file))
    .flatMap(({ file, code }) => relativeImports(file, code).filter(({ target }) => target.startsWith(FAP)).map(({ line, specifier }) => `${file}:${line}: ${specifier}`));
}

/** Each file outside services/fap that names omo-harness: the bridge alone knows which program it starts. */
function namesOmoHarness(sources: readonly { file: string; code: string }[]): string[] {
  return sources.filter(({ file, code }) => !file.startsWith(FAP) && /omo-harness/i.test(code)).map(({ file }) => file);
}

describe("the agent link's boundaries", () => {
  it("finds no import of services/fap in the agent core, and reports a planted one", () => {
    for (const planted of ["agents/planted.mjs", "pane-models/planted.js", "panes/planted.cts"]) expect(new Bun.Glob(SOURCE).match(`${HOME.host}/${planted}`)).toBe(true);
    const tree = under([HOME.host], SOURCE).map((file) => ({ file, code: read(file) }));
    expect(CORE).toContain(`${HOME.host}/agents/`);
    expect(CORE).toContain(`${HOME.host}/pane-models/`);
    expect(coreReachesFap(tree)).toEqual([]);
    const planted = [
      { file: `${HOME.host}/agents/planted.ts`, code: "import { hostBridge } from \"../services/fap/bridge.ts\";\n" },
      { file: `${HOME.host}/pane-models/planted.ts`, code: "import type { LinkError } from \"../services/fap/pipe-link.ts\";\n" },
    ];
    expect(coreReachesFap(planted)).toEqual([
      `${HOME.host}/agents/planted.ts:1: ../services/fap/bridge.ts`,
      `${HOME.host}/pane-models/planted.ts:1: ../services/fap/pipe-link.ts`,
    ]);
  });

  it("finds the name omo-harness in apps and packages only under services/fap, and reports a planted one", () => {
    for (const planted of ["packages/fap-link/planted.mjs", `${HOME.host}/panes/planted.jsx`, "packages/fap-link/README.md"]) expect(new Bun.Glob(NAMED).match(planted)).toBe(true);
    const tree = [...under([HOME.host], NAMED), ...new Bun.Glob(`packages/${NAMED}`).scanSync({ cwd: repo })]
      .filter((file) => !file.includes("/node_modules/"))
      .map((file) => ({ file, code: read(file) }));
    expect(tree.some(({ file }) => file.startsWith(FAP))).toBe(true);
    expect(namesOmoHarness(tree)).toEqual([]);
    expect(namesOmoHarness([{ file: `${HOME.host}/panes/planted.ts`, code: "// runs omo-harness link serve" }])).toEqual([`${HOME.host}/panes/planted.ts`]);
  });
});
