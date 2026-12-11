import { dlopen, FFIType } from "bun:ffi";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { HcConnection, HcError } from "../../../packages/hc/connection.ts";
import { isRecord } from "../../../packages/hc/record.ts";
import { connectCoreSocket } from "../../../packages/hc/socket-transport.ts";
import { pipeName } from "../../../packages/hc/test-session.ts";
import { holdForLife, OwnerGuardBusy } from "../platform/owner-guard.ts";

/**
 * One Ovis server serves a herdr-core. Two on one core (each on a state folder of its own, which state-folder.ts keeps
 * apart) would both serve it: an agent's approval cards reach only the server that started it, a device subscribed to
 * both is told each finish twice, and both write resume reports into the same terminals.
 *
 * The core is named once, as its endpoint (coreEndpoint): the socket path every spelling of it resolves to, or the
 * pipe's name. The server holds a lock named after that endpoint for its whole life, taken before it reaches the core,
 * and its line to the core is pinned to the same endpoint (runtime.ts), so what it locked is what it serves. The kernel
 * lets go of the lock when the server ends, however it ends: no clock and no heartbeat are read. Where the OS has a
 * namespace for such a name, the lock lives there and nothing on disk can be replaced under it:
 * - Linux: a unix socket bound in the abstract namespace, its name the user's uid and a hash of the endpoint.
 * - Windows: a mutex in the machine's `Global\` namespace under a hash of the pipe's name, as a pipe is reached from
 *   every session of the machine; Windows abandons it when its holder ends.
 * - macOS (no abstract sockets) and any other: an flock (owner-guard.ts) on a file in the app's support folder in the
 *   user's own home, refused unless every folder up to `/` is the user's or root's and no other account's mode bits
 *   let it write there.
 *
 * The core's `ovis-server` document only says which Ovis holds the lock and where to open it, for the message a second
 * server shows. It decides nothing: a record a killed server left behind only names that server until the next holder
 * writes its own.
 */
export const SERVER_DOC = "ovis-server";
/** how long a read or write of the document may take: it never holds up a start or a stop for longer */
const DOC_MS = 2_000;

/** The Ovis that serves a core, as its `ovis-server` document names it. */
export interface CoreServer {
  pid: number;
  /** the state folder it serves from, resolved */
  state: string;
  /** the desktop app's own server */
  desktop: boolean;
  /** where to open it, once it listens */
  url: string | null;
}

/** The one name of a core: `path`, what the server's line connects to, and `key`, what its lock is named after. */
export interface CoreEndpoint {
  path: string;
  key: string;
}

/** This server may not serve the core: it does not start (no failure to reach herdr-core, so no fallback to herdr either). */
export class CoreLockRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CoreLockRefusal";
  }
}

const reason = (error: unknown): string => (error as NodeJS.ErrnoException)?.code ?? (error instanceof Error ? error.message : String(error));

/** what a socket path is looked up through: the filesystem, or a stand-in in a test */
export interface PathLookup {
  /** the entry itself, a link not followed; undefined where there is none */
  lstat: (path: string) => { isSymbolicLink(): boolean; isDirectory(): boolean } | undefined;
  readlink: (path: string) => string;
  /** an entry that is there, as the filesystem names it (on a case-insensitive volume, in the case it was made in) */
  realpath: (path: string) => string;
}

const filesystem: PathLookup = {
  lstat: (path) => lstatSync(path, { throwIfNoEntry: false }),
  readlink: (path) => readlinkSync(path),
  realpath: (path) => realpathSync.native(path),
};

/** as many links as a lookup follows before it gives up (Linux's MAXSYMLINKS) */
const LINKS_FOLLOWED = 40;

/**
 * A key in one case: ASCII letters lower-cased, nothing else touched. ext4's casefold, APFS, HFS+ and NTFS all fold ASCII
 * exactly so, and ASCII has nothing a volume ignores; past ASCII their folds differ, so a name there is refused
 * (asciiName) rather than guessed.
 */
const asciiLower = (path: string): string => path.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

/**
 * A name the lock can key without guessing a volume's fold: printable ASCII only. Another character could be taken by
 * a case-folding volume as a different spelling (ß and ss, a soft hyphen, combining marks), so it is refused.
 */
function asciiName(name: string, at: string): void {
  if (!/^[\x20-\x7e]+$/.test(name)) throw new Error(`"${name}" in ${at} is not plain ASCII, so Ovis cannot tell which other spellings a case-folding volume takes for it; name the socket and its new folders in ASCII`);
}

/** a path's last name, as a socket's must be: not empty (a trailing slash), not "." or ".." */
const namesAFile = (path: string): boolean => !/(?:^|\/)(?:\.\.?)?$/.test(path);

const notAFile = (path: string): Error => Object.assign(new Error(`${path} names a folder (it ends with "/", "." or ".."), not a socket`), { code: "ENOTDIR" });

/**
 * `socket` looked up as the kernel looks up a path, one name at a time: a link is replaced by its target where it
 * stands, so a `..` after a folder link is the parent of where that link points; a name after anything but a folder
 * (`file/..`, `file/x`) is refused, as a lookup fails there (ENOTDIR), and so is a socket named as a folder (a trailing
 * `/`, `.` or `..`), in the path given or in a link's target; every entry that is there is named as the filesystem
 * names it. Names past the last entry that is there (a core not started yet) stay as given in `path`, and a `..` after
 * one of those, which no lookup can follow, is refused. Nothing is made.
 *
 * `key`: what the core's lock is named after, `path` with its ASCII letters lower-cased (asciiLower). The socket's
 * name and every folder not made yet must be printable ASCII (asciiName); folders already there are named as the
 * filesystem names them, whatever their letters. Making the socket or a missing folder on its way changes no key, and
 * two spellings of one socket that differ in case share one key on any volume. On a case-sensitive volume two sockets
 * that differ only in case share it too: a second server there is refused, never let in.
 */
function lookUpSocket(socket: string, fs: PathLookup, cwd: string): { path: string; key: string } {
  if (!namesAFile(socket)) throw notAFile(socket);
  let at = socket.startsWith("/") ? "/" : fs.realpath(cwd);
  let folder = true;
  const names = socket.split("/").filter((name) => name !== "");
  let missing = false;
  let links = 0;
  for (let name = names.shift(); name !== undefined; name = names.shift()) {
    if (!missing && !folder) throw Object.assign(new Error(`${at} is not a folder, so nothing can be looked up past it`), { code: "ENOTDIR" });
    if (name === ".") continue;
    if (name === "..") {
      if (missing) throw new Error(`a ".." after ${at}, which is not there, names nothing a lookup can reach`);
      at = dirname(at);
      continue;
    }
    const next = join(at, name);
    if (missing) { asciiName(name, at); at = next; continue; }
    const entry = fs.lstat(next);
    if (entry === undefined) { asciiName(name, at); missing = true; at = next; continue; }
    if (!entry.isSymbolicLink()) { at = fs.realpath(next); folder = entry.isDirectory(); continue; }
    if (++links > LINKS_FOLLOWED) throw new Error(`more than ${LINKS_FOLLOWED} links`);
    const target = fs.readlink(next);
    // the link is the socket's own name: its target must name a file too
    if (names.length === 0 && !namesAFile(target)) throw notAFile(`${next} -> ${target}`);
    names.unshift(...target.split("/").filter((part) => part !== ""));
    if (target.startsWith("/")) at = "/";
  }
  // the socket's own name, as the filesystem has it when it is there already
  asciiName(basename(at), dirname(at));
  return { path: at, key: asciiLower(at) };
}

/** The socket path every spelling of `socket` names (lookUpSocket). */
export function canonicalSocket(socket: string, fs: PathLookup = filesystem, cwd: () => string = () => process.cwd()): string {
  return lookUpSocket(socket, fs, cwd()).path;
}

/**
 * The core at `socket` (as hc names it: HC_SOCKET, its settings, or its session's default) under the one name every
 * spelling of it resolves to (lookUpSocket on POSIX, looked up through `fs`). A Windows pipe is its name as Windows
 * opens it, compared in one case.
 */
export function coreEndpoint(socket: string, platform: NodeJS.Platform = process.platform, fs: PathLookup = filesystem): CoreEndpoint {
  if (platform === "win32") {
    const name = pipeName(socket);
    return { path: `\\\\.\\pipe\\${name}`, key: name.toLowerCase() };
  }
  try { return lookUpSocket(socket, fs, process.cwd()); }
  catch (error) { throw new CoreLockRefusal(`the herdr-core socket ${socket} could not be resolved (${reason(error)})`); }
}

/** a lock's name for an endpoint: the same for every process of the user, and none other's */
const lockName = (key: string): string => `ovis-core-${createHash("sha256").update(key).digest("hex").slice(0, 32)}`;

/**
 * The name of the core's lock where this OS keeps it: Linux's abstract socket names (the uid in it), Windows' `Global\`
 * kernel namespace (a pipe is reached from every session of the machine, so its lock is seen from all of them), a file
 * name elsewhere.
 */
export function coreLockName(endpoint: CoreEndpoint, platform: NodeJS.Platform = process.platform): string {
  switch (platform) {
    case "linux":
    case "android":
      return `${lockName(endpoint.key)}-${process.getuid!()}`;
    case "win32":
      return `Global\\${lockName(endpoint.key)}`;
    case "darwin":
    case "aix":
    case "cygwin":
    case "freebsd":
    case "haiku":
    case "netbsd":
    case "openbsd":
    case "sunos":
      return `${lockName(endpoint.key)}.lock`;
  }
}

/**
 * Holds the core's lock for the rest of this process: its release, or null where another process holds it. A lock
 * that cannot be taken at all is a refusal too: Ovis does not serve a core it cannot hold alone.
 */
export function takeCoreLock(endpoint: CoreEndpoint, platform: NodeJS.Platform = process.platform): (() => void) | null {
  const name = coreLockName(endpoint, platform);
  switch (platform) {
    case "linux":
    case "android":
      return abstractLock(name);
    case "win32":
      return mutexLock(name);
    case "darwin":
    case "aix":
    case "cygwin":
    case "freebsd":
    case "haiku":
    case "netbsd":
    case "openbsd":
    case "sunos":
      // the app's own support folder, which nothing clears as it clears caches
      return userFileLock(join(userInfo().homedir, "Library", "Application Support", "Ovis", "core-locks"), name);
  }
}

/** A unix socket bound at `\0name`: the kernel takes the name back when the socket closes, with its process at the latest. */
function abstractLock(name: string): (() => void) | null {
  let listener: Bun.UnixSocketListener<undefined>;
  try { listener = Bun.listen({ unix: `\0${name}`, socket: { open: (socket) => { socket.end(); }, data: () => {} } }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") return null;
    throw new CoreLockRefusal(`the herdr-core lock @${name} could not be taken (${reason(error)}), and Ovis serves no herdr-core it cannot hold alone`);
  }
  // the lock is no reason for the process to stay up
  listener.unref();
  return () => listener.stop(true);
}

const WAIT_OBJECT_0 = 0, WAIT_ABANDONED = 0x80, WAIT_TIMEOUT = 0x102;
/** the mutexes this process holds: a mutex is its owning thread's again at every wait, so a second take here is refused here */
const heldMutexes = new Set<string>();

/** A named mutex owned by this thread: Windows abandons it, and the next waiter gets it, when its holder ends. */
function mutexLock(name: string): (() => void) | null {
  if (heldMutexes.has(name)) return null;
  const { symbols: kernel } = dlopen("kernel32.dll", {
    CreateMutexW: { args: [FFIType.ptr, FFIType.i32, FFIType.ptr], returns: FFIType.u64 },
    WaitForSingleObject: { args: [FFIType.u64, FFIType.u32], returns: FFIType.u32 },
    ReleaseMutex: { args: [FFIType.u64], returns: FFIType.i32 },
    CloseHandle: { args: [FFIType.u64], returns: FFIType.i32 },
    GetLastError: { args: [], returns: FFIType.u32 },
  });
  const handle = kernel.CreateMutexW(null, 0, Buffer.from(`${name}\0`, "utf16le"));
  if (handle === 0n) throw new CoreLockRefusal(`the herdr-core lock ${name} could not be made (error ${kernel.GetLastError()}), and Ovis serves no herdr-core it cannot hold alone`);
  const waited = kernel.WaitForSingleObject(handle, 0);
  if (waited === WAIT_OBJECT_0 || waited === WAIT_ABANDONED) {
    heldMutexes.add(name);
    return () => {
      heldMutexes.delete(name);
      kernel.ReleaseMutex(handle);
      kernel.CloseHandle(handle);
    };
  }
  const error = kernel.GetLastError();
  kernel.CloseHandle(handle);
  if (waited === WAIT_TIMEOUT) return null;
  throw new CoreLockRefusal(`the herdr-core lock ${name} could not be taken (wait ${waited}, error ${error}), and Ovis serves no herdr-core it cannot hold alone`);
}

/**
 * An flock on the lock `file` in `folder`, made 0700 where missing. Refused unless the folder and every one above it
 * are this user's or root's and writable by no other account by their mode bits: a lock file that someone else could
 * replace would leave its holder locking a file nobody else opens. No folder's mode is changed. ACLs and a link
 * replaced between two starts are not looked at (a follow-up names them).
 */
export function userFileLock(folder: string, file: string): (() => void) | null {
  const uid = process.getuid!();
  let real: string;
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    real = realpathSync.native(folder);
  } catch (error) { throw new CoreLockRefusal(`the herdr-core lock's folder ${folder} could not be made (${reason(error)})`); }
  for (let at = real; ; at = dirname(at)) {
    const { uid: owner, mode } = statSync(at);
    if ((owner !== uid && owner !== 0) || (mode & 0o022) !== 0) throw new CoreLockRefusal(`the herdr-core lock's folder ${real} is not safe: ${at} may be changed by another account, so Ovis does not hold the core's lock there`);
    if (dirname(at) === at) break;
  }
  try { return holdForLife(join(real, file), "exclusive"); }
  catch (error) {
    if (error instanceof OwnerGuardBusy) return null;
    throw new CoreLockRefusal(`the herdr-core lock in ${real} could not be taken (${reason(error)}), and Ovis serves no herdr-core it cannot hold alone`);
  }
}

/** The record a server wrote, or null for anything else (none, a cleared one, one no Ovis writes). */
export function parseServer(value: unknown): CoreServer | null {
  if (!isRecord(value)) return null;
  const { pid, state, desktop, url } = value;
  if (typeof pid !== "number" || typeof state !== "string") return null;
  return { pid, state, desktop: desktop === true, url: typeof url === "string" ? url : null };
}

/** What a server that may not serve the core says: which Ovis holds it and where to open it, as far as its record says. */
export function refusalText(holder: CoreServer | null, socket: string): string {
  if (holder === null) return `Another Ovis already serves this herdr-core (${socket}): close it to serve the core from this one, or open that one`;
  const who = `${holder.desktop ? "the Ovis app" : "an Ovis server"} (pid ${holder.pid}, state folder ${holder.state})`;
  return `Another Ovis already serves this herdr-core (${socket}): ${who}${holder.url ? `, open at ${holder.url}` : ""}. Close it to serve the core from this one, or open that one`;
}

/** Where a server listening on `hostname` opens in a browser: a wildcard address as loopback, an IPv6 one in brackets. */
export function serverUrl(hostname: string, port: number): string {
  const host = hostname === "0.0.0.0" || hostname === "::" ? "127.0.0.1" : hostname;
  return `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
}

/**
 * The server the core's document names, read straight over the core's socket (socket-transport.ts), which starts no
 * core: null where none answers there, the document names none, or it cannot be read in time.
 */
export async function readServer(socket: string): Promise<CoreServer | null> {
  let hc: HcConnection | null = null;
  try {
    const transport = await connectCoreSocket(socket);
    hc = new HcConnection(() => transport);
    return parseServer((await hc.call("doc.get", { name: SERVER_DOC }, DOC_MS)).value);
  } catch {
    return null;
  } finally {
    hc?.close();
  }
}

const message = (error: unknown): string => error instanceof Error ? error.message : String(error);

/**
 * This server's record in the core's document, written by the holder of the core's lock only: published as it starts
 * and again with its URL once it listens, cleared as it stops. A write never fails the server (a failure is logged)
 * and each one waits for the one before.
 */
export class ServerRecord {
  /** the version of this server's last write, null until it wrote one */
  private version: number | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly hc: Pick<HcConnection, "call">, private readonly me: Omit<CoreServer, "url">) {}

  publish(url: string | null): Promise<void> {
    return this.queue(async () => {
      const value: CoreServer = { ...this.me, url };
      for (let attempt = 0; ; attempt++) {
        // a record another writer left (a killed server, an Ovis without this lock) is replaced at the version read
        const at = this.version ?? (await this.hc.call("doc.get", { name: SERVER_DOC }, DOC_MS)).version;
        try {
          this.version = (await this.hc.call("doc.set", { name: SERVER_DOC, value, version: at }, DOC_MS)).version;
          return;
        } catch (error) {
          if (!(error instanceof HcError && error.kind === "conflict") || attempt > 0) throw error;
          this.version = null;
        }
      }
    }, "could not say on the core which Ovis serves it");
  }

  /** Clears the record this server wrote, after every write before it; one a later writer left since stays. */
  clear(): Promise<void> {
    return this.queue(async () => {
      if (this.version === null) return;
      try { await this.hc.call("doc.set", { name: SERVER_DOC, value: null, version: this.version }, DOC_MS); }
      catch (error) { if (!(error instanceof HcError && error.kind === "conflict")) throw error; }
      this.version = null;
    }, "could not clear its record on the core");
  }

  private queue(write: () => Promise<void>, failed: string): Promise<void> {
    this.writing = this.writing.then(write).catch((error: unknown) => console.warn(`[herdr-core] this server ${failed}: ${message(error)}`));
    return this.writing;
  }
}
