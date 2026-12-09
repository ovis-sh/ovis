import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const MOVER = join(import.meta.dir, "server-move.ts");
const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

const LAYERS = `export const LAYERS = ["platform", "herdr", "agents", "panes", "services", "core", "routes", "entry"] as const;
export const FOLDERS: Record<string, string> = { platform: "platform", panes: "panes", "": "entry" };
export const TOP_LEVEL = ["index.ts", "worker.ts", "layers.ts"];
export const PENDING: Record<string, string> = {
  "widget.ts": "platform",
  "gadget.ts": "panes",
};
`;

/** A small repository: two files to move, one with a test, and everything that names them. */
const FILES: Record<string, string> = {
  "server/layers.ts": LAYERS,
  "server/index.ts": 'import { widget } from "./widget.ts";\nexport const started = widget();\n',
  "server/worker.ts": "export {};\n",
  "server/data.json": "{}\n",
  "server/fixtures/w.txt": "w\n",
  "server/widget.ts": [
    'import { join } from "node:path";',
    'import { gadget } from "./gadget.ts";',
    'export const fixture = join(import.meta.dir, "fixtures", "w.txt");',
    'export const data = new URL("./data.json", import.meta.url);',
    "export const here = import.meta.dir;",
    "export const widget = () => gadget;",
    "",
  ].join("\n"),
  "server/widget.test.ts": 'import { mock } from "bun:test";\nmock.module("./gadget.ts", () => ({ gadget: 2 }));\nimport { widget } from "./widget.ts";\nwidget();\n',
  "server/gadget.ts": "export const gadget = 1;\n",
  ".github/workflows/ci.yml": "on:\n  pull_request:\n    paths:\n      - 'server/widget.ts'\n      - 'server/gad*'\n",
  ".claude/skills/verify-widget/pins.json": '{\n  "server/widget.ts#widget": "5f2b"\n}\n',
  "scripts/ratchets/long-files.json": '{\n  "limit": 1500,\n  "files": {\n    "server/gadget.ts": 1600\n  }\n}\n',
  "scripts/ratchets/import-cycles.json": '[\n  [\n    "server/gadget.ts",\n    "server/index.ts"\n  ]\n]\n',
  "scripts/build.ts": 'import { join } from "node:path";\nexport const source = (root: string) => join(root, "server", "widget.ts");\n',
  "docs/widget.md": "The [widget](../server/widget.ts) reads `server/gadget.ts`.\n",
  "CHANGELOG.md": "- server/widget.ts learned a trick.\n",
};

function repoOf(files: Record<string, string>): string {
  mkdirSync(tmpdir(), { recursive: true });
  const root = mkdtempSync(join(tmpdir(), "server-move-"));
  roots.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  return root;
}

function git(root: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString();
}

function move(root: string, ...folders: string[]): { code: number; out: string } {
  const run = Bun.spawnSync([process.execPath, MOVER, ...folders, "--root", root], { stdout: "pipe", stderr: "pipe" });
  return { code: run.exitCode, out: run.stdout.toString() + run.stderr.toString() };
}

/** The tree the working copy holds, as git would commit it. */
const tree = (root: string): string => { git(root, "add", "-A"); return git(root, "write-tree").trim(); };
const read = (root: string, file: string): string => readFileSync(join(root, file), "utf8");

describe("server-move", () => {
  it("moves a folder's files with their tests, rewrites what names them, and deletes their rows", () => {
    const root = repoOf(FILES);
    const first = move(root, "platform");
    expect(first.out).toContain("moved 2 files (1 tests) for platform");
    expect(git(root, "status", "--short", "--", "server/platform")).toContain("server/platform/widget.test.ts");
    expect(read(root, "server/platform/widget.ts")).toContain('from "../gadget.ts"');

    const second = move(root, "panes");
    expect(second.code).toBe(0);
    expect(read(root, "server/platform/widget.ts")).toBe([
      'import { join } from "node:path";',
      'import { gadget } from "../panes/gadget.ts";',
      'export const fixture = join(import.meta.dir, "../fixtures/w.txt");',
      'export const data = new URL("../data.json", import.meta.url);',
      "export const here = import.meta.dir;",
      "export const widget = () => gadget;",
      "",
    ].join("\n"));
    expect(read(root, "server/platform/widget.test.ts")).toContain('mock.module("../panes/gadget.ts"');
    expect(read(root, "server/index.ts")).toContain('from "./platform/widget.ts"');
    expect(read(root, ".github/workflows/ci.yml")).toContain("- 'server/platform/widget.ts'\n      - 'server/panes/gad*'");
    expect(read(root, ".claude/skills/verify-widget/pins.json")).toContain('"server/platform/widget.ts#widget": "5f2b"');
    expect(read(root, "scripts/ratchets/long-files.json")).toContain('"server/panes/gadget.ts": 1600');
    expect(JSON.parse(read(root, "scripts/ratchets/import-cycles.json"))).toEqual([["server/index.ts", "server/panes/gadget.ts"]]);
    expect(read(root, "scripts/build.ts")).toContain('join(root, "server", "platform", "widget.ts")');
    expect(read(root, "docs/widget.md")).toBe("The [widget](../server/platform/widget.ts) reads `server/panes/gadget.ts`.\n");
    expect(read(root, "CHANGELOG.md")).toBe(FILES["CHANGELOG.md"]!);
    expect(read(root, "server/layers.ts")).toContain("export const PENDING: Record<string, string> = {\n};\n");
  });

  it("lists what it cannot rewrite, and leaves it as written", () => {
    const root = repoOf(FILES);
    const { code, out } = move(root, "platform", "panes");
    expect(code).toBe(2);
    expect(out).toContain("check by hand (1):\n  server/platform/widget.ts:5: import.meta.dir used in a way this tool does not read");
  });

  it("changes nothing on a second run, and gives the same tree in waves as in one run", () => {
    const waves = repoOf(FILES);
    move(waves, "platform");
    move(waves, "panes");
    const once = repoOf(FILES);
    move(once, "platform", "panes");
    expect(tree(waves)).toBe(tree(once));
    const again = move(once, "platform", "panes");
    expect(again.code).toBe(0);
    expect(again.out).toContain("moved 0 files");
    expect(tree(once)).toBe(tree(waves));
  });

  it("refuses a file that names a thread's entry from its own place, and changes nothing", () => {
    const root = repoOf({
      ...FILES,
      "server/layers.ts": LAYERS.replace('"widget.ts": "platform",', '"widget.ts": "platform",\n  "pool.ts": "platform",'),
      "server/pool.ts": 'export const worker = new URL("./worker.ts", import.meta.url);\n',
    });
    const before = tree(root);
    const { code, out } = move(root, "platform");
    expect(code).toBe(1);
    expect(out).toContain('server/pool.ts:1 names the thread entry server/worker.ts from its own place');
    expect(out).toContain('ask threadEntry("worker.ts") of server/entries.ts');
    expect(tree(root)).toBe(before);
  });

  it("refuses a row whose file is gone", () => {
    const root = repoOf({ ...FILES, "server/layers.ts": LAYERS.replace('"widget.ts": "platform",', '"widget.ts": "platform",\n  "gone.ts": "platform",') });
    const { code, out } = move(root, "platform");
    expect(code).toBe(1);
    expect(out).toContain("server/layers.ts PENDING names server/gone.ts, which is not here: delete the row.");
  });
});
