import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, realpathSync, statSync, unlinkSync } from "node:fs";
import { isIP } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { BRIDGE_PROTOCOL, REMOTE_BUNDLE_VERSION, type BridgeIdentity } from "../../../../packages/protocol/machines.ts";
import { HerdrError, herdrSocketPath, ping } from "../../herdr/client.ts";
import { OwnerGuardUnavailable, withOwnerGuard } from "../../platform/owner-guard.ts";
import { writePrivateBytes } from "../../platform/private-state.ts";
import { newOwnerRecord, ownerGone, probeProcess, type ProcessBirth } from "../../platform/process-owner.ts";
import type { Socket } from "bun";
import { MAX_IMAGE_BODY_BYTES } from "../files/paste.ts";
import { attachableIdentity, sidecarAvailable } from "../../herdr/terminal-select.ts";

/**
 * `generation` and `birth` identify the registering process beyond its PID; older bridges wrote neither.
 * `port` is on 127.0.0.1, the only address the app's SSH tunnel goes to (`loopbackRelay`).
 */
/**
 * `recover_socket`: the owner-only recovery socket of a PC's own Ovis (apps/host/account/recovery.ts), named only by an
 * independent server: another PC of its user reaches it over SSH to add it to an account (docs/account.md, "Adding a PC
 * over SSH"). Older servers and bridges this app started name none.
 */
/**
 * `bridge_key` and `channel_port`: the protected channel (bridge-channel.ts) this bridge answers on the PC's 127.0.0.1, and
 * the public half of its key, base64. A bridge registered before it names neither and is never sent its token
 * (MachineManager.tunnel).
 */
export interface BridgeDescriptor { managed_remote?: boolean; port: number; token: string; pid: number; generation?: string; birth?: ProcessBirth; socket_path: string; bridge_protocol: number; bundle_version: string; recover_socket?: string; bridge_key?: string; channel_port?: number;
  /** set by the app, never by a bridge: read from the folder older releases used (remote-host.ts legacyDescriptors) */
  legacy?: true }
/**
 * The bridges' folder, ~/.ovis/bridges: this app's own, which the bridge creates for its account alone
 * (ensureBridgeRegistry), so the app holds it and every folder above it up to the home folder to one strict rule
 * (remote-host.ts). The folder older releases used is legacyRegistry().
 */
export function bridgeRegistry(): string { return join(homedir(), ".ovis", "bridges"); }
/**
 * The folder older releases register bridges in, still written in full (writeLegacyRegistration) and read by this app
 * only as its fallback. On Windows, Ovis's state migration leaves a junction at it (to `.config\\ovis`), and a process
 * an SSH session started may not traverse it ("untrusted mount point"): the junction's target is used, read without
 * going through it (#3633).
 */
export function legacyRegistry(): string {
  const legacy = join(homedir(), ".config", "herdr-web-ui");
  if (process.platform !== "win32") return join(legacy, "bridges");
  let junction = false;
  try { junction = lstatSync(legacy).isSymbolicLink(); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  return join(junction ? resolve(dirname(legacy), readlinkSync(legacy)) : legacy, "bridges");
}
export function socketPath(): string {
  const path = resolve(herdrSocketPath());
  try { return realpathSync(path); } catch { return path; }
}
export function descriptorPath(socket = socketPath()): string { return join(bridgeRegistry(), createHash("sha256").update(socket).digest("hex") + ".json"); }
export function legacyDescriptorPath(socket = socketPath()): string { return join(legacyRegistry(), createHash("sha256").update(socket).digest("hex") + ".json"); }

/**
 * Creates the bridges' folder for this account alone, and makes it so if it was there before: ~/.ovis and the folder
 * each made one level at a time and checked to be real folders of this account's own (never a link: on POSIX opened with
 * O_NOFOLLOW, then 0700 set and read back through that descriptor); on Windows, neither may be a link, and the folder
 * gets a DACL of this account, SYSTEM and Administrators alone, inheritance removed, which what is put in it inherits.
 * Throws otherwise, before anything is written there. The app refuses the folder unless it holds that (remote-host.ts).
 */
export function ensureBridgeRegistry(dir = bridgeRegistry()): void {
  for (const folder of [dirname(dir), dir]) ownFolder(folder, true);
  if (process.platform !== "win32") return;
  // The whole DACL is replaced, not edited (removing inheritance and replacing grants with icacls keeps other SIDs' explicit entries), and
  // read back: exactly the three, protected. Windows PowerShell's .NET only, no module, so nothing of the caller's
  // PSModulePath can stand in the way; the path goes in the environment, never in the script.
  const answer = execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_OWNER_ONLY], { encoding: "utf8", windowsHide: true, env: { ...process.env, OVIS_BRIDGES: dir } }).trim();
  if (answer !== "owner-only") throw new Error(`${dir} could not be made this account's alone (${answer.slice(0, 200)})`);
}

/**
 * Sets the protected DACL of this account, SYSTEM and Administrators (full control, inherited by what is put in the folder)
 * on $env:OVIS_BRIDGES, replacing every entry it had and the inheritance from above, then prints owner-only only when it
 * reads back exactly that.
 */
const WINDOWS_OWNER_ONLY = [
  "$ErrorActionPreference = 'Stop'",
  "$p = $env:OVIS_BRIDGES; $t = [Security.Principal.SecurityIdentifier]",
  "$sids = @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 'S-1-5-18', 'S-1-5-32-544')",
  "$acl = New-Object Security.AccessControl.DirectorySecurity; $acl.SetAccessRuleProtection($true, $false)",
  "foreach ($s in $sids) { $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier $s), 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))) }",
  "[IO.Directory]::SetAccessControl($p, $acl)",
  "$now = [IO.Directory]::GetAccessControl($p); $rules = @($now.GetAccessRules($true, $true, $t))",
  "$extra = @($rules | Where-Object { $_.AccessControlType -ne 'Allow' -or $sids -notcontains $_.IdentityReference.Value -or $_.IsInherited })",
  "if ($now.AreAccessRulesProtected -and $rules.Count -eq 3 -and $extra.Count -eq 0) { 'owner-only' } else { 'other entries: ' + (($rules | ForEach-Object { $_.IdentityReference.Value }) -join ',') }",
].join("\n");

/**
 * Makes `folder` (one level, when `create`) and checks it is a real folder of this account's own, never a link. On
 * POSIX it is opened with O_NOFOLLOW and O_DIRECTORY, its owner read and 0700 set and read back through that descriptor,
 * so nothing is changed through a path another account could swap; on Windows a link (a junction too) is refused.
 */
function ownFolder(folder: string, create: boolean): void {
  if (create) {
    try { mkdirSync(folder, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  }
  if (process.platform === "win32") {
    const stats = lstatSync(folder);
    if (stats.isSymbolicLink() || !stats.isDirectory()) throw new Error(`${folder} is a link or not a folder, so no bridge registers there`);
    return;
  }
  let fd: number;
  try { fd = openSync(folder, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ELOOP" || code === "ENOTDIR") throw new Error(`${folder} is a link or not a folder, so no bridge registers there`, { cause: error });
    throw error;
  }
  try {
    if (fstatSync(fd).uid !== process.getuid?.()) throw new Error(`${folder} is not this account's own, so no bridge registers there`);
    fchmodSync(fd, 0o700);
    if ((fstatSync(fd).mode & 0o777) !== 0o700) throw new Error(`${folder} could not be made this account's alone`);
  } finally { closeSync(fd); }
}

/**
 * This socket's entry in the folder older releases used, as this bridge registers: a live one is an older bridge still
 * serving this socket, which this bridge runs beside (it registers in its own folder, on a port of its own) and leaves
 * alone, entry and process: the app never stops a process it knows only from that folder, which anyone the account trusts
 * less than itself could have planted. A stale one is replaced by this bridge's own (writeLegacyRegistration). Other
 * sockets' entries there belong to other bridges and stay where they are: one moved into the strict folder would pass
 * checks it was never written under.
 */
function migrateLegacyRegistrations(legacyPath: string): "live" | "replaceable" {
  return liveIn(readDescriptor(legacyPath)) ? "live" : "replaceable";
}

/**
 * The same registration in the folder older releases read, in full and as they wrote it (0600), so an older app keeps
 * reaching this bridge; this app reads it only as its fallback (remote-host.ts). Its removal is #6362. A live bridge's
 * entry there is never overwritten; a failure is logged and leaves the bridge registered where this app reads it.
 */
function writeLegacyRegistration(legacyPath: string, body: string): void {
  try {
    // the folders above it are as older releases left them (a dotfiles link among them); the bridges folder itself must
    // be a real one of this account's own
    mkdirSync(dirname(dirname(legacyPath)), { recursive: true, mode: 0o700 });
    ownFolder(dirname(legacyPath), true);
    withOwnerGuard(legacyPath, () => {
      if (liveIn(readDescriptor(legacyPath))) return;
      writeRegistration(legacyPath, body);
    });
  } catch (error) {
    console.error(`This bridge's entry for older apps was not written (${legacyPath}): ${error instanceof Error ? error.message : String(error)}`);
  }
}
export async function bridgeIdentity(sidecar = sidecarAvailable()): Promise<BridgeIdentity> {
  const socket = socketPath();
  let stat;
  try { stat = statSync(socket); } catch (error) {
    // A herdr that is not running leaves no socket (on Windows, no marker). Said by code and
    // without the path: the server that asked shows this to whoever is adding the PC.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new HerdrError("socket_missing", "herdr's socket is missing; herdr is not running for this session");
    throw error;
  }
  const info = attachableIdentity(await ping(), sidecar);
  return { pid: process.pid, managed_remote: process.env["OVIS_REMOTE"] === "1", bridge_protocol: BRIDGE_PROTOCOL, bundle_version: REMOTE_BUNDLE_VERSION, socket_path: socket, socket_id: `${stat.dev}:${stat.ino}`, herdr: info };
}
/**
 * Whether the bridge a descriptor names still runs: a PID now held by a process of another birth
 * does not count. Outside Windows neither does a PID this user may not signal (EPERM), whatever
 * birth was recorded: every bridge in this user's registry runs as this user, so that is someone
 * else's process. The app's own check (`kill -0`, remote-host.ts) takes it for gone too and starts
 * a bridge, which must not then find the old one live. On Windows a logon session of this same user
 * may refuse the probe, so there only the birth decides.
 */
export function descriptorLive(descriptor: Pick<BridgeDescriptor, "pid" | "birth">): boolean {
  if (!Number.isSafeInteger(descriptor.pid) || descriptor.pid <= 0) return false;
  if (process.platform !== "win32" && probeProcess(descriptor.pid) === "denied") return false;
  return !ownerGone(descriptor);
}

function readDescriptor(path: string): { id: string; text: string } | null {
  try {
    const stat = statSync(path);
    return { id: `${stat.dev}:${stat.ino}:${stat.mtimeMs}`, text: readFileSync(path, "utf8") };
  } catch { return null; }
}
function liveIn(reading: { text: string } | null): boolean {
  if (!reading) return false;
  try { return descriptorLive(JSON.parse(reading.text) as BridgeDescriptor); } catch { return false; }
}

/**
 * `registered` says whether this server's descriptor was written: it is not while another live
 * bridge holds the descriptor, when the descriptor changed while this one started, or when its
 * guard cannot be taken.
 */
/**
 * Writes a registration as this app's private records are written (private-state.ts): a temporary file of a random name
 * created exclusively beside it (O_EXCL, so neither a file nor a link planted there is written through), 0600, every byte
 * written and flushed through that one descriptor, then renamed over it. Compact JSON, as older apps and the phones read it.
 */
function writeRegistration(path: string, body: string): void {
  writePrivateBytes(path, Buffer.from(body, "utf8"));
}

export function registerBridge(port: number, token = randomBytes(32).toString("hex"), options: { path?: string; legacyPath?: string; sampled?(): void; recoverSocket?: string; channel?: { port: number; key: string } } = {}): { token: string; registered: boolean; close(): void } {
  const path = options.path ?? descriptorPath();
  if (options.path) mkdirSync(dirname(path), { recursive: true, mode: 0o700 }); else ensureBridgeRegistry();
  // the entry older apps read, beside this app's: by default where this app registers, never for a path a caller chose alone
  const legacyPath = options.legacyPath ?? (options.path ? undefined : legacyDescriptorPath());
  const unregistered = { token, registered: false, close() {} };
  // Registration never overwrites a live bridge. Its credential remains reusable.
  const seen = readDescriptor(path);
  if (liveIn(seen)) return unregistered;
  const besideOlder = legacyPath !== undefined && migrateLegacyRegistrations(legacyPath) === "live";
  options.sampled?.();
  const record = newOwnerRecord();
  let body = "";
  try {
    const registered = withOwnerGuard(path, () => {
      const now = readDescriptor(path);
      if (now?.id !== seen?.id || now?.text !== seen?.text || liveIn(now)) return false;
      const managed = process.env["OVIS_REMOTE"] === "1";
      body = JSON.stringify({ managed_remote: managed, port, token, pid: process.pid, generation: record.generation, ...(record.birth ? { birth: record.birth } : {}), socket_path: socketPath(), bridge_protocol: BRIDGE_PROTOCOL, bundle_version: REMOTE_BUNDLE_VERSION, ...(!managed && options.recoverSocket ? { recover_socket: options.recoverSocket } : {}), ...(options.channel ? { bridge_key: options.channel.key, channel_port: options.channel.port } : {}) } satisfies BridgeDescriptor);
      writeRegistration(path, body);
      return true;
    });
    if (!registered) return unregistered;
    if (legacyPath && !besideOlder) writeLegacyRegistration(legacyPath, body);
  } catch (error) {
    // a guard that could not be released (OwnerGuardReleaseFailed) fails the start: this process
    // must not keep serving on a guard it may still hold
    if (!(error instanceof OwnerGuardUnavailable)) throw error;
    // fails closed: this server runs unregistered and the descriptor is left as it was
    console.error(`This bridge was not registered (descriptor ${path}): ${error.message}`);
    return unregistered;
  }
  return {
    token,
    registered: true,
    close() {
      for (const own of legacyPath ? [path, legacyPath] : [path]) {
        try {
          withOwnerGuard(own, () => {
            let current: Partial<BridgeDescriptor> | null;
            try { current = JSON.parse(readFileSync(own, "utf8")) as Partial<BridgeDescriptor> | null; }
            catch { return; }
            if (current?.pid === process.pid && current.generation === record.generation) unlinkSync(own);
          });
        } catch (error) {
          console.error(`The bridge descriptor ${own} may have been left in place: ${error instanceof Error ? error.message : error}`);
        }
      }
    },
  };
}

/**
 * The address a loopback relay passes connections to for a server bound to `hostname`, or null when
 * it needs none (127.0.0.1 or a wildcard already answers on 127.0.0.1; 127.0.0.2 does not) or gets
 * none: a host name is not relayed, since by the next connection it may resolve to another machine
 * and take the bridge token there. Such a server gets the app's message to set HOST=127.0.0.1.
 */
export function relayTarget(hostname: string): string | null {
  const name = hostname.trim().toLowerCase().replace(/^\[(.*)\]$/, "$1");
  if (name === "127.0.0.1" || name === "0.0.0.0" || name === "::" || isIP(name) === 0) return null;
  return name;
}

/**
 * How far a client may get ahead of a server that is not reading before the relay cuts both off: the
 * largest request body the server reads (a picture at the attachment limit), twice over.
 */
export const RELAY_CLIENT_AHEAD_BYTES = 2 * MAX_IMAGE_BODY_BYTES;
interface Relayed { peer?: Socket<Relayed>; queue: Uint8Array[]; queued: number; closed?: boolean; ending?: boolean }
function send(socket: Socket<Relayed>, chunk: Uint8Array): number {
  if (!socket.data.queue.length) {
    const written = Math.max(socket.write(chunk), 0);
    if (written === chunk.byteLength) return 0;
    chunk = chunk.subarray(written);
  }
  socket.data.queue.push(chunk);
  socket.data.queued += chunk.byteLength;
  return socket.data.queued;
}
function drain(socket: Socket<Relayed>): void {
  while (socket.data.queue.length) {
    const chunk = socket.data.queue[0]!;
    const written = Math.max(socket.write(chunk), 0);
    socket.data.queued -= written;
    if (written < chunk.byteLength) { socket.data.queue[0] = chunk.subarray(written); return; }
    socket.data.queue.shift();
  }
  if (socket.data.ending) socket.end();
  else socket.data.peer?.resume();
}
function endAfterQueue(socket: Socket<Relayed> | undefined): void {
  if (!socket) return;
  socket.data.ending = true;
  if (!socket.data.queue.length) socket.end();
}

/**
 * A port on 127.0.0.1 that passes each connection on to `target:port` (#1960), `target` an IP address (`relayTarget`). An Ovis whose HOST
 * is another address does not answer on the PC's loopback, where the app's SSH tunnel always goes:
 * it registers this port as its bridge instead. The tunnel then never reaches past the PC's loopback,
 * whatever a descriptor says, and a request through it still arrives from that address, not loopback.
 *
 * A client slow to read pauses the server's side, so the server feels it as its own backpressure (its
 * output-stall checks read it) instead of the relay holding it all. The client's side is never paused:
 * a paused socket would not see its client leave. A client more than RELAY_CLIENT_AHEAD_BYTES ahead of
 * a server that is not reading is cut off instead.
 */
export function loopbackRelay(target: string, port: number): { port: number; stop(): void } {
  const listener = Bun.listen<Relayed>({ hostname: "127.0.0.1", port: 0, socket: {
    open(client) {
      client.data = { queue: [], queued: 0 };
      client.pause();
      void Bun.connect<Relayed>({ hostname: target, port, data: { queue: [], queued: 0 }, socket: {
        open(peer) {
          if (client.data.closed) { peer.end(); return; }
          peer.data.peer = client;
          client.data.peer = peer;
          client.resume();
        },
        data(peer, chunk) { if (send(client, chunk)) peer.pause(); },
        drain,
        close() { endAfterQueue(client); },
        error() { endAfterQueue(client); },
      } }).catch(() => client.end());
    },
    data(client, chunk) {
      const peer = client.data.peer;
      if (peer && send(peer, chunk) > RELAY_CLIENT_AHEAD_BYTES) { client.terminate(); peer.terminate(); }
    },
    drain,
    // nothing a departed client sent still matters, and a server that reads nothing would hold the
    // queue forever: its side goes at once (a server's own close still lets the client read the rest)
    close(client) { client.data.closed = true; client.data.peer?.terminate(); },
    error(client) { client.data.closed = true; client.data.peer?.terminate(); },
  } });
  return { port: listener.port, stop: () => listener.stop(true) };
}
