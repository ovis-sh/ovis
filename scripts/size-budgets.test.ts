import { describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkAsar, checkInitialJs, initialChunks, loadBudgets, type Budgets, type Manifest } from "./size-budgets.ts";

// a manifest of the shape `vite build apps/web --manifest` writes: the page's entry, a chunk it imports statically
// (and one that chunk imports), and a lazy surface the entry only imports dynamically
const MANIFEST: Manifest = {
  "index.html": { file: "assets/index-a.js", isEntry: true, imports: ["_runtime-b.js"], dynamicImports: ["src/Settings.tsx"], css: ["assets/index-a.css"] },
  "_runtime-b.js": { file: "assets/runtime-b.js", imports: ["_shared-c.js"] },
  "_shared-c.js": { file: "assets/shared-c.js" },
  "src/Settings.tsx": { file: "assets/Settings-d.js", isDynamicEntry: true, imports: ["_shared-c.js"] },
};

const BUDGETS: Budgets = {
  initialJs: { comment: "fixture", rawBytes: 1000, gzipBytes: 1000 },
  appAsar: { comment: "fixture", bytes: 1000 },
};

function dist(files: Record<string, string>, manifest: Manifest | null = MANIFEST): string {
  const dir = mkdtempSync(join(tmpdir(), "size-budgets-"));
  mkdirSync(join(dir, "assets"));
  if (manifest) {
    mkdirSync(join(dir, ".vite"));
    writeFileSync(join(dir, ".vite", "manifest.json"), JSON.stringify(manifest));
  }
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

const small = { "assets/index-a.js": "a".repeat(100), "assets/runtime-b.js": "b".repeat(50), "assets/shared-c.js": "c".repeat(25), "assets/Settings-d.js": "d".repeat(5000) };

describe("size budgets", () => {
  test("the initial chunks are the entry and everything it imports statically, not what it imports lazily", () => {
    expect(initialChunks(MANIFEST)).toEqual(["assets/index-a.js", "assets/runtime-b.js", "assets/shared-c.js"]);
  });

  test("a manifest whose entry imports a key it does not hold is refused", () => {
    expect(() => initialChunks({ "index.html": { file: "assets/index-a.js", isEntry: true, imports: ["_gone.js"] } })).toThrow("_gone.js");
  });

  test("passes under the limits, counting raw and gzip bytes of the initial chunks alone", () => {
    const dir = dist(small);
    try {
      const result = checkInitialJs(dir, BUDGETS);
      const gzip = ["a".repeat(100), "b".repeat(50), "c".repeat(25)].reduce((sum, text) => sum + gzipSync(text).length, 0);
      expect(result.over).toEqual([]);
      expect(result.rows).toEqual([
        { name: "initial JS (raw)", measured: 175, limit: 1000 },
        { name: "initial JS (gzip)", measured: gzip, limit: 1000 },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("fails over a limit, naming the item and the budget to raise", () => {
    const dir = dist({ ...small, "assets/index-a.js": "x".repeat(2000) });
    try {
      const result = checkInitialJs(dir, BUDGETS);
      expect(result.over).toEqual(["initial JS (raw)"]);
      expect(result.lines.join("\n")).toContain("initialJs.rawBytes");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("refuses a build with no manifest or with a chunk the manifest names missing", () => {
    const bare = dist(small, null);
    const partial = dist({ "assets/index-a.js": "a" });
    try {
      expect(() => checkInitialJs(bare, BUDGETS)).toThrow("--manifest");
      expect(() => checkInitialJs(partial, BUDGETS)).toThrow("assets/runtime-b.js");
    } finally {
      rmSync(bare, { recursive: true, force: true });
      rmSync(partial, { recursive: true, force: true });
    }
  });

  test("measures app.asar against its limit, and refuses a missing one", () => {
    const dir = mkdtempSync(join(tmpdir(), "size-budgets-asar-"));
    try {
      writeFileSync(join(dir, "under.asar"), Buffer.alloc(999));
      writeFileSync(join(dir, "over.asar"), Buffer.alloc(1001));
      expect(checkAsar(join(dir, "under.asar"), BUDGETS)).toMatchObject({ over: [], rows: [{ name: "app.asar", measured: 999, limit: 1000 }] });
      expect(checkAsar(join(dir, "over.asar"), BUDGETS).over).toEqual(["app.asar"]);
      expect(() => checkAsar(join(dir, "missing.asar"), BUDGETS)).toThrow("missing.asar");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the command exits 1 over a limit or with no build output, and 0 under", () => {
    const dir = mkdtempSync(join(tmpdir(), "size-budgets-cli-"));
    const run = (...args: string[]) => Bun.spawnSync([process.execPath, join(import.meta.dir, "size-budgets.ts"), ...args], { stdout: "pipe", stderr: "pipe" });
    try {
      writeFileSync(join(dir, "budgets.json"), JSON.stringify(BUDGETS));
      writeFileSync(join(dir, "app.asar"), Buffer.alloc(10));
      writeFileSync(join(dir, "big.asar"), Buffer.alloc(5000));
      expect(run("asar", join(dir, "app.asar"), "--budgets", join(dir, "budgets.json")).exitCode).toBe(0);
      const over = run("asar", join(dir, "big.asar"), "--budgets", join(dir, "budgets.json"));
      expect([over.exitCode, over.stderr.toString()]).toEqual([1, expect.stringContaining("app.asar")]);
      expect(run("web", join(dir, "no-dist"), "--budgets", join(dir, "budgets.json")).exitCode).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the repository's budget file holds a positive limit for every item", () => {
    const budgets = loadBudgets();
    for (const limit of [budgets.initialJs.rawBytes, budgets.initialJs.gzipBytes, budgets.appAsar.bytes]) expect(limit).toBeGreaterThan(0);
  });
});
