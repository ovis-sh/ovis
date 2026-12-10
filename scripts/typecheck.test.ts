import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { repo } from "./source-scan.ts";

/**
 * What `bun run typecheck` promises each environment, shown on a copy of the checkout: each planted use of what an
 * environment lacks fails the project of that environment, and the project of the other environment still builds.
 */
const COPIED = /^(?:packages|apps\/(?:web\/src|host|tui|cli)|scripts)\/|^(?:apps\/web\/)?tsconfig[^/]*\.json$|^package\.json$/;

type Plant = { what: string; file: string; code: string; fails: string; builds?: string; error: string };

const PLANTS: Plant[] = [
  { what: "a package file the server imports uses the DOM", file: "packages/mux/relay-mux.ts", code: "export const planted = () => document.title;",
    fails: "packages/tsconfig.bun.json", builds: "packages/tsconfig.web.json", error: "TS2584" },
  { what: "a package file the browser imports calls Bun", file: "packages/protocol/pane-tokens.ts", code: "export const planted = () => Bun.version;",
    fails: "packages/tsconfig.web.json", builds: "packages/tsconfig.bun.json", error: "TS2868" },
  { what: "server code uses the DOM", file: "apps/host/index.ts", code: "export const planted = () => document.title;",
    fails: "tsconfig.server.json", error: "TS2584" },
  { what: "browser code calls Bun", file: "apps/web/src/main.tsx", code: "export const planted = () => Bun.version;",
    fails: "apps/web/tsconfig.web.json", error: "TS2868" },
  { what: "browser code imports a package file that needs Node", file: "apps/web/src/main.tsx", code: 'import "../../../packages/protocol/user-home.ts";',
    fails: "apps/web/tsconfig.web.json", error: "TS6307" },
  { what: "a browser file the terminal screen imports uses the DOM", file: "apps/web/src/lib/status.ts", code: "export const planted = () => document.title;",
    fails: "apps/tui/tsconfig.json", builds: "apps/web/tsconfig.web.json", error: "TS2584" },
];

const env = { ...process.env, GOGC: "off", GOMEMLIMIT: "4GiB", GOMAXPROCS: "4" };
const tsc = (cwd: string, ...args: string[]) => {
  const result = spawnSync(process.execPath, ["--bun", "tsc", ...args, "--pretty", "false"], { cwd, env, encoding: "utf8" });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
};

describe("bun run typecheck's environments", () => {
  it("fail the project of the environment each planted violation breaks, and only that one", () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-typecheck-plants-"));
    try {
      const tracked = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: repo, encoding: "utf8" }).stdout.split("\0").filter((file) => COPIED.test(file));
      expect(tracked.length).toBeGreaterThan(1000);
      for (const file of tracked) {
        mkdirSync(join(root, dirname(file)), { recursive: true });
        copyFileSync(join(repo, file), join(root, file));
      }
      symlinkSync(join(repo, "node_modules"), join(root, "node_modules"), "dir");
      expect(tsc(root, "-p", "packages/crypto/vendor/paseo-e2ee/tsconfig.json", "--emitDeclarationOnly").status).toBe(0);
      const clean = tsc(root, "-b", "tsconfig.build.json");
      expect(clean.output, "the copy builds before anything is planted").toBe("");
      expect(clean.status).toBe(0);

      for (const plant of PLANTS) {
        const path = join(root, plant.file);
        const before = readFileSync(path, "utf8");
        appendFileSync(path, `\n${plant.code}\n`);
        const failed = tsc(root, "-b", plant.fails);
        const built = plant.builds === undefined ? undefined : tsc(root, "-b", plant.builds);
        writeFileSync(path, before);
        expect([plant.what, failed.status === 0, failed.output.includes(`error ${plant.error}`)], failed.output).toEqual([plant.what, false, true]);
        if (built !== undefined) expect([plant.what, plant.builds, built.status], built.output).toEqual([plant.what, plant.builds, 0]);
      }

      expect(tsc(root, "-b", "tsconfig.build.json").status, "the copy builds again once every plant is taken out").toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 180_000);
});
