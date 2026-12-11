/**
 * The herdr socket the running server is bound to, against the one this command expects: start's conflict and status's
 * line.
 */
import { sameSocket } from "../../packages/hc/test-session.ts";
import { parseBirth, readProcessBirth } from "../host/platform/process-owner.ts";
import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import { CONFIG_DIR, CONFIG_FILES, configuredSocket, configuredSocketValue, env, origin, OWNER_FILE, port, settleStateDir } from "./plugin-context.ts";
import { liveProcess, provedServer } from "./plugin-record.ts";
import { type AppHealth, profileRecord } from "./plugin-server.ts";

function isNonHerdrRuntime(runtime: string | null | undefined): boolean {
  return runtime === "herdr-core";
}

function defaultHerdrSocket(vars: Readonly<Record<string, string | undefined>>): string | null {
  if (platform() === "win32") {
    const appData = vars["APPDATA"] ?? "";
    return appData === "" ? null : `${appData}\\herdr\\herdr.sock`;
  }
  return `${vars["HOME"] ?? homedir()}/.config/herdr/herdr.sock`;
}

/** Explicit herdr socket from plugin config or this command's environment (null when none was named or a non-herdr runtime is forced). */
function explicitHerdrSocket(): { readonly socket: string; readonly configured: boolean } | null {
  if (isNonHerdrRuntime(env["OVIS_RUNTIME"])) return null;
  if (configuredSocket) return { socket: configuredSocketValue, configured: true };
  if ((env["HERDR_SOCKET_PATH"] ?? "") !== "") return { socket: env["HERDR_SOCKET_PATH"]!, configured: false };
  if ((env["HERDR_SOCKET"] ?? "") !== "") return { socket: env["HERDR_SOCKET"]!, configured: false };
  return null;
}

/** The herdr socket this command expects Ovis to serve (config, herdr hook, environment, or default socket). */
export function expectedHerdrSocket(): string | null {
  if (isNonHerdrRuntime(env["OVIS_RUNTIME"])) return null;
  return explicitHerdrSocket()?.socket ?? defaultHerdrSocket(env);
}

/** Session label for a herdr socket path: `"session <name>"`, `"default session"`, or null for a custom socket path. */
function herdrSessionLabel(socket: string): string | null {
  const normalized = socket.replace(/^\\\\\.\\pipe\\/i, "");
  const named = /[/\\]herdr[/\\]sessions[/\\]([a-zA-Z0-9_-]{1,64})[/\\]herdr\.sock$/i.exec(normalized);
  if (named !== null) return `session ${named[1]}`;
  if (/[/\\]herdr[/\\]herdr\.sock$/i.test(normalized)) return "default session";
  return null;
}

function formatHerdrSocket(socket: string, detail?: string): string {
  const clean = socket.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
  const label = herdrSessionLabel(clean);
  const notes = [label, detail].filter((part): part is string => part !== null && part !== undefined && part !== "");
  return notes.length === 0 ? clean : `${clean} (${notes.join(", ")})`;
}

/** Read an explicit HERDR_SOCKET from a verified Linux server process's environment (fallback for older server.owner records). */
function readProcHerdrSocket(pid: number): string | null {
  if (platform() !== "linux") return null;
  try {
    const raw = readFileSync(`/proc/${pid}/environ`, "utf8");
    let socket: string | null = null;
    let runtime: string | null = null;
    for (const entry of raw.split("\0")) {
      const eq = entry.indexOf("=");
      if (eq <= 0) continue;
      const key = entry.slice(0, eq);
      const value = entry.slice(eq + 1);
      if (key === "HERDR_SOCKET" && value !== "") socket = value;
      else if (key === "OVIS_RUNTIME" && value !== "") runtime = value;
    }
    if (isNonHerdrRuntime(runtime)) return null;
    return socket;
  } catch {
    return null;
  }
}

function bridgeRegistryDir(): string {
  const legacy = join(platform() === "win32" ? homedir() : env["HOME"] || homedir(), ".config", "herdr-web-ui");
  if (platform() !== "win32") return join(legacy, "bridges");
  try {
    if (lstatSync(legacy).isSymbolicLink()) return join(resolve(dirname(legacy), readlinkSync(legacy)), "bridges");
  } catch {}
  return join(legacy, "bridges");
}

function descriptorMatchesLiveProcess(pid: number, recordedBirth: unknown): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH" || (code === "EPERM" && platform() !== "win32")) return false;
  }
  if (liveProcess(pid) === false) return false;
  if (recordedBirth === undefined) return true;
  const birth = parseBirth(recordedBirth);
  if (birth === null || birth.platform !== process.platform) return false;
  const now = readProcessBirth(pid);
  return now.state !== "absent" && (now.state !== "identified" || now.birth.value === birth.value);
}

/** Bound herdr socket from a live bridge descriptor matching `targetPort` (covers standalone / systemd `ovis-server serve`). */
function bridgeRegistryHerdrSocket(targetPort: number): string | null {
  const dir = bridgeRegistryDir();
  let entries: string[];
  try { entries = readdirSync(dir); } catch { return null; }
  const matches = new Map<string, string>();
  for (const name of entries) {
    if (!name.endsWith(".json")) continue;
    const record = profileRecord(join(dir, name)) as { port?: unknown; pid?: unknown; birth?: unknown; socket_path?: unknown } | null;
    if (typeof record !== "object" || record === null) continue;
    if (record.port !== targetPort || typeof record.socket_path !== "string" || record.socket_path === "" || typeof record.pid !== "number") continue;
    if (!descriptorMatchesLiveProcess(record.pid, record.birth)) continue;
    matches.set(sameSocket(record.socket_path), record.socket_path);
  }
  return matches.size === 1 ? [...matches.values()][0]! : null;
}

/** Bound herdr socket from the plugin's verified server.owner record (or its Linux /proc/<pid>/environ). */
function ownerHerdrSocket(targetPort: number): string | null {
  const pid = provedServer();
  if (pid === null) return null;
  let owner: { pid?: unknown; herdr_socket?: unknown; port?: unknown } | null;
  try { owner = JSON.parse(readFileSync(OWNER_FILE, "utf8")) as { pid?: unknown; herdr_socket?: unknown; port?: unknown } | null; } catch { return null; }
  if (owner?.pid !== pid) return null;
  if (typeof owner.port === "number" && owner.port !== targetPort) return null;
  if (typeof owner.herdr_socket === "string" && owner.herdr_socket !== "") return owner.herdr_socket;
  return readProcHerdrSocket(pid);
}

/** Bound herdr socket of the server currently serving `targetPort`, when locally verifiable. */
function runningHerdrSocket(targetPort = port): string | null {
  return ownerHerdrSocket(targetPort) ?? bridgeRegistryHerdrSocket(targetPort);
}

/** Warning message when the Ovis already on `origin` serves a different herdr socket than this command expects. */
export function socketConflict(runtime: string | null | undefined): string | null {
  if (isNonHerdrRuntime(runtime)) return null;
  settleStateDir();
  const bound = runningHerdrSocket();
  const expected = expectedHerdrSocket();
  if (bound === null || expected === null || sameSocket(bound) === sameSocket(expected)) return null;
  const settings = CONFIG_FILES.at(-1) ?? join(CONFIG_DIR, "env");
  const cli = env["OVIS_CLI_NAME"] || "ovis";
  return `Ovis is already running at ${origin}, but it is bound to ${formatHerdrSocket(bound)} instead of ${formatHerdrSocket(expected)}.\n`
    + `Stop it first (${cli} stop), pin HERDR_SOCKET in ${settings}, or run a separate instance with its own PORT and OVIS_STATE_DIR.`;
}

export function statusHerdrSocket(answer: AppHealth | null): string | null {
  if (isNonHerdrRuntime(answer?.herdrRuntime)) return null;
  const explicit = explicitHerdrSocket();
  if (answer !== null) {
    const bound = runningHerdrSocket();
    if (bound !== null) {
      if (explicit !== null && sameSocket(bound) !== sameSocket(explicit.socket)) {
        const clean = bound.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
        const label = herdrSessionLabel(clean);
        const note = label === null ? `expected ${formatHerdrSocket(explicit.socket)}` : `${label}; expected ${formatHerdrSocket(explicit.socket)}`;
        return `${clean} (${note})`;
      }
      return formatHerdrSocket(bound);
    }
    if (explicit?.configured) return formatHerdrSocket(explicit.socket, "configured");
    return null;
  }
  if (explicit !== null) return formatHerdrSocket(explicit.socket, explicit.configured ? "configured" : undefined);
  return null;
}
