import { afterEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NoHerdrCoreError, runtime, type RuntimeAgents, setRuntime, startRuntime, StateFolderRefusal } from "./runtime.ts";
import type { RuntimeChoice } from "./runtime-choice.ts";
import { startChosenRuntime } from "./runtime-start.ts";

let cleanup = () => {};
afterEach(() => {
  cleanup();
  cleanup = () => {};
  setRuntime(null);
});

const core = (source: RuntimeChoice["source"]): RuntimeChoice => ({ runtime: "herdr-core", source, reason: "test" });
const failing = (error: Error) => () => Promise.reject(error);
/** the real start, on a stand-in hc and no login shell, so nothing of the developer's own is read or run */
const noAgents: RuntimeAgents = { adapter: { opencodeTitled: () => [], opencodeRoots: () => [] }, resumeReports: () => null };
const realStart = (stateDir: string) => () => startRuntime(stateDir, noAgents, async () => ({ bin: "/nonexistent/hc", version: "0.1.23" }), async () => ({}));
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-runtime-start-"));
  cleanup = () => rmSync(dir, { recursive: true, force: true });
  return dir;
};

it("serves herdr when a herdr-core found on the PC cannot start", async () => {
  const started = await startChosenRuntime(core("detected"), failing(new Error("hc connect closed")));
  expect(started).toEqual({ choice: { ...core("detected"), runtime: "herdr" }, served: null, fallback: "herdr_core_failed" });
  expect(runtime()).toBe("herdr");
});

it("keeps a saved herdr-core with no hc falling back as no_herdr_core", async () => {
  const started = await startChosenRuntime(core("saved"), failing(new NoHerdrCoreError("no herdr-core found")));
  expect(started).toEqual({ choice: { ...core("saved"), runtime: "herdr" }, served: null, fallback: "no_herdr_core" });
  expect(runtime()).toBe("herdr");
});

it("serves herdr when a saved herdr-core is there but cannot start", async () => {
  const started = await startChosenRuntime(core("saved"), failing(new Error("hc connect closed")));
  expect(started.fallback).toBe("herdr_core_failed");
  expect(runtime()).toBe("herdr");
});

it("stops when OVIS_RUNTIME named herdr-core and it cannot start", async () => {
  const error = new NoHerdrCoreError("no herdr-core found");
  await expect(startChosenRuntime(core("env"), failing(error))).rejects.toBe(error);
  expect(runtime()).toBe("herdr-core");
});

it.skipIf(process.platform === "win32")("stops on a state folder that is a link, and writes nothing where it points", async () => {
  const dir = scratch();
  const target = join(dir, "target");
  mkdirSync(target);
  symlinkSync(target, join(dir, "state"));
  for (const source of ["detected", "saved"] as const) {
    await expect(startChosenRuntime(core(source), realStart(join(dir, "state")))).rejects.toBeInstanceOf(StateFolderRefusal);
  }
  expect(readdirSync(target)).toEqual([]);
});

it.skipIf(process.platform === "win32")("stops when another Ovis still serves herdr-core from the state folder", async () => {
  const dir = scratch();
  const other = Bun.listen({ unix: join(dir, "herdr-core.sock"), socket: { data() {} } });
  try {
    await expect(startChosenRuntime(core("detected"), realStart(dir))).rejects.toBeInstanceOf(StateFolderRefusal);
  } finally { other.stop(true); }
});
