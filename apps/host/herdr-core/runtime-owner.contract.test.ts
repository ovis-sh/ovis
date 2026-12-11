import { afterEach, describe, expect, it } from "bun:test";
import { copyFileSync, mkdirSync, readlinkSync, writeFileSync } from "node:fs";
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
 * environment fix restarts (`server.restart`). Only the desktop app's server (OVIS_DESKTOP_APP, and the app's
 * OVIS_APP_SESSION_FILE) restarts a core, and only one positively the app's: the one listener at the exact address of
 * the recorded session, held by a process whose own environment serves that session there. A core serving another
 * session at that address, one hc reaches through HC_SOCKET or a socket its config names, and every core a plugin's or
 * the CLI's server reaches (an inherited file included) stay as they run. Linux only: listeners and their holders are
 * read from /proc.
 */
const bin = process.env["OVIS_TEST_HC_BIN"];
const TEST_MS = 60_000;

/** the running core, how the server's environment reaches it, and whether the server is the desktop app's */
type Case =
  | { kind: "own"; session: string; desktop: boolean }
  | { kind: "serves another session at the app's address" }
  | { kind: "HC_SOCKET elsewhere" }
  | { kind: "config names a socket" };

describe.skipIf(!bin || process.platform !== "linux")("the server's environment fix on a core it reaches", () => {
  const saved = Object.fromEntries(["OVIS_HC_ENV", "OVIS_HC_BIN", "OVIS_APP_SESSION_FILE", "OVIS_DESKTOP_APP", "OVIS_RUNTIME", "HERDR_SOCKET", "OVIS_PTY_SIDECAR_BIN"].map((name) => [name, process.env[name]]));
  const cores: IsolatedCore[] = [];

  afterEach(async () => {
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    resetPtyHostForTests();
    for (const core of cores.splice(0)) expect(stoppedCleanly(await core.stop())).toBe(true);
  }, TEST_MS);

  /** a core another hc started with an agent's NO_COLOR, and a server started on it with the app's file for its session */
  async function serve(at: Case) {
    const folder = coreFolder();
    const { root } = folder;
    mkdirSync(join(root, "run", "herdr-core"), { mode: 0o700 });
    const appSession = at.kind === "own" ? at.session : "ovis";
    const own = join(root, "run", "herdr-core", `${appSession}.sock`);
    const elsewhere = join(root, "run", "elsewhere.sock");
    const coreEnv = at.kind === "own" ? { ...folder.env, HC_SESSION: appSession, HC_SOCKET: own }
      : at.kind === "serves another session at the app's address" ? { ...folder.env, HC_SESSION: "work", HC_SOCKET: own }
      : { ...folder.env, HC_SESSION: appSession, HC_SOCKET: elsewhere };
    const serverEnv: Record<string, string> = { ...folder.env, HC_SESSION: appSession, HC_SOCKET: at.kind === "HC_SOCKET elsewhere" ? elsewhere : own };
    if (at.kind === "config names a socket") {
      delete serverEnv["HC_SOCKET"];
      mkdirSync(join(root, "config", "herdr-core"), { recursive: true });
      writeFileSync(join(root, "config", "herdr-core", "config.toml"), `socket = "${elsewhere}"\n`);
    }
    const hc = join(root, "hc");
    copyFileSync(bin!, hc);
    const file = join(root, APP_SESSION_FILE);
    writeAppSession(file, appSession);
    const core = new IsolatedCore(hc, { root, env: { ...coreEnv, NO_COLOR: "1" } });
    cores.push(core);
    await core.start();
    const running = async () => {
      const { pid, uptime_ms } = JSON.parse((await core.hc(["server", "status", "--json"])).out) as { pid: number; uptime_ms: number };
      return { pid, uptime_ms, program: readlinkSync(`/proc/${pid}/exe`) };
    };
    const before = await running();
    process.env["OVIS_RUNTIME"] = "herdr-core";
    process.env["OVIS_HC_ENV"] = JSON.stringify({ ...serverEnv, SHELL: "/bin/sh" });
    process.env["OVIS_HC_BIN"] = hc;
    // the app's file, which a plugin's or the CLI's server may have inherited too
    process.env["OVIS_APP_SESSION_FILE"] = file;
    if (at.kind !== "own" || at.desktop) process.env["OVIS_DESKTOP_APP"] = "1"; else delete process.env["OVIS_DESKTOP_APP"];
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
    { kind: "serves another session at the app's address" },
    { kind: "HC_SOCKET elsewhere" },
    { kind: "config names a socket" },
    { kind: "own", session: "ovis", desktop: false },
  ] as const)("leaves a core that is not positively the desktop app's as it runs: the same pid, uptime and program (%o)", async (at) => {
    const { before, after } = await serve(at);
    expect({ pid: after.pid, program: after.program }).toEqual({ pid: before.pid, program: before.program });
    expect(after.uptime_ms).toBeGreaterThanOrEqual(before.uptime_ms);
  }, TEST_MS);

  it.each(["ovis", "ost"])("restarts the core of the app's recorded session %s with the login's environment, whoever started it", async (session) => {
    const { before, after } = await serve({ kind: "own", session, desktop: true });
    expect(after.pid).not.toBe(before.pid);
    expect(after.program).toBe(before.program);
  }, TEST_MS);
});
