/**
 * The protected channel to a PC's bridge over SSH (MachineManager.tunnel). Every connection the app makes to the bridge is
 * a Noise NK handshake with the bridge's static key, which the app reads from the bridge's registration over the SSH
 * session it already authenticated (bridge.ts BridgeDescriptor `bridge_key`), then the connection's bytes, the bridge
 * token's request included, as protected records. Whatever answers the app's end of the SSH forward without that key, a
 * program that took the port first among them, can at most carry records it cannot read; one that answers itself fails
 * the handshake. The records run over plain TCP, so Windows' own OpenSSH, which says nothing of its forwards, is enough.
 *
 * The bridge carries each connection to a listener its server binds for the channel alone (index.ts), whose requests
 * only a bearer token admits. The app reaches the channel through a listener of its own on 127.0.0.1 (bridgeAdapter),
 * bound before anyone is told of it; a caller gets in there only with that adapter's own secret, which the adapter
 * replaces with the bridge's token inside the channel. HTTP and WebSocket run through both ends otherwise unchanged.
 */
import type { Socket } from "bun";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { openClientSecureChannel, openDaemonSecureChannel } from "../../../../packages/mux/relay-e2ee.ts";
import { exportPublicKey, generateKeyPair, type KeyPair, type SecureChannel, type Transport } from "../../../../packages/crypto/vendor/paseo-e2ee/e2ee.ts";

/** the plaintext one record carries: under the relay carrier's record cap (packages/mux/relay-e2ee.ts MAX_CARRIER_BINARY_BYTES) */
const RECORD_BYTES = 16_000;
/** the largest frame the transport takes: a record, or a handshake message (suite 2's hello is under 4 KiB in base64) */
const MAX_FRAME_BYTES = 64 * 1024;
/** bytes sent into the channel and not yet on the wire, past which the side feeding it is paused */
const HIGH_WATER = 1024 * 1024;
const TEXT = 0, BINARY = 1;
/**
 * The bridge channel's own Noise prologue: a PC's own Ovis keys its channel with the same static key its relay answers
 * with, and this binds each handshake to its use, so one end of either never completes the other's
 */
export const BRIDGE_PROLOGUE = new TextEncoder().encode("ovis-bridge-channel/1");
/** the longest request head the adapter reads before it decides on a caller */
const HEAD_BYTES = 32 * 1024;

/** A bridge's channel key: its public half as its registration names it, the pair only the bridge holds. */
export function newBridgeKey(): { keyPair: KeyPair; publicKey: string } {
  const keyPair = generateKeyPair();
  return { keyPair, publicKey: exportPublicKey(keyPair.publicKey) };
}

/** Writes in order to a Bun socket, holding what it could not take until it drains. */
class Writer {
  private queue: Uint8Array[] = [];
  private queued = 0;
  private ending = false;
  constructor(private readonly socket: Socket<unknown>, private readonly drained: () => void = () => {}) {}
  get backlog(): number { return this.queued; }
  write(bytes: Uint8Array): void {
    if (this.queue.length === 0) {
      const written = Math.max(this.socket.write(bytes), 0);
      if (written === bytes.byteLength) return;
      bytes = bytes.subarray(written);
    }
    this.queue.push(bytes);
    this.queued += bytes.byteLength;
  }
  drain(): void {
    while (this.queue.length) {
      const head = this.queue[0]!;
      const written = Math.max(this.socket.write(head), 0);
      this.queued -= written;
      if (written < head.byteLength) { this.queue[0] = head.subarray(written); return; }
      this.queue.shift();
    }
    if (this.ending) this.socket.end();
    this.drained();
  }
  end(): void {
    this.ending = true;
    if (this.queue.length === 0) this.socket.end();
  }
}

/** The secure channel's transport over one TCP connection: each message a frame of u32 length, a kind byte and its bytes. */
class FramedTransport implements Transport {
  onmessage: Transport["onmessage"] = null;
  onclose: Transport["onclose"] = null;
  onerror: Transport["onerror"] = null;
  private buffered = new Uint8Array(0);
  private closed = false;
  /** whether the other end sent anything at all */
  answered = false;
  readonly writer: Writer;
  constructor(private readonly socket: Socket<unknown>, drained?: () => void) { this.writer = new Writer(socket, drained); }
  send(data: string | ArrayBuffer): void {
    if (this.closed) return;
    const payload = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
    const frame = new Uint8Array(5 + payload.byteLength);
    new DataView(frame.buffer).setUint32(0, payload.byteLength + 1);
    frame[4] = typeof data === "string" ? TEXT : BINARY;
    frame.set(payload, 5);
    this.writer.write(frame);
  }
  close(code = 1000, reason = ""): void {
    if (this.closed) return;
    this.closed = true;
    this.writer.end();
    this.onclose?.(code, reason);
  }
  /** the socket's bytes; a frame past the cap or of an unknown kind ends the connection */
  feed(chunk: Uint8Array): void {
    if (this.closed) return;
    if (chunk.byteLength > 0) this.answered = true;
    const joined = new Uint8Array(this.buffered.byteLength + chunk.byteLength);
    joined.set(this.buffered);
    joined.set(chunk, this.buffered.byteLength);
    let at = 0;
    while (joined.byteLength - at >= 4) {
      const length = new DataView(joined.buffer, joined.byteOffset + at, 4).getUint32(0);
      if (length < 1 || length > MAX_FRAME_BYTES + 1) { this.fail(); return; }
      if (joined.byteLength - at - 4 < length) break;
      const kind = joined[at + 4];
      const payload = joined.slice(at + 5, at + 4 + length);
      at += 4 + length;
      if (kind === TEXT) this.onmessage?.({ data: new TextDecoder().decode(payload), isBinary: false });
      else if (kind === BINARY) this.onmessage?.({ data: payload.buffer, isBinary: true });
      else { this.fail(); return; }
      if (this.closed) return;
    }
    this.buffered = joined.slice(at);
  }
  ended(): void {
    if (this.closed) return;
    this.closed = true;
    this.onclose?.(1006, "connection closed");
  }
  private fail(): void {
    this.closed = true;
    this.socket.terminate();
    this.onclose?.(1002, "malformed frame");
  }
}

/**
 * Carries one connection's bytes both ways through an open channel: the channel's messages to `peer`, the peer's bytes into
 * the channel in records, with the peer paused while too much is on its way. Either end's close ends the other.
 */
class ChannelPipe {
  private pending = 0;
  private paused = false;
  private ended = false;
  private closing = false;
  readonly toPeer: Writer;
  constructor(private readonly channel: SecureChannel, private readonly peer: Socket<unknown>) {
    this.toPeer = new Writer(peer);
  }
  fromChannel(data: string | ArrayBuffer): void {
    if (this.ended) return;
    this.toPeer.write(typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data));
  }
  fromPeer(chunk: Uint8Array): void {
    if (this.ended) return;
    for (let at = 0; at < chunk.byteLength; at += RECORD_BYTES) {
      // a copy: a socket's chunk may be a view into a larger buffer the socket reuses
      const record = new Uint8Array(chunk.subarray(at, at + RECORD_BYTES));
      this.pending += record.byteLength;
      void this.channel.send(record.buffer).then(() => this.settle(record.byteLength), () => this.close());
    }
    if (this.pending > HIGH_WATER && !this.paused) { this.paused = true; this.peer.pause(); }
  }
  private settle(bytes: number): void {
    this.pending -= bytes;
    if (this.paused && this.pending <= HIGH_WATER / 2) { this.paused = false; this.peer.resume(); }
    if (this.closing && this.pending === 0) this.channel.close(1000, "done");
  }
  /** the peer left: the channel goes once every record it sent is on the wire */
  peerEnded(): void {
    if (this.ended) return;
    this.ended = true;
    this.closing = true;
    if (this.pending === 0) this.channel.close(1000, "done");
  }
  close(): void {
    if (this.ended) return;
    this.ended = true;
    this.toPeer.end();
    this.channel.close(1000, "done");
  }
}

interface BridgeSide { transport?: FramedTransport; pipe?: ChannelPipe; target?: Socket<unknown>; early: Uint8Array[] }

/**
 * The bridge's end: a listener on the PC's 127.0.0.1 that takes the app's handshake with `keyPair` on each connection, then
 * carries its bytes to and from the bridge's own HTTP listener at `127.0.0.1:target`.
 */
export function serveBridgeChannel(keyPair: KeyPair, target: number | (() => number), options: { port?: number } = {}): { port: number; stop(): void } {
  const listener = Bun.listen<BridgeSide>({
    hostname: "127.0.0.1", port: options.port ?? 0,
    socket: {
      open(socket) {
        socket.data = { early: [] };
        const transport = new FramedTransport(socket as Socket<unknown>);
        socket.data.transport = transport;
        // the handshake may finish before its opener hands the channel over: the bridge is reached once both are there
        let channel: SecureChannel | undefined;
        let handshaken = false, reaching = false;
        const reach = () => {
          if (!channel || !handshaken || reaching) return;
          reaching = true;
          const opened = channel;
          void Bun.connect<{ pipe?: ChannelPipe }>({ hostname: "127.0.0.1", port: typeof target === "number" ? target : target(), socket: {
                open(inner) {
                  const pipe = new ChannelPipe(opened, inner as Socket<unknown>);
                  inner.data = { pipe };
                  socket.data.pipe = pipe;
                  socket.data.target = inner as Socket<unknown>;
                  for (const early of socket.data.early) pipe.fromChannel(early.slice().buffer);
                  socket.data.early = [];
                },
                data(inner, chunk) { inner.data.pipe?.fromPeer(chunk); },
                drain(inner) { inner.data.pipe?.toPeer.drain(); },
                close(inner) { inner.data.pipe?.peerEnded(); },
                error(inner) { inner.data.pipe?.peerEnded(); },
              } }).catch(() => opened.close(1011, "bridge unreachable"));
        };
        void openDaemonSecureChannel(transport, {
          daemonKeyPair: keyPair, prologue: BRIDGE_PROLOGUE,
          events: {
            onopen: () => { handshaken = true; reach(); },
            onmessage: (data) => {
              const pipe = socket.data.pipe;
              if (pipe) pipe.fromChannel(data);
              else socket.data.early.push(typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data));
            },
            onclose: () => { socket.data.pipe?.close(); socket.data.target?.end(); socket.end(); },
          },
        }).then((opened) => { channel = opened; reach(); }, () => socket.end());
      },
      data(socket, chunk) { socket.data.transport?.feed(chunk); },
      drain(socket) { socket.data.transport?.writer.drain(); },
      close(socket) { socket.data.transport?.ended(); socket.data.target?.end(); },
      error(socket) { socket.data.transport?.ended(); socket.data.target?.end(); },
    },
  });
  return { port: listener.port, stop: () => listener.stop(true) };
}

/**
 * Why a channel to the bridge did not open. `answered`: what took the connection sent something that was no handshake with
 * the bridge's key; otherwise nothing answered at all (no listener, a forward ssh could not carry, silence).
 */
export class BridgeChannelRefused extends Error {
  constructor(readonly answered: boolean, message: string, cause?: unknown) { super(message, cause === undefined ? {} : { cause }); this.name = "BridgeChannelRefused"; }
}

interface ClientSide { transport?: FramedTransport; onTransportMessage?: (data: string | ArrayBuffer) => void }

/**
 * One channel to the bridge whose key is `bridgeKey`, through `127.0.0.1:port` (the app's end of the SSH forward): resolves
 * once the handshake with that key is done. `onMessage` takes what the bridge sends, `onClose` the end.
 */
export function openBridgeChannel(port: number, bridgeKey: string, signal: AbortSignal,
  handlers: { onMessage?: (data: string | ArrayBuffer) => void; onClose?: () => void } = {}): Promise<SecureChannel> {
  const { promise, resolve, reject } = Promise.withResolvers<SecureChannel>();
  let opened = false;
  let outer: Socket<ClientSide> | undefined;
  const answered = () => outer?.data.transport?.answered ?? false;
  const refuse = (error: BridgeChannelRefused) => { if (!opened) { opened = true; outer?.terminate(); reject(error); } };
  const aborted = () => refuse(new BridgeChannelRefused(answered(), "The bridge's protected connection did not open in time", signal.reason));
  if (signal.aborted) { aborted(); return promise; }
  signal.addEventListener("abort", aborted, { once: true });
  void Bun.connect<ClientSide>({ hostname: "127.0.0.1", port, socket: {
    open(socket) {
      outer = socket;
      socket.data = {};
      const transport = new FramedTransport(socket as Socket<unknown>);
      socket.data.transport = transport;
      // as on the bridge: the channel is handed out once its opener returned it and its handshake finished, in either order
      let channel: SecureChannel | undefined;
      let handshaken = false;
      const ready = () => {
        if (!channel || !handshaken || opened) return;
        opened = true;
        signal.removeEventListener("abort", aborted);
        resolve(channel);
      };
      void openClientSecureChannel(transport, {
        daemonPublicKeyB64: bridgeKey, prologue: BRIDGE_PROLOGUE,
        events: {
          onopen: () => { handshaken = true; ready(); },
          onmessage: (data) => handlers.onMessage?.(data),
          onclose: () => {
            if (!opened) refuse(new BridgeChannelRefused(answered(), "What answered the forward gave no handshake with the bridge's key"));
            else handlers.onClose?.();
          },
        },
      }).then((made) => { channel = made; ready(); }, () => refuse(new BridgeChannelRefused(answered(), "What answered the forward gave no handshake with the bridge's key")));
    },
    data(socket, chunk) { socket.data.transport?.feed(chunk); },
    drain(socket) { socket.data.transport?.writer.drain(); },
    close(socket) { socket.data.transport?.ended(); },
    error(socket) { socket.data.transport?.ended(); },
  } }).catch(() => refuse(new BridgeChannelRefused(false, "Nothing answered the SSH forward")));
  return promise;
}

/**
 * A caller's first request head, if it carries the adapter's `secret`: rewritten for the bridge, with the bridge's `token` in
 * its place and, but for a WebSocket's upgrade, `connection: close`, so this connection carries that one request alone and
 * no later one goes by unread. Null for any other head.
 */
function admitted(head: Uint8Array, secret: string, token: string): Uint8Array | null {
  const lines = Buffer.from(head).toString("latin1").split("\r\n");
  const expected = Buffer.from(`Bearer ${secret}`);
  let allowed = false, upgrade = false;
  const kept = [lines[0]!];
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(":");
    const name = colon < 0 ? "" : line.slice(0, colon).trim().toLowerCase();
    const value = colon < 0 ? "" : line.slice(colon + 1).trim();
    if (name === "authorization") {
      const given = Buffer.from(value);
      allowed = given.length === expected.length && timingSafeEqual(given, expected);
      continue;
    }
    if (name === "upgrade") upgrade = true;
    if (name === "connection" || name === "keep-alive") { if (upgrade || /upgrade/i.test(value)) kept.push(line); continue; }
    kept.push(line);
  }
  if (!allowed) return null;
  kept.push(`authorization: Bearer ${token}`);
  if (!upgrade) kept.push("connection: close");
  return Buffer.from(`${kept.join("\r\n")}\r\n\r\n`, "latin1");
}

/** where `\r\n\r\n` starts in `bytes`, or -1 */
function headEnd(bytes: Uint8Array): number {
  for (let at = 0; at + 3 < bytes.length; at++) if (bytes[at] === 13 && bytes[at + 1] === 10 && bytes[at + 2] === 13 && bytes[at + 3] === 10) return at;
  return -1;
}

const refusal = (status: number, words: string) => Buffer.from(`HTTP/1.1 ${status} ${words}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n`, "latin1");

interface AdapterSide { head: Uint8Array; pipe?: ChannelPipe; held: Uint8Array[]; admitted: boolean; closed: boolean }

/**
 * The app's own way into the channel: a listener on 127.0.0.1 this process binds itself (so no other program can have taken
 * its port), each connection to it carried through a channel of its own to the bridge behind `forwardPort`. A connection
 * whose first request does not carry `secret`, this adapter's own, is refused before any channel opens: another program
 * here can neither use the bridge through it nor learn the bridge's `token`, which only the adapter holds.
 */
export function bridgeAdapter(forwardPort: number, bridgeKey: string, token: string, openMs: number): { port: number; secret: string; stop(): void } {
  const secret = randomBytes(32).toString("hex");
  const listener = Bun.listen<AdapterSide>({
    hostname: "127.0.0.1", port: 0,
    socket: {
      open(local) { local.data = { head: new Uint8Array(0), held: [], admitted: false, closed: false }; },
      data(local, chunk) {
        const side = local.data;
        if (side.pipe) { side.pipe.fromPeer(chunk); return; }
        if (side.admitted) { side.held.push(new Uint8Array(chunk)); return; }
        const head = new Uint8Array(side.head.length + chunk.length);
        head.set(side.head);
        head.set(chunk, side.head.length);
        side.head = head;
        const end = headEnd(head);
        if (end < 0) {
          if (head.length > HEAD_BYTES) { local.end(refusal(431, "Request Header Fields Too Large")); side.closed = true; }
          return;
        }
        const rewritten = admitted(head.subarray(0, end), secret, token);
        if (!rewritten) { local.end(refusal(401, "Unauthorized")); side.closed = true; return; }
        side.admitted = true;
        side.held.push(rewritten, head.slice(end + 4));
        side.head = new Uint8Array(0);
        let pipe: ChannelPipe | undefined;
        void openBridgeChannel(forwardPort, bridgeKey, AbortSignal.timeout(openMs), {
          onMessage: (data) => pipe?.fromChannel(data),
          onClose: () => pipe?.close(),
        }).then((channel) => {
          if (side.closed) { channel.close(); return; }
          pipe = new ChannelPipe(channel, local as Socket<unknown>);
          side.pipe = pipe;
          for (const held of side.held) if (held.length) pipe.fromPeer(held);
          side.held = [];
        }, () => local.end());
      },
      drain(local) { local.data.pipe?.toPeer.drain(); },
      close(local) { local.data.closed = true; local.data.pipe?.peerEnded(); },
      error(local) { local.data.closed = true; local.data.pipe?.peerEnded(); },
    },
  });
  return { port: listener.port, secret, stop: () => listener.stop(true) };
}
