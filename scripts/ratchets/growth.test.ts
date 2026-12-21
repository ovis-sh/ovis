import { describe, expect, it } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withTempDir } from "../../packages/protocol/fs-test-helpers.ts";
import { HOME } from "../source-scan.ts";
import * as measure from "./measure.ts";
import { gitIn } from "./count-moves.ts";
import { lineReport, netLines } from "./net-lines.ts";
import { raised, tooLong } from "./sizes.ts";

const { host, web, scripts, shared, native } = HOME;

describe("growth measurements", () => {
  it("measures UTF-8 bytes and physical lines, including tests, and source line length without CRLF", () => withTempDir("sizes-", (root) => {
    const src = `${scripts}/example.ts`, test = `${scripts}/example.test.ts`;
    mkdirSync(join(root, scripts));
    writeFileSync(join(root, src), "aé\r\nx\r\n");
    writeFileSync(join(root, test), "a\nb");
    const sizes = measure.fileLengths(["scripts"], root);
    expect(sizes.lengths.get(test)).toBe(2);
    expect(sizes.bytes.get(test)).toBe(3);
    expect(sizes.longestLine.has(test)).toBe(false);
    expect(sizes.lengths.get(src)).toBe(2);
    expect(sizes.bytes.get(src)).toBe(8);
    expect(sizes.longestLine.get(src)).toBe(2);
  }));

  it("reads native code and distinguishes native tests", () => withTempDir("sizes-", (root) => {
    mkdirSync(join(root, native, "Tests"), { recursive: true });
    writeFileSync(join(root, native, "Main.java"), "class Main {}");
    writeFileSync(join(root, native, "Tests", "MainTests.swift"), "test\n");
    const sizes = measure.fileLengths(["native"], root);
    expect(sizes.longestLine.get(`${native}/Main.java`)).toBe(13);
    expect(sizes.bytes.get(`${native}/Tests/MainTests.swift`)).toBe(5);
    expect(sizes.longestLine.size).toBe(1);
  }));

  it("counts each catalog ID in membership arrays and sets, including stored sets, only outside its own folder", () => {
    const code = [
      '(["codex", "claude", "unknown"] as const).includes(agent);',
      'new Set(["pi"]).has(agent);',
      'const selected = new Set<string>(["omo", "omp"]);',
      'if (selected.has(agent)) act();',
      'const unrelated = ["gemini"]; log("pi");',
      '// ["codex"].includes(agent)',
      'const example = \'new Set(["codex"])\';',
    ].join("\n");
    expect(measure.agentNameSites(`${web}/view.ts`, code).map(({ agent, line }) => [agent, line])).toEqual([
      ["codex", 1], ["claude", 1], ["pi", 2], ["omo", 3], ["omp", 3],
    ]);
    expect(measure.agentNameSites(`${host}/agents/codex/own.ts`, code).map(({ agent }) => agent)).toEqual(["claude", "pi", "omo", "omp"]);
    expect(measure.agentNameSites(`${host}/feature.test.ts`, code)).toEqual([]);
  });

  it("counts a local membership array once, even when several includes calls or a Set use it", () => {
    const code = [
      'const selected = ["pi", "omo"] as const;',
      'const extra = ["claude"];',
      'const labels = ["codex"];',
      'function accepts(agent: string) { return selected.includes(agent) || new Set(extra).has(agent); }',
      'function other(labels: string[]) { return labels.includes("other"); }',
      'if ((selected as readonly string[]).includes(agent)) open();',
    ].join("\n");
    expect(measure.agentNameSites(`${web}/view.ts`, code).map(({ agent, line }) => [agent, line])).toEqual([
      ["pi", 1], ["omo", 1], ["claude", 2],
    ]);
  });

  it("points to the longest source line with its one-based line number", () => withTempDir("line-", (root) => {
    const file = `${scripts}/feature.ts`;
    mkdirSync(join(root, scripts));
    writeFileSync(join(root, file), "start\r\n" + "a".repeat(402) + "\r\n" + "b".repeat(410));
    const sizes = measure.fileLengths(["scripts"], root);
    expect(tooLong(sizes.longestLine, { limit: 400, files: {} }, "characters", sizes.longestLineAt))
      .toEqual([`${file}:3: 410 characters, the limit 400`]);
  }));

  it("exempts generated output from line width while retaining its lines and bytes", () => withTempDir("generated-", (root) => {
    const file = `${scripts}/themes.generated.ts`;
    mkdirSync(join(root, scripts));
    writeFileSync(join(root, file), "x".repeat(500));
    const sizes = measure.fileLengths(["scripts"], root);
    expect(sizes.longestLine.has(file)).toBe(false);
    expect(sizes.lengths.get(file)).toBe(1);
    expect(sizes.bytes.get(file)).toBe(500);
  }));

  it("counts literal comparisons in either order and case labels, ignoring comments, strings and unrelated values", () => {
    const file = `${web}/view.tsx`;
    const code = [
      'if (id === "codex" || \'claude\' != id) open();',
      'switch (id) { case `dsh-tui`: break; }',
      'if (id == /* comment */ ("prime-agent" as const) || "qwen" !== id) close();',
      '// id === "omo"',
      'const text = \'case "pi":\'; const re = /id === "pi"/;',
      'const label = "pi"; if (id === "other") close();',
    ].join("\n");
    expect(measure.agentNameSites(file, code).map(({ agent, line }) => [agent, line])).toEqual([
      ["codex", 1], ["claude", 1], ["dsh-tui", 2], ["prime-agent", 3], ["qwen", 3],
    ]);
  });

  it("allows only the named agent's own folder, the registry, the catalog and test code", () => {
    const agents = `${host}/agents`;
    const sites = (file: string) => measure.agentNameSites(file, 'id === "codex" || id === "dsh-tui" || id === "prime-agent"').map((site) => site.agent);
    expect(sites(`${agents}/codex/own.ts`)).toEqual(["dsh-tui", "prime-agent"]);
    expect(sites(`${agents}/dsh/own.ts`)).toEqual(["codex", "prime-agent"]);
    expect(sites(`${agents}/prime/own.ts`)).toEqual(["codex", "dsh-tui"]);
    expect(sites(`${agents}/common/util.ts`)).toHaveLength(3);
    expect(sites(`${agents}/agent-driver.ts`)).toEqual([]);
    expect(sites(`${shared}/agent-catalog.ts`)).toEqual([]);
    expect(sites(`${host}/feature.test.ts`)).toEqual([]);
  });
});

describe("size ceilings", () => {
  const test = `${host}/suite.test.ts`, source = `${host}/file.ts`;
  const record = {
    limit: 1500, roles: ["host"], files: { [test]: 1700 },
    bytes: { limit: 65536, testLimit: 131072, files: { [source]: 70000, [test]: 150000 } },
    longestLine: { limit: 200, files: { [source]: 250 } },
  };

  for (const [what, rule, path, limit, old] of [
    ["test lines", record, test, 1500, 1700],
    ["source bytes", record.bytes, source, 65536, 70000],
    ["test bytes", record.bytes, test, 131072, 150000],
    ["source line length", record.longestLine, source, 200, 250],
  ] as const) {
    it(`rejects new and growing offenders for ${what}, permits unchanged and shrinking files`, () => {
      const fresh = path.replace(host, web);
      const offenders = (file: string, value: number) => tooLong(new Map([[file, value]]), rule, what);
      expect(offenders(fresh, limit)).toEqual([]);
      expect(offenders(fresh, limit + 1)).toHaveLength(1);
      expect(offenders(path, old + 1)).toHaveLength(1);
      expect(offenders(path, old)).toEqual([]);
      expect(offenders(path, old - 1)).toEqual([]);
    });
  }

  it("introduces test and byte entries once, then protects every limit and entry against raises and copies", () => {
    const legacy = { limit: 1500, roles: ["host"], files: {} };
    expect(raised(record, legacy, new Map())).toEqual([]);
    expect(raised({ ...record, files: { [source]: 1700 } }, legacy, new Map())).toHaveLength(1);
    const inflated = {
      ...record, files: { [test]: 1701 },
      bytes: { ...record.bytes, testLimit: 131073, files: { [test]: 150001 } },
      longestLine: { ...record.longestLine, limit: 201, files: { [source]: 251 } },
    };
    expect(raised(inflated, record, new Map())).toHaveLength(5);
    const to = `${host}/next.ts`;
    const moved = { ...record, bytes: { ...record.bytes, files: { [to]: 70000 } } };
    expect(raised(moved, record, new Map([[to, source]]))).toEqual([]);
    expect(raised({ ...record, bytes: { ...record.bytes, files: { ...record.bytes.files, [to]: 70000 } } }, record, new Map([[to, source]])))
      .toEqual([expect.stringContaining("both take")]);
  });
});

describe("pull request net lines", () => {
  it("totals additions and deletions by area, with raw paths, binary changes and non-code files", () => {
    const diff = [
      `7\t2\t${host}/file.ts`, `1\t9\t${host}/gone.ts`, `5\t0\t${host}/suite.test.ts`, `4\t3\t${web}/a\tb.tsx`,
      `-\t-\t${web}/binary.ts`, `7\t0\t${host}/README.md`, `0\t2\t${native}/Tests/ViewTests.swift`, "",
    ].join("\0");
    expect(Object.fromEntries(netLines(diff))).toEqual({
      [host]: { source: -3, tests: 5 }, [web]: { source: 1, tests: 0 }, [native]: { source: 0, tests: -2 },
    });
  });

  it("charges a move to both areas and reports a missing base without failing", () => withTempDir("lines-", (root) => {
    const git = (...args: string[]) => {
      const result = gitIn(root, ...args);
      expect(result.status).toBe(0);
      return result.stdout.trim();
    };
    git("init", "-q");
    git("config", "user.name", "check");
    git("config", "user.email", "check@example.invalid");
    mkdirSync(join(root, host), { recursive: true });
    writeFileSync(join(root, host, "file.ts"), "one\ntwo\n");
    git("add", ".");
    git("commit", "-qm", "original");
    const base = git("rev-parse", "HEAD");
    mkdirSync(join(root, web), { recursive: true });
    git("mv", `${host}/file.ts`, `${web}/file.test.ts`);
    git("commit", "-qm", "move to tests");
    const report = lineReport(base, root).replaceAll(/ +/g, " ");
    expect(report).toContain(`${host} -2 0`);
    expect(report).toContain(`${web} 0 +2`);
    expect(lineReport("unavailable", root)).toContain("unavailable");
    expect(lineReport(undefined, root)).toContain("unavailable");
  }));
});
