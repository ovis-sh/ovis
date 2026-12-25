import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Tunnel } from "../../../next/server/tunnel.ts";
import { ROOT } from "../platform/entries.ts";
import { installedBinaryVouched } from "../platform/native-binary.ts";
import type { SocketData } from "../core/index.ts";
import { RELAY_ORIGIN } from "../relay/clock.ts";
import { relayHeaders } from "../relay/session-policy.ts";
import type { ServerContext } from "./dispatch.ts";
import type { DeviceStore } from "../services/access/devices.ts";

const PASS = "x-ovis-tunnel", KEY = "x-ovis-tunnel-key";

export interface OpenTunnel {
  /** Where this PC is to be found now. */
  addresses(): string[];
  /** Lets the device `id` in with `key` too. False where it is none, or the key is another one's. */
  bind(key: string, id: string): boolean;
  stop(): Promise<unknown>;
}

/** The program of next/connection: the one named, else this release's own where its record vouches for it. */
function program(env: NodeJS.ProcessEnv): string | null {
  const installed = join(ROOT, "bin", process.platform === "win32" ? "ovis-tunnel.exe" : "ovis-tunnel");
  return env["OVIS_TUNNEL_BIN"] || (existsSync(installed) && installedBinaryVouched(installed) ? installed : null);
}

/**
 * The way to this PC from any network (next/server/tunnel.ts), where OVIS_TUNNEL=1 turns it on. Its program has a
 * listener of its own here, which answers nobody else. Whoever comes there is a paired device or nobody, never this PC:
 * it goes the way of a device that signed in over the relay, so whatever holds for those holds for it.
 */
export function openTunnel(stateDir: string, devices: DeviceStore, context: Omit<ServerContext, "peer" | "requestIP" | "timeout" | "upgrade">, serverId: () => string | undefined,
  handle: (request: Request, context: ServerContext) => Promise<Response | undefined>, socket: { websocket: Bun.WebSocketHandler<SocketData>; maxRequestBodySize: number }, env = process.env): OpenTunnel | null {
  if (env["OVIS_TUNNEL"] !== "1") return null;
  const command = program(env);
  if (command === null) { console.warn("tunnel: OVIS_TUNNEL=1, but this Ovis came without the program ovis-tunnel; OVIS_TUNNEL_BIN names one"); return null; }
  const relays = (env["OVIS_TUNNEL_RELAYS"] ?? "").split(/[\s,]+/).filter(Boolean);
  let tunnel: Tunnel;
  try { tunnel = new Tunnel(join(stateDir, "next-tunnel.json"), [command, "serve"], relays, ({ device }) => devices.has(device)); }
  catch (error) { console.error(`tunnel: it is off, as next-tunnel.json cannot be read: ${error instanceof Error ? error.message : String(error)}`); return null; }
  const pass = Buffer.from(tunnel.pass);
  const listener = Bun.serve<SocketData>({
    hostname: "127.0.0.1", port: 0, ...socket,
    async fetch(request, server) {
      const shown = Buffer.from(request.headers.get(PASS) ?? ""), nobody = (): Response => new Response(null, { status: 403 });
      if (shown.length !== pass.length || !timingSafeEqual(shown, pass)) return nobody();
      const bound = tunnel.whose(request.headers.get(KEY) ?? ""), row = bound && devices.sessionRow(bound.device);
      // a row that took another key since is not the one that brought this one
      if (!bound || !row || row.provisional || (row.key ?? "") !== bound.proof) return nobody();
      const headers = relayHeaders([...request.headers]);
      headers.set("accept-encoding", request.headers.get("accept-encoding") ?? "identity");
      const { pathname, search } = new URL(request.url);
      const answer = await handle(new Request(RELAY_ORIGIN + pathname + search, { method: request.method, headers, body: request.body, signal: request.signal }), {
        ...context, requestIP: () => null,
        timeout: (_, seconds) => { server.timeout(request, seconds); },
        upgrade: (_, options) => server.upgrade(request, options),
        peer: { kind: "relay", device: { id: bound.device, label: devices.labelOf(bound.device) ?? "", role: row.role }, sessionId: "tunnel", serverId: serverId() ?? "", key: bound.proof },
      });
      answer?.headers.delete("set-cookie");
      return answer;
    },
  });
  tunnel.start(`127.0.0.1:${listener.port}`);
  const watched = new Map<string, () => void>();
  /** Hears when a device is removed, or may do other things than before: then it is asked anew who stands, once that is written. */
  const watch = (id: string): void => {
    if (watched.has(id) || !devices.has(id)) return;
    watched.set(id, devices.onRevoke(id, () => { watched.delete(id); queueMicrotask(() => { watch(id); tunnel.recheck(); }); }));
  };
  for (const id of tunnel.devices) watch(id);
  return {
    addresses: () => tunnel.addresses,
    bind(key, id) {
      const row = devices.sessionRow(id);
      if (!row || row.provisional || !tunnel.bind(key, { device: id, proof: row.key ?? "" })) return false;
      watch(id);
      return true;
    },
    stop() { for (const end of watched.values()) end(); void listener.stop(true); return tunnel.stop(); },
  };
}
