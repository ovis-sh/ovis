import type {
  Delivered,
  EventVocabulary,
  FapError,
  Json,
  JsonObject,
  Link,
  Result,
  StopSignal,
  SubscribeParams,
} from "../../../../../packages/fap-link/link.ts";
import type {
  FapSocketPath,
  SocketErrorCode,
  SocketErrorData,
  SocketHello,
} from "../../../../../packages/fap-link/socket.ts";
import { getTransport, type Transport, type WebSocketLike } from "../transport.ts";
import {
  createAgentsApi,
  type AgentsApi,
  type CancelEntityKind,
  type ThreadHandle,
} from "./agents.ts";
import {
  LinkUnavailableError,
  OvisError,
  StreamEndedError,
  isOvisError,
  type LinkUnavailable,
} from "./errors.ts";

export {
  LinkUnavailableError,
  OvisError,
  StreamEndedError,
  createAgentsApi,
  isOvisError,
};

export type {
  AgentsApi,
  CancelEntityKind,
  FapSocketPath,
  LinkUnavailable,
  ThreadHandle,
};

const FAP_SOCKET_PATH: FapSocketPath = "/ws/fap";

/** The events granted at a time, and how few may be left before more are granted: the spec's 64 and 32. */
const WINDOW = 64;
const TOP_UP_AT = 32;

/** This app's version of the /ws/fap subset; a host that answers a higher one asks for an app update. */
export const WIRE = 1;
export const FAP_WIRE = WIRE;

export type FapSocketOpener = (path: FapSocketPath) => WebSocketLike;

export interface FapLink extends Link {
  readonly ended: Promise<LinkUnavailable>;
  opened(): boolean;
  hello(signal?: StopSignal): Promise<SocketHello>;
  /** Sends a JSON-RPC `cancel` notification for an in-flight request or subscription id. */
  cancel(id: number): void;
}

export interface OvisClient {
  readonly agents: AgentsApi;
  fapLink(): FapLink;
  close(): Promise<void>;
}

/** Returns the local `/ws/fap` socket path. */
export function fapSocketPath(): FapSocketPath {
  return FAP_SOCKET_PATH;
}

type Reply = {
  id: number;
  result?: JsonObject;
  error?: { code: SocketErrorCode; message: string; data?: SocketErrorData };
};

/** A failure made on the browser's side, in the Link's own error shape. */
const localError = (
  reason: string,
  phase: "not_reached" | "unanswered",
  message: string,
  code: FapError["code"] = "device_unavailable",
): Result => ({
  kind: "error",
  error: { code, message, details: { reason, link: { phase, route: "socket" } } },
});

const SUBSCRIBE_KEYS = ["thread", "from_seq", "from_turn", "replay", "until_idle", "vocabulary"] as const;

function preferredVocabulary(offered: SocketHello, requested: EventVocabulary | undefined): EventVocabulary | undefined {
  if (requested !== undefined) return requested;
  // Prefer vocabulary 2 when advertised by the host; otherwise omit so V1-only hosts stay on V1.
  if (offered.vocabularies?.includes(2)) return 2;
  return undefined;
}

/**
 * The agent link over one local `/ws/fap` socket, opened by `open` (the page's transport, so it rides the relay
 * when the page does). Implements the `packages/fap-link` contract with abortable handshake, 64/32 stream credit
 * flow control, and V2 vocabulary preference.
 */
export function socketLink(open: FapSocketOpener): FapLink {
  let socket: WebSocketLike | undefined;
  let wasOpen = false;
  let nextId = 1;
  let greeting: Promise<SocketHello> | undefined;
  let greeted = false;
  let finished: LinkUnavailable | undefined;
  let protocolFailure: string | undefined;
  let markEnded: (why: LinkUnavailable) => void = () => undefined;
  const ended = new Promise<LinkUnavailable>((resolve) => {
    markEnded = resolve;
  });
  const waiting = new Map<number, (reply: Reply | undefined) => void>();
  /** Requests whose frame went out: only these are cancelled on the wire; one not yet sent is dropped. */
  const sent = new Set<number>();
  /** Requests waiting for the socket to open; released by its open or by the link's end. */
  let opening: (() => void)[] = [];
  const release = () => {
    const waiters = opening;
    opening = [];
    for (const resolve of waiters) resolve();
  };
  const streams = new Map<number, { push(event: Delivered): void; end(error?: FapError): void }>();

  const finish = (why: LinkUnavailable, streamError?: FapError) => {
    if (finished !== undefined) return;
    finished = why;
    for (const settle of waiting.values()) settle(undefined);
    waiting.clear();
    const endError: FapError = streamError ?? {
      code: "device_unavailable",
      message: "The link to this PC ended.",
      details: { reason: "link_lost" },
    };
    for (const stream of streams.values()) stream.end(endError);
    streams.clear();
    markEnded(why);
    release();
  };

  const failProtocol = (message: string) => {
    if (protocolFailure === undefined) protocolFailure = message;
    const live = finished === undefined;
    finish(
      { reason: "lost" },
      {
        code: "device_unavailable",
        message,
        details: { reason: "protocol_error", link: { phase: "unanswered", route: "socket" } },
      },
    );
    if (live) socket?.close(1002, "Protocol error");
  };

  const send = (frame: object) => {
    if (socket !== undefined && socket.readyState === socket.OPEN) {
      socket.send(JSON.stringify(frame));
    }
  };

  const connected = (): Promise<void> =>
    new Promise((resolve) => {
      if (wasOpen || finished !== undefined) {
        resolve();
        return;
      }
      opening.push(resolve);
      if (socket !== undefined) return;
      let ws: WebSocketLike;
      try {
        ws = open(FAP_SOCKET_PATH);
      } catch {
        finish({ reason: "lost" });
        return;
      }
      socket = ws;
      ws.onopen = () => {
        wasOpen = true;
        release();
      };
      ws.onmessage = (event) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(String(event.data));
        } catch {
          failProtocol("Malformed JSON frame received on FAP socket.");
          return;
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          failProtocol("Non-object JSON frame received on FAP socket.");
          return;
        }
        const frame = parsed as Record<string, unknown>;
        if (typeof frame["id"] === "number") {
          const id = frame["id"];
          const settle = waiting.get(id);
          waiting.delete(id);
          settle?.(frame as unknown as Reply);
          return;
        }
        const rawParams = frame["params"];
        const params =
          typeof rawParams === "object" && rawParams !== null && !Array.isArray(rawParams)
            ? (rawParams as { sub?: number; event?: Delivered; error?: FapError })
            : undefined;
        const stream = typeof params?.sub === "number" ? streams.get(params.sub) : undefined;
        if (frame["method"] === "event" && params?.event !== undefined) {
          stream?.push(params.event);
        } else if (frame["method"] === "end" && typeof params?.sub === "number") {
          streams.delete(params.sub);
          stream?.end(params.error);
        }
      };
      ws.onclose = () => {
        finish({ reason: "lost" });
      };
      ws.onerror = () => undefined;
      if (ws.readyState === ws.OPEN) {
        wasOpen = true;
        release();
      }
    });

  /** Fixes the request's id at once (so a cancel names it), then sends it once the socket is open, in id order. */
  const request = (method: string, params: object): { id: number; answer: Promise<Reply | undefined> } => {
    const id = nextId++;
    const answer = new Promise<Reply | undefined>((resolve) => {
      waiting.set(id, resolve);
      void connected()
        .then(() => {
          if (finished !== undefined) {
            waiting.delete(id);
            resolve(undefined);
            return;
          }
          if (waiting.has(id)) {
            sent.add(id);
            send({ jsonrpc: "2.0", id, method, params });
          }
        })
        .catch(() => {
          waiting.delete(id);
          resolve(undefined);
        });
    });
    return { id, answer };
  };

  const cancel = (id: number): void => {
    if (finished !== undefined) return;
    if (sent.has(id)) {
      send({ jsonrpc: "2.0", method: "cancel", params: { id } });
    }
    const settle = waiting.get(id);
    if (settle !== undefined) {
      waiting.delete(id);
      settle(undefined);
    }
    const stream = streams.get(id);
    if (stream !== undefined) {
      streams.delete(id);
      stream.end();
    }
  };

  const closeLink = (): void => {
    if (finished?.reason === "closed") return;
    const live = finished === undefined;
    finished = undefined;
    finish({ reason: "closed" });
    if (live) socket?.close(1000, "Closed");
  };

  const hello = (signal?: StopSignal): Promise<SocketHello> => {
    if (finished?.reason === "closed") return Promise.reject(new LinkUnavailableError({ reason: "closed" }));
    if (signal?.aborted) {
      if (!greeted) closeLink();
      return Promise.reject(new LinkUnavailableError({ reason: "closed" }));
    }
    greeting ??= (async () => {
      const reply = await request("hello", { versions: [1] }).answer;
      // A stop that came in the same turn as the reply has closed the link: its greeting is refused, not accepted.
      if (finished?.reason === "closed") throw new LinkUnavailableError({ reason: "closed" });
      if (protocolFailure !== undefined) {
        throw new OvisError({
          kind: "protocol",
          code: "protocol_error",
          message: protocolFailure,
        });
      }
      if (reply?.result !== undefined) {
        if (typeof reply.result !== "object" || reply.result === null || Array.isArray(reply.result)) {
          failProtocol("Invalid hello result received on FAP socket.");
          throw new OvisError({
            kind: "protocol",
            code: "protocol_error",
            message: "Invalid hello result received on FAP socket.",
          });
        }
        const answered = reply.result as unknown as SocketHello;
        if (answered.wire > WIRE) throw new LinkUnavailableError({ reason: "app_outdated" });
        greeted = true;
        return answered;
      }
      if (reply?.error?.code === 101 && reply.error.data?.reason !== undefined) {
        throw new LinkUnavailableError(
          reply.error.data.detail === undefined
            ? { reason: reply.error.data.reason }
            : { reason: reply.error.data.reason, detail: reply.error.data.detail },
        );
      }
      if (reply?.error?.code === 3) throw new LinkUnavailableError({ reason: "app_outdated" });
      throw new LinkUnavailableError(finished ?? { reason: "lost" });
    })();
    if (signal === undefined) return greeting;
    const onAbort = () => {
      if (!greeted) closeLink();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    return greeting.finally(() => {
      signal.removeEventListener("abort", onAbort);
    });
  };

  const call = async (op: string, params: Json, limits?: { readonly signal?: StopSignal }): Promise<Result> => {
    if (finished !== undefined) {
      return localError(finished.reason === "closed" ? "link_closed" : "link_lost", "not_reached", "This link is closed.");
    }
    if (typeof params !== "object" || params === null || Array.isArray(params)) {
      return localError("params_not_object", "not_reached", "A call's params are an object.", "invalid_arguments");
    }
    let snapshot: JsonObject;
    try {
      snapshot = JSON.parse(JSON.stringify(params)) as JsonObject;
    } catch {
      return localError("params_not_json", "not_reached", "A call's params must be plain JSON.", "invalid_arguments");
    }
    const stopped = () => localError("aborted", "not_reached", "The call was stopped before it was sent.");
    if (limits?.signal?.aborted) return stopped();

    let offered: SocketHello | "aborted";
    let onWaitAbort: (() => void) | undefined;
    try {
      offered = await Promise.race([
        hello(),
        new Promise<"aborted">((resolve) => {
          onWaitAbort = () => resolve("aborted");
          limits?.signal?.addEventListener("abort", onWaitAbort, { once: true });
        }),
      ]);
    } catch (error) {
      if (error instanceof OvisError) {
        if (error.kind === "forbidden") return localError(error.code, "not_reached", error.message, "scope_denied");
        if (error.kind === "protocol") return localError("protocol_error", "unanswered", error.message);
        return localError(error.code, "not_reached", error.message, "unsupported");
      }
      return localError(
        error instanceof LinkUnavailableError ? error.why.reason : "hello_failed",
        "not_reached",
        "The agent link is not available here.",
      );
    } finally {
      if (onWaitAbort !== undefined) limits?.signal?.removeEventListener("abort", onWaitAbort);
    }
    if (offered === "aborted" || limits?.signal?.aborted) return stopped();
    if (op === "" || !offered.ops.includes(op)) {
      return localError(
        "op_not_offered",
        "not_reached",
        `This PC's agent link does not offer ${op || "an empty op"}.`,
        "unsupported",
      );
    }
    const { id, answer } = request("call", { op, params: snapshot });
    const onAbort = () => {
      cancel(id);
    };
    limits?.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const reply = await answer;
      if (reply?.result !== undefined) return reply.result as unknown as Result;
      if (reply?.error !== undefined) {
        const reason = reply.error.code === 103 ? "busy" : reply.error.code === 104 ? "too_large" : "refused";
        return {
          kind: "error",
          error: {
            code: reply.error.code === 102 ? "unsupported" : "device_unavailable",
            message: reply.error.message,
            details: { ...(reply.error.data ?? {}), reason },
          },
        };
      }
      if (protocolFailure !== undefined) {
        return localError("protocol_error", "unanswered", protocolFailure);
      }
      return limits?.signal?.aborted
        ? localError("aborted", "unanswered", "The call was stopped after it was sent: read the thread before calling again.")
        : localError("link_lost", "unanswered", "The link to this PC ended before this call was answered.");
    } finally {
      limits?.signal?.removeEventListener("abort", onAbort);
    }
  };

  function subscribe({ signal, ...params }: SubscribeParams): AsyncIterable<Delivered> {
    const requestedWire: Record<string, unknown> = {};
    for (const key of SUBSCRIBE_KEYS) {
      if (params[key] !== undefined) requestedWire[key] = params[key];
    }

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
            signal?.removeEventListener("abort", stop);
            for (const waiter of waiters.splice(0)) {
              if (over.error !== undefined) waiter.reject(new StreamEndedError(over.error));
              else waiter.resolve({ done: true, value: undefined });
            }
            return;
          }
        };

        const stop = () => {
          if (done) return;
          done = true;
          queue.length = 0;
          if (sub !== undefined) {
            streams.delete(sub);
            if (sent.has(sub)) {
              if (over === undefined) send({ jsonrpc: "2.0", method: "cancel", params: { id: sub } });
            } else {
              const resolveWaiting = waiting.get(sub);
              waiting.delete(sub);
              resolveWaiting?.(undefined);
            }
          }
          signal?.removeEventListener("abort", stop);
          for (const waiter of waiters.splice(0)) waiter.resolve({ done: true, value: undefined });
        };

        if (finished?.reason === "closed") {
          over = { error: { code: "device_unavailable", message: "This link is closed.", details: { reason: "link_closed" } } };
        } else if (signal?.aborted) {
          done = true;
        } else {
          signal?.addEventListener("abort", stop, { once: true });
        }

        if (!done && over === undefined) {
          void (async () => {
            let offered: SocketHello;
            try {
              offered = await hello();
            } catch (error) {
              if (error instanceof OvisError) {
                over = {
                  error: {
                    code: error.kind === "forbidden" ? "scope_denied" : "device_unavailable",
                    message: error.message,
                    details: { reason: error.kind === "protocol" ? "protocol_error" : error.code },
                  },
                };
              } else {
                const reason = error instanceof LinkUnavailableError ? error.why.reason : "hello_failed";
                over = {
                  error: {
                    code: "device_unavailable",
                    message: error instanceof Error ? error.message : String(error),
                    details: { reason: reason === "closed" ? "link_closed" : reason },
                  },
                };
              }
              settle();
              return;
            }
            if (done) return;
            if (finished !== undefined) {
              over = {
                error: {
                  code: "device_unavailable",
                  message: "This link is closed.",
                  details: { reason: finished.reason === "closed" ? "link_closed" : "link_lost" },
                },
              };
              settle();
              return;
            }
            const wire: Record<string, unknown> = { ...requestedWire };
            const vocab = preferredVocabulary(offered, params.vocabulary);
            if (vocab !== undefined) wire["vocabulary"] = vocab;

            const { id, answer } = request("subscribe", wire);
            sub = id;
            streams.set(id, {
              push: (event) => {
                queue.push(event);
                settle();
              },
              end: (error) => {
                over = error === undefined ? {} : { error };
                settle();
              },
            });
            void connected().then(() => {
              if (!done && sent.has(id)) send({ jsonrpc: "2.0", method: "credit", params: { sub: id, n: WINDOW } });
            });
            const reply = await answer;
            if (reply?.error !== undefined && !done) {
              streams.delete(id);
              over = {
                error: {
                  code: "device_unavailable",
                  message: reply.error.message,
                  details: { ...(reply.error.data ?? {}), reason: reply.error.code === 103 ? "busy" : "refused" },
                },
              };
              settle();
            }
          })();
        }

        return {
          next: () =>
            done && queue.length === 0
              ? Promise.resolve({ done: true, value: undefined })
              : new Promise((resolve, reject) => {
                  waiters.push({ resolve, reject });
                  settle();
                }),
          return: () => {
            stop();
            return Promise.resolve({ done: true, value: undefined });
          },
        };
      },
    };
  }

  return {
    ended,
    opened: () => wasOpen,
    hello,
    call,
    subscribe,
    cancel,
    async close() {
      closeLink();
    },
  };
}

export const createFapLink = socketLink;

/** Creates a local FAP `OvisClient` backed by the browser page's active `Transport`. */
export function createWebOvisClient(transport: Transport = getTransport()): OvisClient {
  let activeLink: FapLink | undefined;

  const fapLink = (): FapLink => {
    if (activeLink !== undefined) return activeLink;
    const created = socketLink((path) => transport.openSocket(path));
    activeLink = created;
    void created.ended.then(() => {
      if (activeLink === created) activeLink = undefined;
    });
    return created;
  };

  const agents = createAgentsApi(() => fapLink());

  return {
    agents,
    fapLink,
    async close(): Promise<void> {
      const current = activeLink;
      activeLink = undefined;
      if (current !== undefined) await current.close();
    },
  };
}
