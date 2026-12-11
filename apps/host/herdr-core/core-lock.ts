import { createHash } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, win32 } from "node:path";
import { type HcConnection, HcError } from "../../../packages/hc/connection.ts";
import { isRecord } from "../../../packages/hc/record.ts";
import { holdForLife, OwnerGuardBusy } from "../platform/owner-guard.ts";

/**
 * One Ovis server serves a herdr-core. Two on one core (each on a state folder of its own, which state-folder.ts keeps
 * apart) would both serve it: an agent's approval cards reach only the server that started it, a device subscribed to
 * both is told each finish twice, and both write resume reports into the same terminals.
 *
 * What keeps them apart is a kernel lock held for the server's whole life (owner-guard.ts `holdForLife`: flock on
 * POSIX, LockFileEx on Windows) on a file named after the core's endpoint: beside its socket, the socket's folder
 * resolved through its links, so every spelling of one socket names one file; on Windows, where a pipe has no folder,
 * in the user's own folder under a hash of the pipe's name. The kernel lets go when the server ends, however it ends,
 * so a killed server keeps nobody out and no clock or heartbeat is read. It is taken before the server reaches the core.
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

/** This server may not serve the core: it does not start (no failure to reach herdr-core, so no fallback to herdr either). */
export class CoreLockRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CoreLockRefusal";
  }
}

/** The file whose lock is the core's at `socket` (the socket path as hc names it, a pipe name on Windows). */
export function coreLockPath(socket: string, platform: NodeJS.Platform = process.platform, env: Record<string, string | undefined> = process.env): string {
  if (platform === "win32") {
    const digest = createHash("sha256").update(socket.toLowerCase()).digest("hex").slice(0, 32);
    return win32.join(env["LOCALAPPDATA"] || win32.join(homedir(), "AppData", "Local"), "Ovis", "core-locks", `${digest}.lock`);
  }
  const absolute = resolve(socket);
  // made as hc makes it, for a core that is not started yet
  mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
  return join(realpathSync.native(dirname(absolute)), `${basename(absolute)}.ovis-server.lock`);
}

/**
 * Holds the core's lock file for the rest of this process: its release, or null where another process holds it. A
 * lock that cannot be taken at all is a refusal too: Ovis does not serve a core it cannot hold alone.
 */
export function takeCoreLock(lock: string, platform: NodeJS.Platform = process.platform): (() => void) | null {
  try {
    if (platform === "win32") mkdirSync(win32.dirname(lock), { recursive: true });
    return holdForLife(lock, "exclusive");
  } catch (error) {
    if (error instanceof OwnerGuardBusy) return null;
    throw new CoreLockRefusal(`the herdr-core lock ${lock} could not be taken (${error instanceof Error ? error.message : String(error)}), and Ovis serves no herdr-core it cannot hold alone`);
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
export function refusalText(holder: CoreServer | null, socket: string, lock: string): string {
  if (holder === null) return `Another Ovis already serves this herdr-core (${socket}; it holds ${lock}): close it to serve the core from this one, or open that one`;
  const who = `${holder.desktop ? "the Ovis app" : "an Ovis server"} (pid ${holder.pid}, state folder ${holder.state})`;
  return `Another Ovis already serves this herdr-core (${socket}): ${who}${holder.url ? `, open at ${holder.url}` : ""}. Close it to serve the core from this one, or open that one`;
}

/** Where a server listening on `hostname` opens in a browser: a wildcard address as loopback, an IPv6 one in brackets. */
export function serverUrl(hostname: string, port: number): string {
  const host = hostname === "0.0.0.0" || hostname === "::" ? "127.0.0.1" : hostname;
  return `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
}

const message = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** The server the core's document names, or null where it names none or cannot be read in time. */
export async function readServer(hc: Pick<HcConnection, "call">): Promise<CoreServer | null> {
  try { return parseServer((await hc.call("doc.get", { name: SERVER_DOC }, DOC_MS)).value); }
  catch { return null; }
}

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

  /** Clears the record this server wrote; one a later server wrote since stays. */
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
