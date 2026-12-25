import { createHash, timingSafeEqual } from "node:crypto";
import { accessSync, chmodSync, constants, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Brought, Tunnel } from "../../../next/server/tunnel.ts";
import type { SocketData } from "../core/index.ts";
import { privateStateRefusal } from "../platform/private-state.ts";
import { RELAY_ORIGIN } from "../relay/clock.ts";
import { LISTING_WAIT_MS, relayHeaders } from "../relay/session-policy.ts";
import type { DeviceStore } from "../services/access/devices.ts";
import type { ServerContext } from "./dispatch.ts";

const PASS = "x-ovis-tunnel", KEY = "x-ovis-tunnel-key";
/** The session of every request that comes this way. */
export const TUNNEL = "tunnel";
/** A phone that is there greets every 10 s (next/connection/phone). After so long without a word it comes in anew. */
const LEFT_MS = 60_000;

export interface OpenTunnel {
  /** Where this PC is to be found now. */
  addresses(): string[];
  /** Lets the device `id` in with `key` too. Null where it is none. */
  bind(key: string, id: string): Brought | null;
  /** Whether the device `id` has a key that opens this PC now. */
  knows(id: string): boolean;
  stop(): Promise<unknown>;
}

/**
 * The program of next/connection that a release carries in itself (scripts/server-artifact.ts), unpacked into the folder
 * of its state, by its content: another Ovis on that folder may be of another release, and starts its own again whenever
 * that ends. So nothing here clears an old one away; there is another one only where a release changed the program.
 */
function carried(stateDir: string): string | null {
  const packed = (Bun.embeddedFiles as readonly (Blob & { name: string })[]).find(({ name }) => name.startsWith("ovis-tunnel-"));
  if (!packed) return null;
  const program = Bun.gunzipSync(readFileSync(new URL(packed.name, import.meta.url))), file = join(stateDir, `ovis-tunnel-${createHash("sha256").update(program).digest("hex").slice(0, 16)}`), beside = `${file}.${process.pid}.tmp`;
  // only a file of its own, as it was put there: not a link to one that may be another tomorrow, nor one that others may write to
  const there = lstatSync(file, { throwIfNoEntry: false });
  if (!there?.isFile() || there.uid !== process.geteuid?.() || (there.mode & 0o777) !== 0o700 || !readFileSync(file).equals(program)) {
    // what an Ovis with this number left when it was killed. A new file then, never what a link points to
    rmSync(beside, { force: true });
    try { writeFileSync(beside, program, { flag: "wx", mode: 0o700 }); chmodSync(beside, 0o700); renameSync(beside, file); }
    catch (error) { rmSync(beside, { force: true }); throw error; }
  }
  // fails too where nothing may run from there
  accessSync(file, constants.X_OK);
  return file;
}

/**
 * The way to this PC from any network (next/server/tunnel.ts), where OVIS_TUNNEL=1 turns it on. Its program has a
 * listener of its own here, which answers nobody else. Whoever comes there is a paired device or nobody, never this PC:
 * it goes the way of a device that signed in over the relay, with the same rights. What the tunnel has proved is the key
 * of the tunnel, not the one its device signs in with: nothing of the account rests on that (`peer.key`).
 */
export function openTunnel(stateDir: string, devices: DeviceStore, context: Omit<ServerContext, "peer" | "requestIP" | "timeout" | "upgrade">, serverId: () => string | undefined,
  handle: (request: Request, context: ServerContext) => Promise<Response | undefined>, socket: { websocket: Bun.WebSocketHandler<SocketData>; maxRequestBodySize: number }, env = process.env): OpenTunnel | null {
  if (env["OVIS_TUNNEL"] !== "1") return null;
  const { serveOnly, accountMailbox } = context.services, off = (why: string): null => { console.warn(`tunnel: it is off, as ${why}`); return null; };
  if (serveOnly) return off("OVIS_TAILSCALE_SERVE_ONLY=1 leaves no other way in");
  // whoever reads next-tunnel.json there can stand in for this PC, and Windows does not go by the mode of a file
  if (process.platform === "win32") return off("on Windows other people of this PC could read its secrets");
  // nor may others write to the folder: they could put keys, or a program, of their own in place of these at any time
  const unsafe = privateStateRefusal(join(stateDir, "next-tunnel.json"));
  if (unsafe !== null) return off(unsafe);
  let command: string | null;
  try { command = env["OVIS_TUNNEL_BIN"] || carried(stateDir); }
  catch (error) { return off(`its program cannot be put into ${stateDir} and run there (${error instanceof Error ? error.message : String(error)}); OVIS_TUNNEL_BIN names one elsewhere`); }
  if (command === null) return off("this Ovis came without the program ovis-tunnel; OVIS_TUNNEL_BIN names one");
  const relays = (env["OVIS_TUNNEL_RELAYS"] ?? "").split(/[\s,]+/).filter(Boolean), proofOf = (id: string): string => devices.keyOf(id) ?? "";
  let tunnel: Tunnel;
  try { tunnel = new Tunnel(join(stateDir, "next-tunnel.json"), [command, "serve"], relays, ({ device, proof }) => devices.has(device) && proofOf(device) === proof); }
  catch (error) { return off(`next-tunnel.json cannot be read, and with another one every phone would have to come by its old way first: ${error instanceof Error ? error.message : String(error)}`); }

  const listed = new Map<string, { binding: string; at: number }>();
  /** Whether a device that this PC knows from the account alone still stands there: asked when it comes, as of one that signs in over the relay, and not again while it stays. */
  const isListed = async (id: string): Promise<boolean> => {
    const account = (): string | null => devices.serviceBinding() ?? devices.linkBinding(), binding = account();
    if (binding === null || !devices.accountOnly(id)) return true;
    const last = listed.get(id);
    if ((last?.binding !== binding || Date.now() - last.at > LEFT_MS)
      && (await Promise.race([accountMailbox.confirmsListing(binding), Bun.sleep(LISTING_WAIT_MS)]) !== "confirmed" || account() !== binding)) return false;
    listed.set(id, { binding, at: Date.now() });
    return true;
  };

  const pass = Buffer.from(tunnel.pass);
  const listener = Bun.serve<SocketData>({
    hostname: "127.0.0.1", port: 0, ...socket,
    async fetch(request, server) {
      const shown = Buffer.from(request.headers.get(PASS) ?? ""), key = request.headers.get(KEY) ?? "";
      // 503: it may be let in later, and is not to take this for the end
      const nobody = (): Response => new Response(null, { status: devices.failsClosed ? 503 : 403 });
      if (shown.length !== pass.length || !timingSafeEqual(shown, pass)) return nobody();
      const id = tunnel.whose(key)?.device;
      if (id === undefined) return nobody();
      if (!await isListed(id)) return new Response(null, { status: 503 });
      // that took a while
      const row = tunnel.whose(key)?.device === id && devices.sessionRow(id);
      if (!row || row.provisional) return nobody();
      devices.seen(id);
      const headers = relayHeaders([...request.headers]);
      headers.set("accept-encoding", request.headers.get("accept-encoding") ?? "identity");
      const { pathname, search } = new URL(request.url);
      const answer = await handle(new Request(RELAY_ORIGIN + pathname + search, { method: request.method, headers, body: request.body, signal: request.signal }), {
        ...context, requestIP: () => null,
        timeout: (_, seconds) => { server.timeout(request, seconds); },
        upgrade: (_, options) => server.upgrade(request, options),
        peer: { kind: "relay", device: { id, label: devices.labelOf(id) ?? "", role: row.role }, sessionId: TUNNEL, serverId: serverId() ?? "", key: devices.isAccountRow(id) ? row.key ?? "" : "" },
      });
      answer?.headers.delete("set-cookie");
      return answer;
    },
  });

  const watched = new Map<string, () => void>();
  /** Asks anew who stands, once what has changed is written: a device was removed, may do other things, is known by another key, or is back. */
  const look = (): void => {
    for (const id of tunnel.devices) if (!watched.has(id) && devices.has(id)) {
      const changed = (): void => { watched.get(id)?.(); queueMicrotask(look); }, ends = [devices.onRevoke(id, changed), devices.onLinked(id, changed)];
      watched.set(id, () => { watched.delete(id); for (const end of ends) end(); });
    }
    tunnel.recheck();
  };
  const unheard = devices.onListedChange(() => { queueMicrotask(look); });
  tunnel.start(`127.0.0.1:${listener.port}`);
  look();
  return {
    addresses: () => tunnel.addresses,
    bind(key, id) {
      const row = devices.sessionRow(id);
      if (!row || row.provisional) return null;
      const became = tunnel.bind(key, { device: id, proof: proofOf(id) });
      if (became === "bound") look();
      return became;
    },
    knows: (id) => tunnel.knows(id),
    stop() {
      unheard();
      for (const end of [...watched.values()]) end();
      void listener.stop(true);
      return tunnel.stop();
    },
  };
}
