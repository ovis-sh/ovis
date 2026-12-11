import { describe, expect, it } from "bun:test";
import { runIsolatedUiContextChecks } from "./ui-contexts-run.ts";

describe("runIsolatedUiContextChecks", () => {
  it("refuses with the build's error, and starts no herdr, server or browser, when the web client fails to build", async () => {
    const failure = new Error("vite: Transform failed in main.tsx");
    let started = false;
    await expect(runIsolatedUiContextChecks("layout", async (): Promise<string> => { throw failure; }, async () => { started = true; })).rejects.toBe(failure);
    expect(started).toBe(false);
  });

  it("starts the checks only once the web client's build has finished", async () => {
    const events: string[] = [];
    let finishBuild!: () => void;
    const built = new Promise<void>((resolve) => { finishBuild = resolve; });
    const ensure = async (): Promise<string> => {
      events.push("build started");
      await built;
      events.push("build finished");
      return "/the/run/client";
    };
    const run = runIsolatedUiContextChecks("layout", ensure, async () => { events.push("checks started"); });
    expect(events).toEqual(["build started"]);
    finishBuild();
    await run;
    expect(events).toEqual(["build started", "build finished", "checks started"]);
  });
});
