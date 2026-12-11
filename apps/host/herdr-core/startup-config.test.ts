import { afterEach, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RuntimeAgents, startCoreConfig, startRuntime } from "./runtime.ts";

/** this PC's agents are not read here: herdr-core starts without them */
const noAgents: RuntimeAgents = { adapter: { opencodeTitled: () => [], opencodeRoots: () => [] }, resumeReports: () => null };
const noLogin = async () => ({});

const NAMES = ["OVIS_RUNTIME", "HERDR_SOCKET", "HC_SOCKET", "HC_SESSION", "OVIS_HC_ENV", "OVIS_DESKTOP_APP", "OVIS_APP_SESSION_FILE"] as const;
const previous = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));
const dirs: string[] = [];
afterEach(() => {
  for (const [name, value] of Object.entries(previous)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * The desktop app's server started on hc session `session`, the app having recorded `recorded` as its own: hc's settings
 * file as `config` leaves it (null: none), and the file once the start's own writes are done.
 */
async function afterStart(session: string, recorded: string, config: string | null): Promise<string | null> {
  const dir = mkdtempSync(join(tmpdir(), "ovis-hc-startup-config-"));
  dirs.push(dir);
  const bin = join(dir, "herdr-core");
  writeFileSync(bin, "#!/bin/sh\necho 'hc 0.1.17'\n", { mode: 0o755 });
  const file = join(dir, "config", "herdr-core", "config.toml");
  if (config !== null) {
    mkdirSync(join(dir, "config", "herdr-core"), { recursive: true });
    writeFileSync(file, config);
  }
  mkdirSync(join(dir, "data"));
  writeFileSync(join(dir, "data", "hc-session"), `${recorded}\n`);
  process.env["OVIS_RUNTIME"] = "herdr-core";
  process.env["HC_SOCKET"] = join(dir, "hc.sock");
  process.env["HC_SESSION"] = session;
  process.env["OVIS_HC_ENV"] = JSON.stringify({ XDG_CONFIG_HOME: join(dir, "config"), HC_SESSION: session });
  process.env["OVIS_DESKTOP_APP"] = "1";
  process.env["OVIS_APP_SESSION_FILE"] = join(dir, "data", "hc-session");
  const adapter = await startRuntime(join(dir, "state"), noAgents, async () => ({ bin, version: "0.1.17" }), noLogin);
  if (!adapter) throw new Error("runtime did not start");
  try {
    await startCoreConfig(true);
    return existsSync(file) ? readFileSync(file, "utf8") : null;
  } finally {
    await adapter.stop();
  }
}

it.skipIf(process.platform === "win32")("writes nothing into hc's settings file by itself for the desktop app on the shared session, whether it has one or not", async () => {
  const theirs = "# mine\nrestore_screen = false\n";
  expect([await afterStart("default", "default", null), await afterStart("default", "default", theirs)]).toEqual([null, theirs]);
});

it.skipIf(process.platform === "win32")("still writes history_mb on the app's own session, where it names none", async () => {
  expect(await afterStart("ovis", "ovis", null)).toBe("history_mb = 10\n");
});
