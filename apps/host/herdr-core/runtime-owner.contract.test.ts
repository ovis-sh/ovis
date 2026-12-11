import { afterEach, describe, expect, it } from "bun:test";
import { copyFileSync, mkdirSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { openLog, startCore } from "../../desktop/src/children.ts";
import { coreOwnerFile, recordCoreOwner } from "../../../packages/hc/core-owner.ts";
import { coreFolder, IsolatedCore, pidAlive, settle, stoppedCleanly } from "../../../scripts/test-hc.ts";
import { resetPtyHostForTests } from "../pty/host.ts";
import { hcVersion } from "./discovery.ts";
import { coreEnvironmentSettled, type RuntimeAgents, startRuntime } from "./runtime.ts";

/** this PC's agents are not read here: herdr-core starts without them */
const noAgents: RuntimeAgents = { adapter: { opencodeTitled: () => [], opencodeRoots: () => [] }, resumeReports: () => null };

/**
 * The desktop app's server (OVIS_HC_BIN its own copy, OVIS_CORE_OWNER the record of the core the app made) reaching a
 * real core that runs with a NO_COLOR its login does not set, which the server's one-time environment fix restarts
 * (`server.restart`). Only the core the app's own start made is restarted; one another client started, from another
 * hc or from the app's own copy, stays as it runs. Linux only: the program a process runs is read from /proc.
 */
const bin = process.env["OVIS_TEST_HC_BIN"];
const TEST_MS = 60_000;

describe.skipIf(!bin || process.platform !== "linux")("the desktop server's environment fix on a core it reaches", () => {
  const saved = Object.fromEntries(["OVIS_HC_ENV", "OVIS_HC_BIN", "OVIS_HC_BIN_BUNDLED", "OVIS_CORE_OWNER", "OVIS_RUNTIME", "HERDR_SOCKET", "OVIS_PTY_SIDECAR_BIN"].map((name) => [name, process.env[name]]));
  const cores: IsolatedCore[] = [];

  afterEach(async () => {
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    resetPtyHostForTests();
    for (const core of cores.splice(0)) expect(stoppedCleanly(await core.stop())).toBe(true);
  }, TEST_MS);

  /** a core started with an agent's NO_COLOR (by the app's own start, or outside it from another hc or the app's copy), and the desktop server started on it */
  async function serve(startedBy: "app" | "another hc" | "the app's copy") {
    const folder = coreFolder();
    const { root, env } = folder;
    mkdirSync(join(root, "app"));
    const own = join(root, "app", "herdr-core");
    copyFileSync(bin!, own);
    const foreign = join(root, "foreign-hc");
    copyFileSync(bin!, foreign);
    const coreEnv = { ...env, NO_COLOR: "1" };
    const owner = coreOwnerFile(join(root, "app"));
    const core = new IsolatedCore(startedBy === "another hc" ? foreign : own, { root, env: coreEnv });
    cores.push(core);
    if (startedBy === "app") {
      const log = openLog(join(root, "logs", "ovis.log"));
      let made: number | null;
      try { made = await startCore(own, coreEnv, log, 30_000, join(root, "home")); }
      finally { await new Promise<void>((resolve) => log.end(resolve)); }
      await core.adopt();
      if (made === null || !(await recordCoreOwner(owner, made, coreEnv))) throw new Error("the app's start recorded no core");
    } else await core.start();
    const running = async () => {
      const { pid, uptime_ms } = JSON.parse((await core.hc(["server", "status", "--json"])).out) as { pid: number; uptime_ms: number };
      return { pid, uptime_ms, program: readlinkSync(`/proc/${pid}/exe`) };
    };
    const before = await running();
    process.env["OVIS_RUNTIME"] = "herdr-core";
    process.env["OVIS_HC_ENV"] = JSON.stringify({ ...env, SHELL: "/bin/sh" });
    process.env["OVIS_HC_BIN"] = own;
    process.env["OVIS_HC_BIN_BUNDLED"] = "1";
    process.env["OVIS_CORE_OWNER"] = owner;
    process.env["OVIS_PTY_SIDECAR_BIN"] = join(root, "no-pty-host");
    resetPtyHostForTests();
    const version = await hcVersion(own, process.env, 10_000);
    if (version === null) throw new Error(`${own} --version named no hc version`);
    const adapter = await startRuntime(join(root, "ovis-state"), noAgents, async () => ({ bin: own, version }));
    if (!adapter) throw new Error("runtime did not start");
    let fix: Awaited<ReturnType<typeof coreEnvironmentSettled>>;
    try {
      fix = await coreEnvironmentSettled();
    } finally {
      await adapter.stop();
    }
    // hc's `server.restart` answers before the next core takes over: a core not left as another's is waited for to end
    if (fix !== "not-own") await settle(() => !pidAlive(before.pid), 10_000);
    return { before, after: await running() };
  }

  it.each(["another hc", "the app's copy"] as const)("leaves a core started outside the app from %s as it runs: the same pid, uptime and program", async (startedBy) => {
    const { before, after } = await serve(startedBy);
    expect({ pid: after.pid, program: after.program }).toEqual({ pid: before.pid, program: before.program });
    expect(after.uptime_ms).toBeGreaterThanOrEqual(before.uptime_ms);
  }, TEST_MS);

  it("restarts the core the app's own start made with the login's environment", async () => {
    const { before, after } = await serve("app");
    expect(after.pid).not.toBe(before.pid);
    expect(after.program).toBe(before.program);
  }, TEST_MS);
});
