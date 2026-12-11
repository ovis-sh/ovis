import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { coreFolder, IsolatedCore, stoppedCleanly } from "../../../scripts/test-hc.ts";
import { APP_SESSION_FILE, writeAppSession } from "../../../packages/hc/app-session.ts";
import { installCore, openLog } from "./children.ts";

/**
 * The app's start beside a running core, on a real hc. The app's copy in its data folder is older than the hc it
 * bundles, so the app would update it; that update (`hc update --from`) restarts the running core onto the app's hc.
 * Only a core positively the app's may be: the one listener at the exact address of the app's session, held by a
 * process whose own environment serves that session there. A core serving another session at that address, one hc
 * reaches through HC_SOCKET or a socket its config names, keeps its pid, uptime and program, and the app runs no hc
 * command that could reach it (the copy is replaced as a file). Linux only: listeners and their holders are read from
 * /proc.
 */
const bin = process.env["OVIS_TEST_HC_BIN"];
const TEST_MS = 60_000;

/** the running core and how the app's environment reaches it */
type Case =
  | { kind: "own"; session: string }
  | { kind: "serves another session at the app's address" }
  | { kind: "HC_SOCKET elsewhere" }
  | { kind: "config names a socket" };

describe.skipIf(!bin || process.platform !== "linux")("the app's start beside a running core", () => {
  const cores: IsolatedCore[] = [];

  afterEach(async () => {
    for (const core of cores.splice(0)) expect(stoppedCleanly(await core.stop())).toBe(true);
  }, TEST_MS);

  /** a core started outside the app from the app's own copy (an older hc than the one it bundles), then the app's start */
  async function running(at: Case) {
    const folder = coreFolder();
    const { root } = folder;
    mkdirSync(join(root, "run", "herdr-core"), { mode: 0o700 });
    const appSession = at.kind === "own" ? at.session : "ovis";
    const own = join(root, "run", "herdr-core", `${appSession}.sock`);
    const elsewhere = join(root, "run", "elsewhere.sock");
    const coreEnv = at.kind === "own" ? { ...folder.env, HC_SESSION: appSession, HC_SOCKET: own }
      : at.kind === "serves another session at the app's address" ? { ...folder.env, HC_SESSION: "work", HC_SOCKET: own }
      : { ...folder.env, HC_SESSION: appSession, HC_SOCKET: elsewhere };
    const appEnv: Record<string, string> = { ...folder.env, HC_SESSION: appSession, HC_SOCKET: at.kind === "HC_SOCKET elsewhere" ? elsewhere : own };
    if (at.kind === "config names a socket") {
      delete appEnv["HC_SOCKET"];
      mkdirSync(join(root, "config", "herdr-core"), { recursive: true });
      writeFileSync(join(root, "config", "herdr-core", "config.toml"), `socket = "${elsewhere}"\n`);
    }
    const bundled = join(root, "bundle", "herdr-core");
    mkdirSync(join(root, "bundle"));
    copyFileSync(bin!, bundled);
    const userData = join(root, "data");
    const data = join(userData, "bin");
    mkdirSync(data, { recursive: true });
    writeAppSession(join(userData, APP_SESSION_FILE), appSession);
    copyFileSync(bin!, join(data, "hc-real"));
    const copy = join(data, "herdr-core");
    // logs every command but `--version` that reaches it, then runs the real hc
    writeFileSync(copy, `#!/bin/sh\nif [ "$1" = --version ]; then echo 'hc 0.1.0'; exit 0; fi\necho "$*" >> '${join(root, "asked")}'\nexec "$(dirname "$0")/hc-real" "$@"\n`);
    chmodSync(copy, 0o755);
    const core = new IsolatedCore(copy, { root, env: coreEnv });
    cores.push(core);
    await core.start();
    const read = async () => {
      const { pid, uptime_ms } = JSON.parse((await core.hc(["server", "status", "--json"])).out) as { pid: number; uptime_ms: number };
      return { pid, uptime_ms, program: readlinkSync(`/proc/${pid}/exe`) };
    };
    const before = await read();
    // what the test itself asked the copy so far (its start, its status read): the app's asks come after
    const startedBy = existsSync(join(root, "asked")) ? readFileSync(join(root, "asked"), "utf8") : "";
    const log = openLog(join(root, "logs", "ovis.log"));
    try {
      await installCore(bundled, data, appEnv, log);
    } finally {
      await new Promise<void>((resolve) => log.end(resolve));
    }
    const askedByApp = (existsSync(join(root, "asked")) ? readFileSync(join(root, "asked"), "utf8") : "").slice(startedBy.length).trim();
    return { before, after: await read(), askedByApp, hcReal: realpathSync(join(data, "hc-real")), copy, bundled };
  }

  it.each([
    { kind: "serves another session at the app's address" },
    { kind: "HC_SOCKET elsewhere" },
    { kind: "config names a socket" },
  ] as const)("leaves a core that is not positively the app's as it runs, and asks hc nothing ($kind)", async (at) => {
    const { before, after, askedByApp, copy, bundled } = await running(at);
    expect({ pid: after.pid, program: after.program, askedByApp }).toEqual({ pid: before.pid, program: before.program, askedByApp: "" });
    expect(after.uptime_ms).toBeGreaterThanOrEqual(before.uptime_ms);
    // the copy is still brought up to the bundled hc, as a file
    expect(readFileSync(copy)).toEqual(readFileSync(bundled));
  }, TEST_MS);

  it.each(["ovis", "ost"])("updates the core of the app's session %s onto the bundled hc, whoever started it", async (session) => {
    const { before, after, hcReal } = await running({ kind: "own", session });
    expect(after.pid).not.toBe(before.pid);
    expect(after.program).toBe(hcReal);
  }, TEST_MS);
});
