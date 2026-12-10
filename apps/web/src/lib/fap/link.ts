import type { Delivered, FapError, Hello, Json, JsonObject, Link, Result, StopSignal, SubscribeParams } from "../../../../../packages/fap-link/link.ts";
import type { FapSocketPath, SocketErrorCode, SocketErrorData, SocketHello, Unavailable } from "../../../../../packages/fap-link/socket.ts";
import type { WebSocketLike } from "../transport.ts";

export const FAP_SOCKET_PATH: FapSocketPath = "/ws/fap";

/** The events granted at a time, and how few may be left before more are granted: the spec's 64 and 32. */
const WINDOW = 64;
const TOP_UP_AT = 32;

/**
 * Why the agent link is not there: `not_offered` when this PC's Ovis has no /ws/fap (its socket never opened), else
 * the reason the host gave (error 101), or `link_version` when the host speaks another version of this subset.
 */
export type LinkUnavailable = { readonly reason: "not_offered" | "link_version" | "lost" } | { readonly reason: Unavailable; readonly detail?: string };

export class LinkUnavailableError extends Error {
  constructor(readonly why: LinkUnavailable) { super(`The agent link is not available here (${why.reason}).`); }
}

/** This app's version of the /ws/fap subset; a host that answers a higher one asks for an app update. */
export const WIRE = 1;

type Reply = { id: number; result?: JsonObject; error?: { code: SocketErrorCode; message: string; data?: SocketErrorData } };

/** A failure the socket made on the browser's side, in the Link's own error shape. */
const lost = (reason: string, phase: "not_reached" | "unanswered", message: string): Result =>
  ({ kind: "error", error: { code: "device_unavailable", message, details: { reason, link: { phase, route: "socket" } } } });

/**
 * The agent link over one /ws/fap socket, opened by `open` (the page's transport, so it rides the relay when the page
 * does). It is opened on the first use and serves one host until `close()` or until the socket ends; after that every
 * call answers `link_closed` and a fresh link is made for a retry.
 */
export function socketLink(open: (path: FapSocketPath) => WebSocketLike): Link & { readonly ended: Promise<LinkUnavailable | undefined> } {
  let socket: WebSocketLike | undefined;
  let nextId = 1;
  let greeting: Promise<SocketHello> | undefined;
  let finished: LinkUnavailable | undefined;
  let closedByCaller = false;
  let markEnded: (why: LinkUnavailable | undefined) => void = () => undefined;
  const ended = new Promise<LinkUnavailable | undefined>((resolve) => { markEnded = resolve; });
  const waiting = new Map<number, (reply: Reply | undefined) => void>();
  const streams = new Map<number, { push(event: Delivered): void; end(error?: FapError): void }>();

  const finish = (why: LinkUnavailable | undefined) => {
    if (finished !== undefined || closedByCaller && why !== undefined) return;
    finished = why ?? { reason: "lost" };
    for (const settle of waiting.values()) settle(undefined);
    waiting.clear();
    for (const stream of streams.values()) stream.end({ code: "device_unavailable", message: "The link to this PC ended.", details: { reason: "link_lost" } });
    streams.clear();
    markEnded(why);
  };

  const send = (frame: object) => { if (socket?.readyState === socket?.OPEN) socket?.send(JSON.stringify(frame)); };

  const opened = (): Promise<WebSocketLike> => new Promise((resolve) => {
    if (socket !== undefined) { resolve(socket); return; }
    const ws = open(FAP_SOCKET_PATH);
    socket = ws;
    let wasOpen = false;
    ws.onopen = () => { wasOpen = true; resolve(ws); };
    ws.onmessage = (event) => {
      let frame: { id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: unknown };
      try { frame = JSON.parse(String(event.data)) as typeof frame; } catch { return; }
      if (typeof frame.id === "number") {
        const settle = waiting.get(frame.id);
        waiting.delete(frame.id);
        settle?.(frame as Reply);
        return;
      }
      const params = frame.params as { sub?: number; event?: Delivered; error?: FapError } | undefined;
      const stream = params?.sub === undefined ? undefined : streams.get(params.sub);
      if (frame.method === "event" && params?.event !== undefined) stream?.push(params.event);
      else if (frame.method === "end" && params?.sub !== undefined) { streams.delete(params.sub); stream?.end(params.error); }
    };
    // a socket that never opened is a host with no /ws/fap (an older Ovis), or one that refused this page
    ws.onclose = () => { finish(wasOpen ? { reason: "lost" } : { reason: "not_offered" }); resolve(ws); };
    ws.onerror = () => undefined;
  });

  const request = async (method: string, params: object): Promise<Reply | undefined> => {
    if (finished !== undefined || closedByCaller) return undefined;
    await opened();
    if (finished !== undefined) return undefined;
    const id = nextId++;
    const answer = new Promise<Reply | undefined>((resolve) => waiting.set(id, resolve));
    send({ jsonrpc: "2.0", id, method, params });
    return answer;
  };

  const hello = (): Promise<SocketHello> => {
    greeting ??= (async () => {
      const reply = await request("hello", { versions: [1] });
      if (reply?.result !== undefined) {
        const answered = reply.result as unknown as SocketHello;
        if (answered.wire > WIRE) throw new LinkUnavailableError({ reason: "link_version" });
        return answered;
      }
      if (reply?.error?.code === 101 && reply.error.data?.reason !== undefined) {
        throw new LinkUnavailableError(reply.error.data.detail === undefined ? { reason: reply.error.data.reason } : { reason: reply.error.data.reason, detail: reply.error.data.detail });
      }
      if (reply?.error?.code === 3) throw new LinkUnavailableError({ reason: "link_version" });
      throw new LinkUnavailableError(finished ?? { reason: "lost" });
    })();
    return greeting;
  };

  const call = async (op: string, params: Json, limits?: { readonly signal?: StopSignal }): Promise<Result> => {
    if (closedByCaller || finished !== undefined) return lost("link_closed", "not_reached", "This link is closed.");
    try {
      await hello();
    } catch (error) {
      return lost(error instanceof LinkUnavailableError ? error.why.reason : "hello_failed", "not_reached", "The agent link is not available here.");
    }
    if (limits?.signal?.aborted) return lost("aborted", "not_reached", "The call was stopped before it was sent.");
    const id = nextId;
    const reply = request("call", { op, params });
    const onAbort = () => { send({ jsonrpc: "2.0", method: "cancel", params: { id } }); waiting.get(id)?.(undefined); waiting.delete(id); };
    limits?.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const answer = await reply;
      if (answer?.result !== undefined) return answer.result as unknown as Result;
      if (answer?.error !== undefined) {
        return { kind: "error", error: { code: answer.error.code === 102 ? "unsupported" : "device_unavailable", message: answer.error.message, details: { reason: answer.error.code === 103 ? "busy" : answer.error.code === 104 ? "too_large" : "refused", ...(answer.error.data ?? {}) } } };
      }
      return limits?.signal?.aborted
        ? lost("aborted", "unanswered", "The call was stopped after it was sent: read the thread before calling again.")
        : lost("link_lost", "unanswered", "The link to this PC ended before this call was answered.");
    } finally {
      limits?.signal?.removeEventListener("abort", onAbort);
    }
  };

  function subscribe({ signal, ...params }: SubscribeParams): AsyncIterable<Delivered> {
    return {
      [Symbol.asyncIterator](): AsyncIterator<Delivered> {
        const queue: Delivered[] = [];
        const waiters: { resolve: (r: IteratorResult<Delivered>) => void; reject: (e: unknown) => void }[] = [];
        let over: { error?: FapError } | undefined;
        let sub: number | undefined;
        let done = false;
        let granted = WINDOW;
        let consumed = 0;
        const settle = () => {
          while (waiters.length > 0) {
            const value = queue.shift();
            if (value !== undefined) {
              consumed += 1;
              if (granted - consumed <= TOP_UP_AT && sub !== undefined && !done) {
                const n = WINDOW - (granted - consumed);
                granted += n;
                send({ jsonrpc: "2.0", method: "credit", params: { sub, n } });
              }
              waiters.shift()?.resolve({ done: false, value });
              continue;
            }
            if (over === undefined) return;
            done = true;
            for (const waiter of waiters.splice(0)) {
              if (over.error !== undefined) waiter.reject(new Error(over.error.message)); else waiter.resolve({ done: true, value: undefined });
            }
            return;
          }
        };
        const stop = () => {
          if (done) return;
          done = true;
          queue.length = 0;
          if (sub !== undefined) { streams.delete(sub); if (over === undefined) send({ jsonrpc: "2.0", method: "cancel", params: { id: sub } }); }
          signal?.removeEventListener("abort", stop);
          for (const waiter of waiters.splice(0)) waiter.resolve({ done: true, value: undefined });
        };
        if (signal?.aborted) done = true; else signal?.addEventListener("abort", stop, { once: true });
        if (!done) {
          void (async () => {
            try {
              await hello();
            } catch (error) {
              over = { error: { code: "device_unavailable", message: error instanceof Error ? error.message : String(error), details: { reason: error instanceof LinkUnavailableError ? error.why.reason : "hello_failed" } } };
              settle();
              return;
            }
            if (done || finished !== undefined) { over = {}; settle(); return; }
            const id = nextId++;
            sub = id;
            streams.set(id, { push: (event) => { queue.push(event); settle(); }, end: (error) => { over = error === undefined ? {} : { error }; settle(); } });
            const answer = new Promise<Reply | undefined>((resolve) => waiting.set(id, resolve));
            send({ jsonrpc: "2.0", id, method: "subscribe", params });
            send({ jsonrpc: "2.0", method: "credit", params: { sub: id, n: WINDOW } });
            const reply = await answer;
            if (reply?.error !== undefined && !done) { streams.delete(id); over = { error: { code: "device_unavailable", message: reply.error.message, details: { reason: "refused", ...(reply.error.data ?? {}) } } }; settle(); }
          })();
        }
        return {
          next: () => done && queue.length === 0 ? Promise.resolve({ done: true, value: undefined }) : new Promise((resolve, reject) => { waiters.push({ resolve, reject }); settle(); }),
          return: () => { stop(); return Promise.resolve({ done: true, value: undefined }); },
        };
      },
    };
  }

  return {
    ended,
    hello: hello as () => Promise<Hello>,
    call,
    subscribe,
    async close() {
      if (closedByCaller) return;
      closedByCaller = true;
      socket?.close(1000, "Closed");
      finish(undefined);
    },
  };
}
