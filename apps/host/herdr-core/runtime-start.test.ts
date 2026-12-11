import { afterEach, expect, it } from "bun:test";
import { NoHerdrCoreError, runtime, setRuntime } from "./runtime.ts";
import type { RuntimeChoice } from "./runtime-choice.ts";
import { startChosenRuntime } from "./runtime-start.ts";

afterEach(() => setRuntime(null));

const core = (source: RuntimeChoice["source"]): RuntimeChoice => ({ runtime: "herdr-core", source, reason: "test" });
const failing = (error: Error) => () => Promise.reject(error);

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
  const started = await startChosenRuntime(core("saved"), failing(new Error("the herdr-core state directory is a link: /x")));
  expect(started.fallback).toBe("herdr_core_failed");
  expect(runtime()).toBe("herdr");
});

it("stops when OVIS_RUNTIME named herdr-core and it cannot start", async () => {
  const error = new NoHerdrCoreError("no herdr-core found");
  await expect(startChosenRuntime(core("env"), failing(error))).rejects.toBe(error);
  expect(runtime()).toBe("herdr-core");
});
