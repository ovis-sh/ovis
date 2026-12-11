import { afterEach, describe, expect, it } from "bun:test";
import { copyFileSync, mkdirSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { coreFolder, IsolatedCore, pidAlive, settle, stoppedCleanly } from "../../../scripts/test-hc.ts";
import { APP_SESSION_FILE, writeAppSession } from "../../../packages/hc/app-session.ts";
import { resetPtyHostForTests } from "../pty/host.ts";
import { hcVersion } from "./discovery.ts";
import { coreEnvironmentSettled, type RuntimeAgents, startRuntime } from "./runtime.ts";

/** this PC's agents are not read here: herdr-core starts without them */
const noAgents: RuntimeAgents = { adapter: { opencodeTitled: () => [], opencodeRoots: () => [] }, resumeReports: () => null };

/**
 * A server reaching a real core that runs with a NO_COLOR its login does not set, which the server's one-time
 * environment fix restarts (`server.restart`). Only the core of the session the desktop app recorded as its own
 * (OVIS_APP_SESSION_FILE, which the app hands its server), at that session's own socket, is restarted, whoever started
 * it; a core on any other session, one hc reaches through HC_SOCKET, and every core a server without the app's file
 * (a plugin's, the CLI's) reaches stay as they run. Linux only: the program a process runs is read from /proc.
 */
const bin = process.env["OVIS_TEST_HC_BIN"];
const TEST_MS = 60_000;

/** the session hc reaches, through its own socket or an HC_SOCKET elsewhere, the one the app recorded, and whether the server has the app's file */
interface Reached { session: string | null; socket: "own" | "elsewhere"; recorded: string; appFile: boolean }

describe.skipIf(!bin || process.platform !== "linux")("the server's environment fix on a core it reaches", () => {
  const saved = Object.fromEntries(["OVIS_HC_ENV", "OVIS_HC_BIN", "OVIS_APP_SESSION_FILE", "OVIS_RUNTIME", "HERDR_SOCKET", "OVIS_PTY_SIDECAR_BIN"].map((name) => [name, process.env[name]]));
  const cores: IsolatedCore[] = [];

  afterEach(async () => {
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    resetPtyHostForTests();
    for (const core of cores.splice(0)) expect(stoppedCleanly(await core.stop())).toBe(true);
  }, TEST_MS);

  /** a core another hc started with an agent's NO_COLOR, and a server started on it */
  async function serve({ session, socket, recorded, appFile }: Reached) {
    const folder = coreFolder();
    const { root } = folder;
    mkdirSync(join(root, "run", "herdr-core"), { mode: 0o700 });
    const name = session ?? folder.env["HC_SESSION"]!;
    const env = { ...folder.env, HC_SESSION: name, ...(socket === "own" ? { HC_SOCKET: join(root, "run", "herdr-core", `${name}.sock`) } : {}) };
    const hc = join(root, "hc");
    copyFileSync(bin!, hc);
    const file = join(root, APP_SESSION_FILE);
    writeAppSession(file, recorded);
    const core = new IsolatedCore(hc, { root, env: { ...env, NO_COLOR: "1" } });
    cores.push(core);
    await core.start();
    const running = async () => {
      const { pid, uptime_ms } = JSON.parse((await core.hc(["server", "status", "--json"])).out) as { pid: number; uptime_ms: number };
      return { pid, uptime_ms, program: readlinkSync(`/proc/${pid}/exe`) };
    };
    const before = await running();
    process.env["OVIS_RUNTIME"] = "herdr-core";
    process.env["OVIS_HC_ENV"] = JSON.stringify({ ...env, SHELL: "/bin/sh" });
    process.env["OVIS_HC_BIN"] = hc;
    if (appFile) process.env["OVIS_APP_SESSION_FILE"] = file; else delete process.env["OVIS_APP_SESSION_FILE"];
    process.env["OVIS_PTY_SIDECAR_BIN"] = join(root, "no-pty-host");
    resetPtyHostForTests();
    const version = await hcVersion(hc, process.env, 10_000);
    if (version === null) throw new Error(`${hc} --version named no hc version`);
    const adapter = await startRuntime(join(root, "ovis-state"), noAgents, async () => ({ bin: hc, version }));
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

  it.each([
    ["another session than the recorded one", { session: null, socket: "own", recorded: "ovis", appFile: true }],
    ["the recorded session reached through HC_SOCKET", { session: "ovis", socket: "elsewhere", recorded: "ovis", appFile: true }],
    ["the app's session, for a server without the app's file (a plugin's, the CLI's)", { session: "ovis", socket: "own", recorded: "ovis", appFile: false }],
  ] as const)("leaves a core on %s as it runs: the same pid, uptime and program", async (_name, reached) => {
    const { before, after } = await serve(reached);
    expect({ pid: after.pid, program: after.program }).toEqual({ pid: before.pid, program: before.program });
    expect(after.uptime_ms).toBeGreaterThanOrEqual(before.uptime_ms);
  }, TEST_MS);

  it.each(["ovis", "ost"])("restarts the core of the app's recorded session %s with the login's environment, whoever started it", async (session) => {
    const { before, after } = await serve({ session, socket: "own", recorded: session, appFile: true });
    expect(after.pid).not.toBe(before.pid);
    expect(after.program).toBe(before.program);
  }, TEST_MS);
});
