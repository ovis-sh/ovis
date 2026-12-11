import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, readlinkSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { coreFolder, IsolatedCore, stoppedCleanly } from "../../../scripts/test-hc.ts";
import { APP_SESSION_FILE, writeAppSession } from "../../../packages/hc/app-session.ts";
import { installCore, openLog, startCore } from "./children.ts";

/**
 * The app's start beside a running core, on a real hc. The app's copy in its data folder is older than the hc it
 * bundles, so the app would update it; that update (`hc update --from`) restarts the running core onto the app's hc.
 * Only the core of the session the app recorded as its own (`<userData>/hc-session`: `ovis`, or staging's `ost`), at
 * that session's own socket, may be; a core on any other session, or one hc reaches through HC_SOCKET, keeps its pid,
 * uptime and program. Linux only: the program a process runs is read from /proc.
 */
const bin = process.env["OVIS_TEST_HC_BIN"];
const TEST_MS = 60_000;

/** the session hc reaches, whether through that session's own socket or an HC_SOCKET elsewhere, and the one the app recorded */
interface Reached { session: string | null; socket: "own" | "elsewhere"; recorded: string }

describe.skipIf(!bin || process.platform !== "linux")("the app's start beside a running core", () => {
  const cores: IsolatedCore[] = [];

  afterEach(async () => {
    for (const core of cores.splice(0)) expect(stoppedCleanly(await core.stop())).toBe(true);
  }, TEST_MS);

  /** a core started outside the app from the app's own copy (an older hc than the one it bundles), then the app's start */
  async function running({ session, socket, recorded }: Reached) {
    const folder = coreFolder();
    const { root } = folder;
    mkdirSync(join(root, "run", "herdr-core"), { mode: 0o700 });
    const name = session ?? folder.env["HC_SESSION"]!;
    const env = { ...folder.env, HC_SESSION: name, ...(socket === "own" ? { HC_SOCKET: join(root, "run", "herdr-core", `${name}.sock`) } : {}) };
    const bundled = join(root, "bundle", "herdr-core");
    mkdirSync(join(root, "bundle"));
    copyFileSync(bin!, bundled);
    const userData = join(root, "data");
    const data = join(userData, "bin");
    mkdirSync(data, { recursive: true });
    writeAppSession(join(userData, APP_SESSION_FILE), recorded);
    copyFileSync(bin!, join(data, "hc-real"));
    const copy = join(data, "herdr-core");
    writeFileSync(copy, `#!/bin/sh\nif [ "$1" = --version ]; then echo 'hc 0.1.0'; exit 0; fi\nexec "$(dirname "$0")/hc-real" "$@"\n`);
    chmodSync(copy, 0o755);
    const core = new IsolatedCore(copy, { root, env });
    cores.push(core);
    await core.start();
    const read = async () => {
      const { pid, uptime_ms } = JSON.parse((await core.hc(["server", "status", "--json"])).out) as { pid: number; uptime_ms: number };
      return { pid, uptime_ms, program: readlinkSync(`/proc/${pid}/exe`) };
    };
    const before = await read();
    const log = openLog(join(root, "logs", "ovis.log"));
    try {
      const installed = await installCore(bundled, data, env, log);
      await startCore(installed, env, log, 30_000, join(root, "home"));
    } finally {
      await new Promise<void>((resolve) => log.end(resolve));
    }
    return { before, after: await read(), hcReal: realpathSync(join(data, "hc-real")) };
  }

  it.each([
    ["another session than the recorded one", { session: null, socket: "own", recorded: "ovis" }],
    ["the recorded session reached through HC_SOCKET", { session: "ovis", socket: "elsewhere", recorded: "ovis" }],
  ] as const)("leaves a core on %s as it runs: the same pid, uptime and program", async (_name, reached) => {
    const { before, after } = await running(reached);
    expect({ pid: after.pid, program: after.program }).toEqual({ pid: before.pid, program: before.program });
    expect(after.uptime_ms).toBeGreaterThanOrEqual(before.uptime_ms);
  }, TEST_MS);

  it.each(["ovis", "ost"])("updates the core of the app's recorded session %s onto the bundled hc, whoever started it", async (session) => {
    const { before, after, hcReal } = await running({ session, socket: "own", recorded: session });
    expect(after.pid).not.toBe(before.pid);
    expect(after.program).toBe(hcReal);
  }, TEST_MS);
});
