/**
 * The desktop app's own hc session, and the one rule about it every part of Ovis follows. At each launch the app
 * records the session it starts its core on in `<userData>/hc-session` (APP_SESSION unless HC_SESSION names another,
 * as staging's `ost` does; apps/desktop/src/children.ts coreSession). A core on that recorded session is the app's,
 * unless it is `default`: the shared session is never the app's to stop. Where hc puts a session's socket is
 * core-socket.ts sessionSocket. The uninstallers, which cannot import this, read the file and work out the socket the
 * same way (app-session.test.ts holds them to it).
 */
import { closeSync, constants, existsSync, fstatSync, openSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { isAbsolute, join } from "node:path";
import { MAX_CONFIG_BYTES } from "./config-file.ts";
import { plainSession, sessionSocket } from "./core-socket.ts";
import { sameSocket } from "./test-session.ts";
import { userHome } from "../protocol/user-home.ts";

/** the session the app starts its core on when HC_SESSION names none */
export const APP_SESSION = "ovis";
/** the file in the app's data folder (`<userData>`) that names the session the app last started its core on */
export const APP_SESSION_FILE = "hc-session";

/** Records `session` as the app's in `file` (written whole, then renamed into place); a name hc would not take records none. */
export function writeAppSession(file: string, session: string, _endpoint?: string): void {
  const name = plainSession(session);
  if (name === null) {
    rmSync(file, { force: true });
    return;
  }
  writeFileSync(`${file}.tmp`, `${name}\n`);
  renameSync(`${file}.tmp`, file);
}

/** The session `file` records: its text less trailing newlines, when that is a name hc takes; null otherwise, or when it is not a regular file. */
export function readAppSession(file: string): string | null {
  try {
    if (!statSync(file).isFile()) return null;
    return plainSession(readFileSync(file, "utf8").replace(/\n+$/, ""));
  } catch {
    return null;
  }
}

export function readAppRecord(file: string): { session: string; endpoint: string | null } | null {
  const session = readAppSession(file);
  return session === null ? null : { session, endpoint: null };
}

/** whether a core on hc session `session` is the app's, given the session it recorded (`readAppSession`) */
export const appOwnsSession = (session: string, recorded: string | null): boolean =>
  recorded !== null && plainSession(recorded) !== null && recorded !== "default" && session === recorded;

/**
 * What a running core where hc in an environment reaches is to the app: positively its own (`app`, at `socket`), none
 * there, or not known to be its own (`unknown`, and why). Only of `app` does Settings say a newer hc of the app's
 * waits for its next start (apps/host/herdr-core/newer-hc.ts).
 */
export type AppCore = { kind: "app"; socket: string } | { kind: "none" } | { kind: "unknown"; reason: string };

type Env = Record<string, string | undefined>;

/**
 * The core hc in `env` reaches, as the app's when the session it names is `recorded` (appOwnsSession), at that
 * session's own address (no HC_SOCKET elsewhere, no config that may name a socket: configMayNameSocket), and one
 * listener there is held only by processes whose own environment serves that session at that address. Linux reads
 * that from /proc (as before-remove.sh does); Windows lists the session's pipe, refusing a twin that differs only in
 * case (as stop-ovis-core.ps1 does), but cannot tell the session behind it; elsewhere nothing can, so a running core
 * there is never known to be the app's.
 */
export function appCore(env: Env, recorded: string | null, platform: NodeJS.Platform = process.platform): AppCore {
  const unknown = (reason: string): AppCore => ({ kind: "unknown", reason });
  const session = env["HC_SESSION"]?.trim() || "default";
  if (!appOwnsSession(session, recorded)) return unknown(`session ${session} is not the one the app recorded`);
  if (configMayNameSocket(configFile(env, platform))) return unknown("hc's config may name a socket of its own");
  const socket = sessionSocket(session, { env, platform });
  const identity = sameSocket(socket);
  if (env["HC_SOCKET"] && sameSocket(env["HC_SOCKET"]) !== identity) return unknown("HC_SOCKET names another socket");
  if (platform === "win32") return windowsPipe(socket);
  if (platform !== "linux") return existsSync(socket) ? unknown("the session behind a socket cannot be read here") : { kind: "none" };
  let listeners: string[];
  try { listeners = listening(readFileSync("/proc/net/unix", "latin1"), identity); } catch { return unknown("the listening sockets cannot be read"); }
  if (listeners.length === 0) return { kind: "none" };
  if (listeners.length > 1) return unknown("more than one listener is bound there");
  const holders = socketHolders(listeners[0]!);
  if (holders.length !== 1) return unknown(holders.length === 0 ? "no process is seen to hold the listener" : "more than one process holds the listener");
  const pid = holders[0]!;
  if (!servesSession(pid, session, identity, platform)) return unknown(`process ${pid} does not serve session ${session} there by its own environment`);
  return { kind: "app", socket };
}

/**
 * Whether the core hc in `env` reaches is the one the app's removal will find for the session it names, so that a
 * record of that session (writeAppSession) means that core: no HC_SOCKET, a config that names no socket for certain
 * (configMayNameSocket), and that session's own socket the very one before-remove.sh and stop-ovis-core.ps1 work out.
 * On Linux they work it out in a clean environment, under the account's home and /run/user/<uid> where that folder is
 * there, so a launch under another runtime or state folder is not one they would find; elsewhere under the user's own
 * home and name.
 */
export function removableAddress(env: Env, platform: NodeJS.Platform = process.platform): boolean {
  if (env["HC_SOCKET"] || configMayNameSocket(configFile(env, platform))) return false;
  const session = env["HC_SESSION"]?.trim() || APP_SESSION;
  const user = userInfo();
  const run = platform === "linux" && existsSync(`/run/user/${user.uid}`) ? `/run/user/${user.uid}` : null;
  const remover = platform === "linux" ? { HOME: user.homedir, ...(run === null ? {} : { XDG_RUNTIME_DIR: run }) } : { HOME: user.homedir, USERNAME: process.env["USERNAME"] };
  return sameSocket(sessionSocket(session, { env, platform })) === sameSocket(sessionSocket(session, { env: remover, home: user.homedir, platform, userRuntimeDir: run }));
}

/** Windows lists pipes but cannot say which session the server behind one serves: listed (or a case-only twin), never the app's for certain */
function windowsPipe(socket: string): AppCore {
  const name = socket.replace(/^\\\\\.\\pipe\\/i, "");
  let pipes: string[];
  try { pipes = readdirSync("\\\\.\\pipe\\"); } catch { return { kind: "unknown", reason: "the pipes cannot be listed" }; }
  if (pipes.some((pipe) => pipe.toLowerCase() === name.toLowerCase())) return { kind: "unknown", reason: "the session behind a pipe cannot be read on Windows" };
  return { kind: "none" };
}

/** the inodes of the listening sockets bound where `identity` names, from /proc/net/unix (Flags 00010000: listening; the path is the rest of the line) */
function listening(table: string, identity: string): string[] {
  const row = /^ *[0-9A-Fa-f]+: [0-9A-Fa-f]+ [0-9A-Fa-f]+ ([0-9A-Fa-f]+) [0-9A-Fa-f]+ [0-9A-Fa-f]+ +([0-9]+) (.+)$/;
  return table.split("\n").slice(1).flatMap((line) => {
    const match = row.exec(line);
    return match !== null && match[1] === "00010000" && isAbsolute(match[3]!) && sameSocket(match[3]!) === identity ? [match[2]!] : [];
  });
}

/** the processes holding socket inode `inode` open, among this user's (another's fds cannot be read, nor its core reached) */
function socketHolders(inode: string): number[] {
  const holders: number[] = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^[0-9]+$/.test(entry)) continue;
    let fds: string[];
    try { fds = readdirSync(`/proc/${entry}/fd`); } catch { continue; }
    if (fds.some((fd) => { try { return readlinkSync(`/proc/${entry}/fd/${fd}`) === `socket:[${inode}]`; } catch { return false; } })) holders.push(Number(entry));
  }
  return holders;
}

/**
 * Whether process `pid` serves `session` where `identity` names by its own environment, as hc works it out: HC_SESSION
 * names the session, and HC_SOCKET is that socket, or, without one, its hc config names no socket and its session's
 * own socket is that one. Its environment is read NUL by NUL, so a line break inside a value stays part of it.
 */
function servesSession(pid: number, session: string, identity: string, platform: NodeJS.Platform): boolean {
  let own: Env;
  try { own = Object.fromEntries(readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").filter((entry) => entry.includes("=")).map((entry) => [entry.slice(0, entry.indexOf("=")), entry.slice(entry.indexOf("=") + 1)])); } catch { return false; }
  if (own["HC_SESSION"]?.trim() !== session) return false;
  const socket = own["HC_SOCKET"];
  if (socket) return isAbsolute(socket) && sameSocket(socket) === identity;
  if (!own["HOME"] || configMayNameSocket(configFile(own, platform))) return false;
  return sameSocket(sessionSocket(session, { env: own, home: own["HOME"], platform })) === identity;
}

/** hc's config.toml for `env`, as core-socket.ts coreSocket finds it */
function configFile(env: Env, platform: NodeJS.Platform): string {
  return join(env["XDG_CONFIG_HOME"] || join(userHome(env, platform), ".config"), "herdr-core", "config.toml");
}

/** the scalar a bare key may take on its line: a basic string, a literal string, a number, true or false, then maybe a comment */
const PLAIN = /^\s*([A-Za-z0-9_-]+)\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*'|[+-]?[0-9][0-9_]*(?:\.[0-9][0-9_]*)?(?:[eE][+-]?[0-9][0-9_]*)?|true|false)\s*(?:#.*)?$/;

/**
 * Whether hc's config at `path` may name a socket, read without a TOML parser (the desktop app's main process runs
 * under Node). It names none for certain only when it is not there, or when every line before its first table is
 * blank, a comment, or `<bare key other than socket> = <scalar>` whole on that line (PLAIN). Anything else (an array,
 * an inline table, a multiline string, a quoted or dotted key), a file that is no regular one, one larger than a
 * config, or one that cannot be read, may. before-remove.sh's config_names_socket and stop-ovis-core.ps1 read it the same way.
 */
export function configMayNameSocket(path: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_CONFIG_BYTES) return true;
    for (const line of readFileSync(fd, "utf8").split("\n")) {
      if (/^\s*(?:#.*)?$/.test(line)) continue;
      if (/^\s*\[/.test(line)) return false;
      const plain = PLAIN.exec(line);
      if (plain === null || plain[1] === "socket") return true;
    }
    return false;
  } catch { return true; }
  finally { closeSync(fd); }
}
