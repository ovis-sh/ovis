import { availableParallelism } from "node:os";
import { existsSync } from "node:fs";

export {};

// Native TypeScript uses Go's GC. Trade RAM for CPU: no proportional collection, only a
// memory limit (a check peaks near 1.7 GiB, so it rarely collects; 12 runs measured 14% less
// CPU than GOGC=400). Bound its scheduler width on large hosts. Caller settings stay in force.
const env = {
  ...process.env,
  GOGC: process.env["GOGC"] ?? "off",
  GOMEMLIMIT: process.env["GOMEMLIMIT"] ?? "8GiB",
  GOMAXPROCS: process.env["GOMAXPROCS"] ?? String(Math.min(32, availableParallelism())),
};
const tsc = [process.execPath, "--bun", "tsc"];

const run = async (args: string[]): Promise<void> => {
  const code = await Bun.spawn([...tsc, ...args], { env, stdin: "inherit", stdout: "inherit", stderr: "inherit" }).exited;
  if (code !== 0) process.exit(code);
};

// Build the vendor boundary first: importing it must not recheck upstream sources
// with the application's noUncheckedIndexedAccess policy. Declarations only: the build cache
// (scripts/build-cache.ts) tells the vendor's .d.ts apart from anything else in its dist/.
const vendor = "packages/crypto/vendor/paseo-e2ee/tsconfig.json";
if (existsSync(vendor)) await run(["-p", vendor, "--emitDeclarationOnly"]);

// One composite project per environment, built with `tsc -b` into .tsbuild/ (tsconfig.build.json lists them). The
// browser code (apps/web/tsconfig.web.json) has no Bun or Node types: what runs in a browser must not call them; its
// ES2024.Promise is Promise.withResolvers, which apps/web/src/lib/builtins.ts fills in where Safari lacks it. The
// server (tsconfig.server.json) and the terminal screen (apps/tui/tsconfig.json) have no DOM library: what runs on Bun
// must not use document or window. A package file is checked once per environment that imports it: the browser's
// packages/tsconfig.web.json and Bun's packages/tsconfig.bun.json hold the same files, less those that cannot run there,
// and an app reaches a package only through its environment's project (a browser import of a Bun-only file fails).
await run(["-b", "tsconfig.build.json"]);

// The tests, fixtures, fakes and test helpers of every root run on Bun beside the DOM, and reach into the code under
// test, so tsconfig.json checks them with the sources (a built declaration drops a private member's type); so does
// apps/cli/main.ts, whose plugin and TUI entries reach browser code. tsconfig.tools.json checks the scripts. Each keeps
// what it learned in .tsbuild/, so a run after a small change rechecks only what the change can reach.
const leaves = await Promise.all([["tsconfig.json", "base"], ["tsconfig.tools.json", "tools"]].map(async ([project, name]) => {
  const child = Bun.spawn([...tsc, "-p", project!, "--noEmit", "--incremental", "--tsBuildInfoFile", `.tsbuild/${name}.tsbuildinfo`], {
    env, stdin: "ignore", stdout: "pipe", stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { stdout, stderr, code };
}));
for (const { stdout, stderr } of leaves) {
  process.stdout.write(stdout);
  process.stderr.write(stderr);
}
const failed = leaves.find(({ code }) => code !== 0);
if (failed) process.exit(failed.code);
