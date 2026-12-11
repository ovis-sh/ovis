import { spyOn } from "bun:test";
import { jsonResponse } from "../../platform/http.ts";
import { BRIDGE_PROOF_PATH, bridgeProof } from "./bridge.ts";
import { MachineManager } from "./machines.ts";
import * as portForward from "./port-forward.ts";
import { SshConnection } from "./ssh.ts";

type Tunnel = { tunnel(ssh: SshConnection, descriptor: { port: number; token: string }): Promise<{ url: string; token: string }> };
type Relay = ReturnType<typeof Bun.serve>;

/**
 * A stand-in bridge's answer to the proof the app asks before it sends the token (bridge.ts bridgeProof), as a bridge
 * holding `token` answers it; null for any other request.
 */
export function proofAnswer(request: Request, token: string): Response | null {
  const url = new URL(request.url);
  return url.pathname === BRIDGE_PROOF_PATH ? jsonResponse({ proof: bridgeProof(token, url.searchParams.get("nonce") ?? "") }) : null;
}

/**
 * Its stand-in serves the bridge's relay (`serve`, given
 * the bridge's port, kept in `relays`) on a port of its own (port 0), never on the number freed for it, which another
 * process on a busy host may take first (port-forward.ts freePort). The port the tunnel is given is a stand-in of port 0
 * too, which answers the proof the tunnel asks first as that bridge would.
 */
export function tunnelRelays(relays: Relay[], serve: (remotePort: number) => Relay): { mockRestore(): void }[] {
  const forwarded = new Map<string, Relay[]>();
  const remoteOf = new Map<number, number>();
  const tokenAt = new Map<number, string>();
  const prototype = MachineManager.prototype as unknown as Tunnel;
  const tunnel = prototype.tunnel;
  return [
    spyOn(portForward, "freePort").mockImplementation(async () => {
      const proving: Relay = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) =>
        proofAnswer(request, tokenAt.get(remoteOf.get(proving.port!) ?? -1) ?? "") ?? new Response(null, { status: 404 }) });
      relays.push(proving);
      return proving.port!;
    }),
    spyOn(SshConnection.prototype, "forward").mockImplementation(async (port, remotePort) => {
      remoteOf.set(port, remotePort);
      const relay = serve(remotePort);
      relays.push(relay);
      const key = `${port}:${remotePort}`;
      forwarded.set(key, [...forwarded.get(key) ?? [], relay]);
      return { listening: () => relay.port !== undefined, close: async () => { await relay.stop(true); } };
    }),
    spyOn(prototype, "tunnel").mockImplementation(async function (this: Tunnel, ssh, descriptor) {
      tokenAt.set(descriptor.port, descriptor.token);
      const opened = await tunnel.call(this, ssh, descriptor);
      const url = new URL(opened.url);
      const relay = url.hostname === "127.0.0.1" ? forwarded.get(`${url.port}:${descriptor.port}`)?.shift() : undefined;
      if (!relay) throw new Error(`The tunnel's address ${opened.url} is no port it forwarded`);
      return { url: `http://127.0.0.1:${relay.port}`, token: opened.token };
    }),
  ];
}
