import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, readlinkSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { coreFolder, IsolatedCore, stoppedCleanly } from "../../../scripts/test-hc.ts";
import { installCore, openLog, startCore } from "./children.ts";

/**
 * The app's start beside a running core, on a real hc. The app's copy in its data folder is older than the hc it
 * bundles, so the app would update it; that update (`hc update --from`) restarts the running core onto the app's hc.
 * Only the core of the app's own session (`ovis`, at that session's own socket) may be; a core on any other session,
 * or one hc reaches through HC_SOCKET, keeps its pid, uptime and program. Linux only: the program a process runs is
 * read from /proc.
 */
const bin = process.env["OVIS_TEST_HC_BIN"];
const TEST_MS = 60_000;

describe.skipIf(!bin || process.platform !== "linux")("the app's start beside a running core", () => {
  const cores: IsolatedCore[] = [];

  afterEach(async () => {
    for (const core of cores.splice(0)) expect(stoppedCleanly(await core.stop())).toBe(true);
  }, TEST_MS);

  /**
   * A core started outside the app from the app's own copy (an older hc than the one the app bundles), on `session`:
   * a custom one, the app's `ovis` at its own socket, or `ovis` reached through an HC_SOCKET elsewhere.
   */
  async function running(session: "custom" | "ovis" | "ovis through HC_SOCKET") {
    const folder = coreFolder();
    const { root } = folder;
    const ownSocket = join(root, "run", "herdr-core", "ovis.sock");
    mkdirSync(join(root, "run", "herdr-core"), { mode: 0o700 });
    const env = session === "custom" ? folder.env
      : { ...folder.env, HC_SESSION: "ovis", ...(session === "ovis" ? { HC_SOCKET: ownSocket } : {}) };
    const bundled = join(root, "bundle", "herdr-core");
    mkdirSync(join(root, "bundle"));
    copyFileSync(bin!, bundled);
    const data = join(root, "data", "bin");
    mkdirSync(data, { recursive: true });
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

  it.each(["custom", "ovis through HC_SOCKET"] as const)("leaves a core on the %s session as it runs: the same pid, uptime and program", async (session) => {
    const { before, after } = await running(session);
    expect({ pid: after.pid, program: after.program }).toEqual({ pid: before.pid, program: before.program });
    expect(after.uptime_ms).toBeGreaterThanOrEqual(before.uptime_ms);
  }, TEST_MS);

  it("updates the core of the app's own session onto the bundled hc, whoever started it", async () => {
    const { before, after, hcReal } = await running("ovis");
    expect(after.pid).not.toBe(before.pid);
    expect(after.program).toBe(hcReal);
  }, TEST_MS);
});
