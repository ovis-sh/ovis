import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { parse, printParseErrorCode, type ParseError } from "jsonc-parser";
import { repo } from "../source-scan.ts";

/**
 * Every project `bun run typecheck` checks has these four compiler flags on, through its own options or its `extends`
 * chain. A project still without one is listed in scripts/guards/tsconfig-flags.json: exactOptionalPropertyTypes by
 * name, any other flag with the reason it stays off. The list only shrinks: a listed project that has the flag fails
 * until its entry goes, and an unlisted project without it fails until the flag is on.
 */
const FLAGS = ["strict", "noUncheckedIndexedAccess", "verbatimModuleSyntax", "exactOptionalPropertyTypes"] as const;
const RECORD = "scripts/guards/tsconfig-flags.json";

type FlagRecord = {
  /** The projects still without exactOptionalPropertyTypes. */
  withoutExactOptionalPropertyTypes: string[];
  /** The projects still without another of the flags, and why. */
  withoutOtherFlags: Record<string, { flags: string[]; why: string }>;
  /** The tracked tsconfig files `bun run typecheck` does not check, and what does. */
  notRun: Record<string, string>;
};

type Config = { extends?: string | string[]; compilerOptions?: Record<string, unknown>; references?: { path: string }[]; files?: unknown; include?: unknown };

function readConfig(root: string, file: string): Config {
  const errors: ParseError[] = [];
  const config = parse(readFileSync(join(root, file), "utf8"), errors, { allowTrailingComma: true, disallowComments: false }) as Config;
  if (errors.length > 0) throw new SyntaxError(`${file}: ${errors.map(({ error, offset }) => `${printParseErrorCode(error)} at ${offset}`).join(", ")}`);
  return config;
}

/** The tracked tsconfig files under `root`, and new ones git does not ignore. */
function trackedConfigs(root: string): string[] {
  const listed = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" });
  if (listed.status !== 0) throw new Error(`git ls-files failed: ${listed.stderr}`);
  return listed.stdout.split("\0").filter((file) => /(?:^|\/)tsconfig(?:\.[\w-]+)?\.json$/.test(file)).sort();
}

/** The file a reference or an `extends` names: a folder means its tsconfig.json. */
function configAt(from: string, path: string, folderMeansConfig: boolean): string {
  if (!path.startsWith(".")) throw new Error(`${from} extends ${path}: only relative paths are read here`);
  const file = posix.normalize(posix.join(posix.dirname(from), path));
  if (file.endsWith(".json")) return file;
  return folderMeansConfig ? posix.join(file, "tsconfig.json") : `${file}.json`;
}

/** The options `file` checks with, its `extends` chain applied as tsc applies it: the nearer config wins per option. */
function effective(root: string, file: string): { options: Record<string, unknown>; files: unknown; include: unknown } {
  const config = readConfig(root, file);
  const parents = config.extends === undefined ? [] : [config.extends].flat().map((path) => effective(root, configAt(file, path, false)));
  const merged = parents.reduce((base, parent) => ({
    options: { ...base.options, ...parent.options },
    files: parent.files ?? base.files,
    include: parent.include ?? base.include,
  }), { options: {}, files: undefined, include: undefined } as { options: Record<string, unknown>; files: unknown; include: unknown });
  return { options: { ...merged.options, ...config.compilerOptions }, files: config.files ?? merged.files, include: config.include ?? merged.include };
}

/** A solution checks no file of its own (`"files": []`, no include): it only lists the projects it builds. */
const isSolution = (root: string, file: string): boolean => {
  const { files, include } = effective(root, file);
  return Array.isArray(files) && files.length === 0 && include === undefined;
};

/**
 * Every tsconfig `bun run typecheck` reaches: the ones scripts/typecheck.ts names, then their references, which
 * `tsc -b` builds first.
 */
function reached(root: string): string[] {
  const text = readFileSync(join(root, "scripts/typecheck.ts"), "utf8");
  const queue = [...text.matchAll(/"([^"\s]*tsconfig[^"\s]*\.json)"/g)].map((match) => match[1]!);
  const seen = new Set<string>();
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (seen.has(file)) continue;
    seen.add(file);
    for (const { path } of readConfig(root, file).references ?? []) queue.push(configAt(file, path, true));
  }
  return [...seen].sort();
}

/** What is wrong between the projects' flags and the record, one line per change to make. */
function offenders(root: string, record: FlagRecord): string[] {
  const run = reached(root);
  const projects = run.filter((file) => !isSolution(root, file));
  const out: string[] = [];
  for (const project of projects) {
    const { options } = effective(root, project);
    const listed = [
      ...(record.withoutExactOptionalPropertyTypes.includes(project) ? ["exactOptionalPropertyTypes"] : []),
      ...(record.withoutOtherFlags[project]?.flags ?? []),
    ];
    for (const flag of FLAGS) {
      const on = options[flag] === true;
      if (on && listed.includes(flag)) out.push(`${project} has ${flag} on: take it off its list in ${RECORD}, which only shrinks.`);
      if (!on && !listed.includes(flag)) out.push(`${project} lacks ${flag}: turn it on and fix the errors it shows (the record in ${RECORD} takes no new entries).`);
    }
  }
  const entries = [...record.withoutExactOptionalPropertyTypes, ...Object.keys(record.withoutOtherFlags)];
  for (const entry of new Set(entries)) {
    if (!projects.includes(entry)) out.push(`${entry} is listed in ${RECORD}, but bun run typecheck does not check it as a project: remove the entry.`);
  }
  for (const [project, { flags }] of Object.entries(record.withoutOtherFlags)) {
    for (const flag of flags) {
      if (flag === "exactOptionalPropertyTypes" || !FLAGS.includes(flag as (typeof FLAGS)[number])) out.push(`${project} lists ${flag} under withoutOtherFlags in ${RECORD}: list only ${FLAGS.slice(0, 3).join(", ")} there.`);
    }
  }
  const tracked = trackedConfigs(root);
  for (const file of tracked) {
    if (!run.includes(file) && record.notRun[file] === undefined) out.push(`${file} is a tsconfig bun run typecheck does not reach: check it from scripts/typecheck.ts, or say under notRun in ${RECORD} what checks it.`);
  }
  for (const file of Object.keys(record.notRun)) {
    if (run.includes(file) || !tracked.includes(file)) out.push(`${file} is under notRun in ${RECORD}, but bun run typecheck reaches it or it is gone: remove the entry.`);
  }
  return out;
}

const readRecord = (root: string): FlagRecord => JSON.parse(readFileSync(join(root, RECORD), "utf8")) as FlagRecord;

describe("the typecheck projects' compiler flags", () => {
  it(`are on in every project, but for what ${RECORD} lists`, () => {
    const projects = reached(repo).filter((file) => !isSolution(repo, file));
    // the read found the projects the build and the two checks name, the leaves' own included
    for (const project of ["tsconfig.json", "tsconfig.tools.json", "tsconfig.server.json", "packages/fap-link/tsconfig.json"]) expect(projects).toContain(project);
    expect(offenders(repo, readRecord(repo))).toEqual([]);
  });

  describe("on a planted checkout", () => {
    const FILES: Record<string, string> = {
      "scripts/typecheck.ts": 'await run(["-b", "tsconfig.build.json"]);\nfor (const [project] of [["tsconfig.json", "base"]]) await run(["-p", project!]);\n',
      // JSONC, as tsc reads it: a comment and a trailing comma
      "tsconfig.json": '// the base\n{ "compilerOptions": { "strict": true, "noUncheckedIndexedAccess": true, "verbatimModuleSyntax": true, }, "include": ["a", "b"] }\n',
      "tsconfig.build.json": '{ "files": [], "references": [{ "path": "./a" }, { "path": "./b/tsconfig.b.json" }] }\n',
      "a/tsconfig.json": '{ "extends": "../tsconfig.json", "compilerOptions": { "exactOptionalPropertyTypes": true }, "include": ["."] }\n',
      "b/tsconfig.b.json": '{ "extends": "../tsconfig", "include": ["."] }\n',
      "stray/tsconfig.json": "{}\n",
      // named like a tsconfig, but not one: this guard's own record
      [RECORD]: "{}\n",
    };
    const CLEAN: FlagRecord = {
      withoutExactOptionalPropertyTypes: ["b/tsconfig.b.json", "tsconfig.json"],
      withoutOtherFlags: {},
      notRun: { "stray/tsconfig.json": "checked by its own job" },
    };
    const planted = (files: Record<string, string>, record: FlagRecord): string[] => {
      const root = mkdtempSync(join(tmpdir(), "ovis-tsconfig-flags-"));
      try {
        for (const [file, text] of Object.entries(files)) {
          mkdirSync(join(root, dirname(file)), { recursive: true });
          writeFileSync(join(root, file), text);
        }
        expect(spawnSync("git", ["init", "-q"], { cwd: root }).status).toBe(0);
        return offenders(root, record);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    };

    it("passes as recorded, its extends chains and references followed", () => {
      expect(planted(FILES, CLEAN)).toEqual([]);
    });

    it("fails a listed project that already has exactOptionalPropertyTypes", () => {
      expect(planted(FILES, { ...CLEAN, withoutExactOptionalPropertyTypes: [...CLEAN.withoutExactOptionalPropertyTypes, "a/tsconfig.json"] }))
        .toEqual([`a/tsconfig.json has exactOptionalPropertyTypes on: take it off its list in ${RECORD}, which only shrinks.`]);
    });

    it("fails an unlisted project without exactOptionalPropertyTypes", () => {
      expect(planted(FILES, { ...CLEAN, withoutExactOptionalPropertyTypes: ["tsconfig.json"] }))
        .toEqual([`b/tsconfig.b.json lacks exactOptionalPropertyTypes: turn it on and fix the errors it shows (the record in ${RECORD} takes no new entries).`]);
    });

    it("fails a project that turns another flag off unlisted, and a listed one that has it", () => {
      const off = { ...FILES, "b/tsconfig.b.json": '{ "extends": "../tsconfig.json", "compilerOptions": { "verbatimModuleSyntax": false }, "include": ["."] }\n' };
      expect(planted(off, CLEAN)).toEqual([`b/tsconfig.b.json lacks verbatimModuleSyntax: turn it on and fix the errors it shows (the record in ${RECORD} takes no new entries).`]);
      expect(planted(off, { ...CLEAN, withoutOtherFlags: { "b/tsconfig.b.json": { flags: ["verbatimModuleSyntax"], why: "planted" } } })).toEqual([]);
      expect(planted(FILES, { ...CLEAN, withoutOtherFlags: { "b/tsconfig.b.json": { flags: ["verbatimModuleSyntax"], why: "planted" } } }))
        .toEqual([`b/tsconfig.b.json has verbatimModuleSyntax on: take it off its list in ${RECORD}, which only shrinks.`]);
    });

    it("fails a tsconfig typecheck does not reach unless notRun says what checks it, and stale entries", () => {
      expect(planted(FILES, { ...CLEAN, notRun: {} }))
        .toEqual([`stray/tsconfig.json is a tsconfig bun run typecheck does not reach: check it from scripts/typecheck.ts, or say under notRun in ${RECORD} what checks it.`]);
      expect(planted(FILES, { ...CLEAN, withoutExactOptionalPropertyTypes: [...CLEAN.withoutExactOptionalPropertyTypes, "gone/tsconfig.json"], notRun: { ...CLEAN.notRun, "a/tsconfig.json": "planted" } })).toEqual([
        `gone/tsconfig.json is listed in ${RECORD}, but bun run typecheck does not check it as a project: remove the entry.`,
        `a/tsconfig.json is under notRun in ${RECORD}, but bun run typecheck reaches it or it is gone: remove the entry.`,
      ]);
    });
  });
});
