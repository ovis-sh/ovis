/**
 * The browser scripts a pull request's own CI run takes, for ci.yml's Detect changes: those scripts/browser-checks.ts
 * relates to its changed paths, which are read from stdin, one a line.
 *
 *   git diff --no-renames --name-only HEAD^1 HEAD | bun scripts/ci-browser-select.ts
 *
 * Prints `scripts=<a,b>` and `parts=[1,2]` for the job that runs every script but the UI suites (those run on every
 * change that can reach the browser jobs), or nothing when that job is to run them all. It is a judgement, not a proof:
 * what it leaves out and the change broke fails in the merge queue, which runs every script before anything merges.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CLIENT_CODE, findBrowserChecks } from "./browser-checks.ts";
import { importClosure, serialBrowserScripts, timingEstimate } from "./ci-browser-parallel.ts";
import { CI_BROWSER_SHARDS } from "./release-ci-reuse.ts";
import { uiSuites } from "./soak-part.ts";

const REPO = join(import.meta.dir, "..");
const TEST = /\.test\.[cm]?[jt]sx?$/;
const SERVER = /^(?:apps\/host|server|packages\/hc)\//;

/**
 * Folders whose files reach a browser script in a way scripts/browser-checks.ts follows (an import, a feature's name, a
 * shared token) or not at all. A path anywhere else takes every script: the dependencies, the toolchain, the demo, the
 * Rust PTY host, and a folder that is new here.
 */
const PLACED = /^(?:apps\/(?:cli|host|mobile|push-relay|relay|web\/src)|packages|server|scripts|docs|skills|formal|changelog\.d|ovis-site|\.claude|\.github)\/|^[^/]+\.md$|^(?:LICENSE|install\.(?:sh|ps1)|\.coderabbit\.yaml)$/;

/** What every script runs on all the same: the workflow and its setup, the scripts' list and their times, and the tools the lane starts from the shell. */
const EVERY = /^\.github\/(?:workflows\/ci\.yml$|actions\/)|^scripts\/ci-(?:(?:browser|browser-reach|chromium|ffmpeg|preinstalled-tools)\.sh|browser-timings\.json)$/;

/** Beside the client's code and its shared packages: what the tests alone load (fakes, helpers, recordings), notes, and the type checker's settings. */
const NOT_BUILT = /[./-](?:fake|fixture|test-helpers)\.tsx?$|\/fixtures[\w-]*\/|\.md$|\/tsconfig[\w.]*\.json$/;

/** What chooses the scripts, runs them and builds the client: a file of scripts/ that one of these loads is every browser script's too. */
const LANE = ["scripts/ci-browser-select.ts", "scripts/ci-browser-parallel.ts", "scripts/still-page-preload.ts", "scripts/check.ts", "apps/web/vite.config.ts"];

/** Every script but the UI suites, which ci.yml's browser-main job runs. */
export function otherScripts(root = REPO): string[] {
  const ui = uiSuites(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")).split(",");
  return serialBrowserScripts(readFileSync(join(root, "scripts/ci-browser.sh"), "utf8")).filter((script) => !ui.includes(script));
}

/** The scripts the changed paths relate to, in the lane's order, or the path that takes them all. */
export function relatedScripts(changed: readonly string[], root = REPO): { scripts: string[] } | { every: string } {
  // the unit tests run whole in their own jobs, and no browser script loads one
  const paths = changed.filter((path) => !TEST.test(path));
  const lane = new Set(LANE.flatMap((entry) => [...importClosure(root, entry).files]).filter((file) => file.startsWith("scripts/")));
  const picked = (files: readonly string[]): string[] => findBrowserChecks(files, { root, limit: 0 }).matches.map((match) => match.script);
  // what the client is built from and nothing places: a font, a WebAssembly module, a file only a URL names. Shared code
  // that nothing places is the server's alone
  const unplaced = (path: string): boolean => CLIENT_CODE.test(path) && !NOT_BUILT.test(path) && existsSync(join(root, path))
    && (!/\.(?:tsx?|css)$/.test(path) || (path.startsWith("apps/web/src/") && picked([path]).length === 0));
  const every = paths.find((path) => !PLACED.test(path) || EVERY.test(path) || lane.has(path) || unplaced(path));
  if (every !== undefined) return { every };
  // the server's files apart: beside a client file they would bring in scripts that check the static demo alone
  const related = new Set([...picked(paths.filter((path) => SERVER.test(path))), ...picked(paths.filter((path) => !SERVER.test(path)))]);
  return { scripts: otherScripts(root).filter((script) => related.has(script)) };
}

/** Parts for `scripts`, each with about the time that one of the CI_BROWSER_SHARDS parts of `all` has. */
export function partsFor(scripts: readonly string[], all: readonly string[], timings: Record<string, number>): number[] {
  const estimate = timingEstimate(timings);
  const seconds = (list: readonly string[]): number => list.reduce((sum, script) => sum + Math.max(estimate(script), 1), 0);
  const count = Math.min(Math.ceil((seconds(scripts) * CI_BROWSER_SHARDS) / seconds(all)), CI_BROWSER_SHARDS, scripts.length);
  return Array.from({ length: count }, (_, index) => index + 1);
}

if (import.meta.main) {
  const changed = (await Bun.stdin.text()).split("\n").filter(Boolean);
  const chosen = changed.length > 0 ? relatedScripts(changed) : { every: "no changed path was read, and that" };
  const all = otherScripts();
  let said = `Every browser script runs: ${"every" in chosen ? chosen.every : ""} can reach any of them.`;
  if ("scripts" in chosen) {
    const parts = partsFor(chosen.scripts, all, JSON.parse(readFileSync(join(REPO, "scripts/ci-browser-timings.json"), "utf8")) as Record<string, number>);
    said = `${chosen.scripts.length} of ${all.length} browser scripts relate to this change, beside the UI suites. The merge queue runs them all before it merges.`;
    console.log(`scripts=${chosen.scripts.join(",")}\nparts=${JSON.stringify(parts)}`);
    console.error(chosen.scripts.join("\n"));
  }
  console.error(said);
  if (process.env["GITHUB_STEP_SUMMARY"]) appendFileSync(process.env["GITHUB_STEP_SUMMARY"], `${said}\n`);
}
