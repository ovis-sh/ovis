import { spyOn } from "bun:test";
import { newBridgeKey, serveBridgeChannel } from "./bridge-channel.ts";
import * as portForward from "./port-forward.ts";
import { SshConnection } from "./ssh.ts";

type Relay = ReturnType<typeof Bun.serve>;

/** The key every stand-in bridge's protected channel answers with (bridge-channel.ts), and what a registration names of it. */
export const FIXTURE_BRIDGE = newBridgeKey();
export const fixtureChannel = (port: number): { bridge_key: string; channel_port: number } => ({ bridge_key: FIXTURE_BRIDGE.publicKey, channel_port: port });

/** A stand-in bridge's protected channel, carrying each connection to its HTTP stand-in at `target`. */
export function channelInFront(target: number, port?: number): { port: number; stop(): void } {
  return serveBridgeChannel(FIXTURE_BRIDGE.keyPair, target, port === undefined ? {} : { port });
}

type Writable = { write(bytes: Uint8Array): number; end(): void };

/** Writes in order to a socket, keeping what it could not take until its `drain` (a full send buffer takes part of a write). */
export class Queue {
  private held: Uint8Array[] = [];
  private ending = false;
  constructor(private readonly socket: Writable) {}
  write(bytes: Uint8Array): void {
    if (this.held.length === 0) {
      const written = Math.max(this.socket.write(bytes), 0);
      if (written === bytes.byteLength) return;
      bytes = bytes.subarray(written);
    }
    this.held.push(new Uint8Array(bytes));
  }
  drain(): void {
    while (this.held.length) {
      const head = this.held[0]!;
      const written = Math.max(this.socket.write(head), 0);
      if (written < head.byteLength) { this.held[0] = head.subarray(written); return; }
      this.held.shift();
    }
    if (this.ending) this.socket.end();
  }
  end(): void {
    this.ending = true;
    if (this.held.length === 0) this.socket.end();
  }
}

/**
 * ssh's local forward as bytes: each connection to `port` carried, as it is, to `127.0.0.1:target`. `seen` takes each
 * chunk on its way, up (to the target) and down.
 */
export function tcpForward(port: number, target: number, seen?: (direction: "up" | "down", chunk: Uint8Array) => void): { port: number; stop(): void } {
  type Side = { toRemote?: Queue; toLocal?: Queue; held: Uint8Array[]; ended: boolean };
  const listener = Bun.listen<Side>({ hostname: "127.0.0.1", port, socket: {
    open(local) {
      local.data = { held: [], ended: false, toLocal: new Queue(local) };
      void Bun.connect<{ local: typeof local }>({ hostname: "127.0.0.1", port: target, data: { local }, socket: {
        open(remote) {
          const toRemote = new Queue(remote);
          local.data.toRemote = toRemote;
          for (const chunk of local.data.held) toRemote.write(chunk);
          local.data.held = [];
          if (local.data.ended) toRemote.end();
        },
        data(remote, chunk) { seen?.("down", new Uint8Array(chunk)); remote.data.local.data.toLocal!.write(chunk); },
        drain(remote) { remote.data.local.data.toRemote?.drain(); },
        close(remote) { remote.data.local.data.toLocal!.end(); },
        error(remote) { remote.data.local.data.toLocal!.end(); },
      } }).catch(() => local.end());
    },
    data(local, chunk) {
      seen?.("up", new Uint8Array(chunk));
      if (local.data.toRemote) local.data.toRemote.write(chunk);
      else local.data.held.push(new Uint8Array(chunk));
    },
    drain(local) { local.data.toLocal?.drain(); },
    close(local) { local.data.ended = true; local.data.toRemote?.end(); },
    error(local) { local.data.ended = true; local.data.toRemote?.end(); },
  } });
  return { port: listener.port, stop: () => listener.stop(true) };
}

/**
 * Its stand-in serves the bridge's relay (`serve`, given
 * the bridge's port, kept in `relays`) on a port of its own (port 0), never on the number freed for it, which another
 * process on a busy host may take first (port-forward.ts freePort). The port the tunnel is given is the stand-in's protected
 * channel, on port 0 too, which carries each connection to the relay the forward named.
 */
export function tunnelRelays(relays: Relay[], serve: (remotePort: number) => Relay): { mockRestore(): void }[] {
  const behind = new Map<number, number>();
  return [
    spyOn(portForward, "freePort").mockImplementation(async () => {
      let port = 0;
      const front = serveBridgeChannel(FIXTURE_BRIDGE.keyPair, () => behind.get(port) ?? 0);
      port = front.port;
      relays.push({ stop: async () => front.stop(), port } as unknown as Relay);
      return port;
    }),
    spyOn(SshConnection.prototype, "forward").mockImplementation(async (port, remotePort) => {
      const relay = serve(remotePort);
      relays.push(relay);
      behind.set(port, relay.port!);
      return { listening: () => relay.port !== undefined, close: async () => { await relay.stop(true); } };
    }),
  ];
}

/** a registration as the PC's registry read sends it (remote-host.ts parseDescriptors): BODY and its JSON in base64 */
export const registryLine = (descriptor: object, path = "/home/fixture/.ovis/bridges/a1.json"): string => `BODY ${path} ${Buffer.from(JSON.stringify(descriptor)).toString("base64")}`;
