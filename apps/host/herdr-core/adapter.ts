import { existsSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import type { Socket } from "bun";
import { HerdrError, LINE_BYTES, type Subscription } from "../herdr/client.ts";
import type { HerdrWire } from "../herdr/wire.ts";
import { makeLineReader } from "../../../server/herdr-core/line-reader.ts";
import { isRecord } from "../../../server/herdr-core/snapshot.ts";

/**
 * herdr's socket at herdr-core's address, answered by the core wire (core-wire.ts). The server's own calls reach that
 * wire in this process (apps/host/herdr/wire.ts) and never dial here; the socket stays for what reads the address from
 * outside: a server of the previous version, which probes it before it starts on the same state folder, and an SSH
 * peer, which checks that a socket is there. It answers a connection's one request, or an events subscription, as
 * herdr does, from the same wire. The next change keeps only what those readers need of it.
 */

interface Request { id: string; method: string; params: Record<string, unknown> }

interface ConnectionState {
  read: (chunk: Uint8Array) => void;
  /** bytes the kernel did not take yet */
  queue: Uint8Array[];
  /** end once the queue is out */
  ending: boolean;
  /** an events subscription this connection holds on the wire */
  subscription: Subscription | null;
  closed: boolean;
}

export interface HerdrCoreAdapter {
  /** where it listens */
  socketPath: string;
  stop: () => void;
}

export async function startHerdrCoreAdapter(wire: HerdrWire, socketPath: string): Promise<HerdrCoreAdapter> {
  if (existsSync(socketPath)) {
    const live = await new Promise<boolean>((resolve, reject) => {
      const probe = createConnection(socketPath);
      probe.once("connect", () => { probe.destroy(); resolve(true); });
      probe.once("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "ECONNREFUSED" || error.code === "ENOENT") resolve(false);
        else reject(error);
      });
    });
    if (live) throw new Error("Another Ovis owns this state directory: the herdr-core socket is still listening");
    rmSync(socketPath, { force: true });
  }
  const listener = Bun.listen<ConnectionState>({
    unix: socketPath,
    socket: {
      open(socket) {
        let first = true;
        socket.data = {
          queue: [],
          ending: false,
          subscription: null,
          closed: false,
          read: makeLineReader(LINE_BYTES, (line) => {
            // one request per connection, as herdr reads it
            if (!first) return;
            first = false;
            const request = parseRequest(line);
            if (!request) { send(socket, `${JSON.stringify({ id: "", error: { code: "bad_frame", message: "not a herdr request" } })}\n`, true); return; }
            if (request.method === "events.subscribe") { subscribe(wire, socket, request); return; }
            void wire.call(request.method, request.params).then(
              (reply) => send(socket, `${JSON.stringify({ id: request.id, ...reply })}\n`, true),
              (error: unknown) => {
                console.error(`herdr-core adapter: ${request.method} failed:`, error);
                send(socket, `${JSON.stringify({ id: request.id, error: { code: "internal", message: `herdr-core could not answer ${request.method}` } })}\n`, true);
              },
            );
          }, () => socket.end()),
        };
      },
      data(socket, chunk) {
        socket.data.read(chunk);
      },
      drain(socket) {
        flush(socket);
      },
      close(socket) {
        socket.data.closed = true;
        socket.data.subscription?.close();
      },
      error(socket) {
        socket.data.closed = true;
        socket.data.subscription?.close();
      },
    },
  });
  return {
    socketPath,
    stop: () => {
      listener.stop(true);
      rmSync(socketPath, { force: true });
    },
  };
}

/** An events subscription over this connection: herdr's acknowledgement, its frames, and a failure as its error reply. */
function subscribe(wire: HerdrWire, socket: Socket<ConnectionState>, request: Request): void {
  const subscriptions = Array.isArray(request.params["subscriptions"]) ? request.params["subscriptions"].filter(isRecord) : [];
  socket.data.subscription = wire.subscribe(subscriptions as never, {
    onStarted: () => send(socket, `${JSON.stringify({ id: request.id, result: { type: "subscription_started" } })}\n`),
    onEvent: (frame) => send(socket, `${JSON.stringify(frame)}\n`),
    onError: (error) => {
      const code = error instanceof HerdrError ? error.code : "internal";
      send(socket, `${JSON.stringify({ id: request.id, error: { code, message: error.message } })}\n`);
    },
    onClose: () => {
      if (socket.data.closed) return;
      socket.data.ending = true;
      flush(socket);
    },
  });
}

function parseRequest(line: string): Request | null {
  let frame: unknown;
  try {
    frame = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(frame) || typeof frame["id"] !== "string" || typeof frame["method"] !== "string") return null;
  return { id: frame["id"], method: frame["method"], params: isRecord(frame["params"]) ? frame["params"] : {} };
}

function send(socket: Socket<ConnectionState>, text: string, end = false): void {
  const state = socket.data;
  if (state.closed) return;
  state.queue.push(new TextEncoder().encode(text));
  if (end) state.ending = true;
  flush(socket);
}

function flush(socket: Socket<ConnectionState>): void {
  const state = socket.data;
  while (state.queue.length > 0) {
    const next = state.queue[0]!;
    const written = socket.write(next);
    if (written < next.length) {
      state.queue[0] = next.subarray(Math.max(0, written));
      return;
    }
    state.queue.shift();
  }
  if (state.ending) socket.end();
}
