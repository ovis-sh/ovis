import { afterAll, describe, expect, it } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, readlinkSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { coreFolder, IsolatedCore, stoppedCleanly } from "../../../scripts/test-hc.ts";
import { installCore, openLog, startCore } from "./children.ts";

/**
 * The app's start beside a core it did not start, on a real hc: one the CLI, the Herdr app or another hc build
 * started on the app's session. The app's copy is older than the hc it bundles, so the app would update it; that
 * update (`hc update --from`) restarts the session's running core onto the app's hc. Linux only: the program a
 * process runs is read from /proc.
 */
const bin = process.env["OVIS_TEST_HC_BIN"];
const TEST_MS = 60_000;

describe.skipIf(!bin || process.platform !== "linux")("the app's start beside a core another client started", () => {
  const folder = coreFolder();
  const root = folder.root;
  const foreign = join(root, "foreign", "hc");
  mkdirSync(join(root, "foreign"));
  copyFileSync(bin!, foreign);
  const core = new IsolatedCore(foreign, folder);
  const foreignProgram = realpathSync(foreign);

  afterAll(async () => {
    expect(stoppedCleanly(await core.stop())).toBe(true);
  }, TEST_MS);

  const running = async () => {
    const status = await core.hc(["server", "status", "--json"]);
    const { pid, uptime_ms } = JSON.parse(status.out) as { pid: number; uptime_ms: number };
    return { pid, uptime_ms, program: readlinkSync(`/proc/${pid}/exe`) };
  };

  it("leaves it as it runs: no update onto the app's hc, the same pid, uptime and program", async () => {
    await core.start();
    const before = await running();
    expect(before.program).toBe(foreignProgram);
    // the hc this app bundles, and its copy in the app's data folder: an older hc, which the app updates from it
    const bundled = join(root, "bundle", "herdr-core");
    mkdirSync(join(root, "bundle"));
    copyFileSync(bin!, bundled);
    const data = join(root, "data", "bin");
    mkdirSync(data, { recursive: true });
    copyFileSync(bin!, join(data, "hc-real"));
    writeFileSync(join(data, "herdr-core"), `#!/bin/sh\nif [ "$1" = --version ]; then echo 'hc 0.1.0'; exit 0; fi\nexec "$(dirname "$0")/hc-real" "$@"\n`);
    chmodSync(join(data, "herdr-core"), 0o755);
    const log = openLog(join(root, "logs", "ovis.log"));
    try {
      const installed = await installCore(bundled, data, core.env, log);
      await startCore(installed, core.env, log, 30_000, join(root, "home"));
    } finally {
      await new Promise<void>((resolve) => log.end(resolve));
    }
    const after = await running();
    expect({ pid: after.pid, program: after.program }).toEqual({ pid: before.pid, program: foreignProgram });
    expect(after.uptime_ms).toBeGreaterThanOrEqual(before.uptime_ms);
  }, TEST_MS);
});
