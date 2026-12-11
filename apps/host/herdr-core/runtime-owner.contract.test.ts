import { afterEach, describe, expect, it } from "bun:test";
import { copyFileSync, mkdirSync, readlinkSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { coreFolder, IsolatedCore, pidAlive, settle, stoppedCleanly } from "../../../scripts/test-hc.ts";
import { resetPtyHostForTests } from "../pty/host.ts";
import { hcVersion } from "./discovery.ts";
import { coreEnvironmentSettled, type RuntimeAgents, startRuntime } from "./runtime.ts";

/** this PC's agents are not read here: herdr-core starts without them */
const noAgents: RuntimeAgents = { adapter: { opencodeTitled: () => [], opencodeRoots: () => [] }, resumeReports: () => null };

/**
 * The desktop app's server (OVIS_HC_BIN its own copy, OVIS_HC_BIN_BUNDLED=1) reaching a real core that runs with a
 * NO_COLOR its login does not set, which the server's one-time environment fix restarts (`server.restart`). Only the
 * app's own core, run from that copy, is restarted; one another client started from another hc stays as it runs.
 * Linux only: the program a process runs is read from /proc.
 */
const bin = process.env["OVIS_TEST_HC_BIN"];
const TEST_MS = 60_000;

describe.skipIf(!bin || process.platform !== "linux")("the desktop server's environment fix on a core it reaches", () => {
  const saved = Object.fromEntries(["OVIS_HC_ENV", "OVIS_HC_BIN", "OVIS_HC_BIN_BUNDLED", "OVIS_RUNTIME", "HERDR_SOCKET", "OVIS_PTY_SIDECAR_BIN"].map((name) => [name, process.env[name]]));
  const cores: IsolatedCore[] = [];

  afterEach(async () => {
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    resetPtyHostForTests();
    for (const core of cores.splice(0)) expect(stoppedCleanly(await core.stop())).toBe(true);
  }, TEST_MS);

  /** a core started with an agent's NO_COLOR from `startedFrom`, and the desktop server, whose own hc is `own`, started on it */
  async function serve(startedFrom: "foreign" | "own") {
    const folder = coreFolder();
    const { root, env } = folder;
    const program = (name: string) => {
      mkdirSync(join(root, name));
      copyFileSync(bin!, join(root, name, "herdr-core"));
      return realpathSync(join(root, name, "herdr-core"));
    };
    const own = program("app");
    const foreign = program("foreign");
    const core = new IsolatedCore(startedFrom === "own" ? own : foreign, { root, env: { ...env, NO_COLOR: "1" } });
    cores.push(core);
    await core.start();
    const running = async () => {
      const { pid, uptime_ms } = JSON.parse((await core.hc(["server", "status", "--json"])).out) as { pid: number; uptime_ms: number };
      return { pid, uptime_ms, program: readlinkSync(`/proc/${pid}/exe`) };
    };
    const before = await running();
    process.env["OVIS_RUNTIME"] = "herdr-core";
    process.env["OVIS_HC_ENV"] = JSON.stringify({ ...env, SHELL: "/bin/sh" });
    process.env["OVIS_HC_BIN"] = own;
    process.env["OVIS_HC_BIN_BUNDLED"] = "1";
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
    return { before, after: await running(), own, foreign };
  }

  it("leaves a core another hc started as it runs: the same pid, uptime and program", async () => {
    const { before, after, foreign } = await serve("foreign");
    expect({ pid: after.pid, program: after.program }).toEqual({ pid: before.pid, program: foreign });
    expect(after.uptime_ms).toBeGreaterThanOrEqual(before.uptime_ms);
  }, TEST_MS);

  it("restarts the app's own core, run from its copy, with the login's environment", async () => {
    const { before, after, own } = await serve("own");
    expect(after.pid).not.toBe(before.pid);
    expect(after.program).toBe(own);
  }, TEST_MS);
});
