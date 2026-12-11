import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, readlinkSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { coreFolder, IsolatedCore, stoppedCleanly } from "../../../scripts/test-hc.ts";
import { installCore, openLog, startCore } from "./children.ts";
import { coreOwnerFile, readCoreOwner, recordCoreOwner } from "../../../packages/hc/core-owner.ts";

/**
 * The app's start beside a running core, on a real hc. The app's copy in its data folder is older than the hc it
 * bundles, so the app would update it; that update (`hc update --from`) restarts the session's running core onto the
 * app's hc. Only the core the app's own start made (its record, core-owner.ts) may be; one the CLI, the Herdr app or
 * another hc build started, from the app's own copy too, keeps its pid, uptime and program. Linux only: the program a
 * process runs is read from /proc.
 */
const bin = process.env["OVIS_TEST_HC_BIN"];
const TEST_MS = 60_000;

describe.skipIf(!bin || process.platform !== "linux")("the app's start beside a running core", () => {
  const cores: IsolatedCore[] = [];

  afterEach(async () => {
    for (const core of cores.splice(0)) expect(stoppedCleanly(await core.stop())).toBe(true);
  }, TEST_MS);

  /** a core folder with the hc this app bundles and its copy in the app's data folder (an older hc) */
  function app() {
    const folder = coreFolder();
    const { root } = folder;
    const bundled = join(root, "bundle", "herdr-core");
    mkdirSync(join(root, "bundle"));
    copyFileSync(bin!, bundled);
    const userData = join(root, "data");
    const data = join(userData, "bin");
    mkdirSync(data, { recursive: true });
    copyFileSync(bin!, join(data, "hc-real"));
    const copy = join(data, "herdr-core");
    writeFileSync(copy, `#!/bin/sh\nif [ "$1" = --version ]; then echo 'hc 0.1.0'; exit 0; fi\nexec "$(dirname "$0")/hc-real" "$@"\n`);
    chmodSync(copy, 0o755);
    return { folder, root, bundled, data, copy, owner: coreOwnerFile(userData) };
  }

  async function running(core: IsolatedCore) {
    const { pid, uptime_ms } = JSON.parse((await core.hc(["server", "status", "--json"])).out) as { pid: number; uptime_ms: number };
    return { pid, uptime_ms, program: readlinkSync(`/proc/${pid}/exe`) };
  }

  /** the app's start: its copy installed (and updated where it may), then `hc server start` */
  async function appStart(at: ReturnType<typeof app>, env: Record<string, string>) {
    const log = openLog(join(at.root, "logs", "ovis.log"));
    try {
      const installed = await installCore(at.bundled, at.data, env, log);
      await startCore(installed, env, log, 30_000, join(at.root, "home"));
    } finally {
      await new Promise<void>((resolve) => log.end(resolve));
    }
  }

  it.each([["another hc build", "foreign"], ["the app's own hc copy", "copy"]] as const)("leaves a core started from %s outside the app as it runs: the same pid, uptime and program", async (_name, from) => {
    const at = app();
    const program = from === "copy" ? at.copy : join(at.root, "foreign-hc");
    if (from === "foreign") copyFileSync(bin!, program);
    const core = new IsolatedCore(program, at.folder);
    cores.push(core);
    await core.start();
    const before = await running(core);
    await appStart(at, core.env);
    const after = await running(core);
    expect({ pid: after.pid, program: after.program }).toEqual({ pid: before.pid, program: before.program });
    expect(after.uptime_ms).toBeGreaterThanOrEqual(before.uptime_ms);
    expect(readCoreOwner(at.owner)).toBeNull();
  }, TEST_MS);

  it("updates the core the app's own start made onto the bundled hc, and records it again", async () => {
    const at = app();
    const core = new IsolatedCore(at.copy, at.folder);
    cores.push(core);
    const log = openLog(join(at.root, "logs", "first.log"));
    let made: number | null;
    try {
      made = await startCore(at.copy, core.env, log, 30_000, join(at.root, "home"));
    } finally {
      await new Promise<void>((resolve) => log.end(resolve));
    }
    await core.adopt();
    if (made === null) throw new Error("the app's start named no core it made");
    expect(await recordCoreOwner(at.owner, made, core.env)).toBe(true);
    await appStart(at, core.env);
    const after = await running(core);
    expect(after.pid).not.toBe(made);
    expect(after.program).toBe(realpathSync(join(at.data, "hc-real")));
    expect(readCoreOwner(at.owner)?.pid).toBe(after.pid);
  }, TEST_MS);
});
