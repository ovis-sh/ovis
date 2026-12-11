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
} from "../fap-link/link.ts";
import type {
  FapSocketPath,
  SocketErrorCode,
  SocketErrorData,
  SocketHello,
  Unavailable,
} from "../fap-link/socket.ts";
import { type OvisWebSocketLike, fapSocketPath } from "./transport.ts";

/** Initial credit window and top-up threshold per the FAP link specification (64 / 32). */
const WINDOW = 64;
const TOP_UP_AT = 32;

/** Supported `/ws/fap` subset wire version; a higher wire version from the host indicates this client is outdated. */
export const FAP_WIRE = 1;

/** Why the FAP agent link is unavailable on this host. */
export type LinkUnavailable =
  | { readonly reason: "not_offered" | "app_outdated" | "link_version" | "lost" | "closed" }
  | { readonly reason: Unavailable; readonly detail?: string };

function asFapError(why: LinkUnavailable): FapError {
  const reason = why.reason === "closed" ? "link_closed" : why.reason;
  const code = why.reason === "app_outdated" || why.reason === "link_version" || why.reason === "link_serve_missing"
    ? "unsupported"
    : "device_unavailable";
  return {
    code,
    message: `The agent link is not available here (${reason}).`,
    details: { reason, ...("detail" in why && why.detail !== undefined ? { detail: why.detail } : {}) },
  };
}

export class LinkUnavailableError extends Error {
  readonly error: FapError;
  constructor(readonly why: LinkUnavailable) {
    const error = asFapError(why);
    super(error.message);
    this.name = "LinkUnavailableError";
    this.error = error;
  }
}

/** Raised when an active FAP stream terminates with an error, retaining the full `FapError` for cursor recovery. */
export class StreamEndedError extends Error {
  constructor(readonly error: FapError) {
    super(error.message);
    this.name = "StreamEndedError";
  }
}

export interface FapLink extends Link, AsyncDisposable {
  readonly ended: Promise<LinkUnavailable>;
  opened(): boolean;
  hello(): Promise<SocketHello>;
  /** Sends a JSON-RPC `cancel` notification for an in-flight request or subscription id. */
  cancel(id: number): void;
}

export interface CreateFapLinkOptions {
  readonly machineId?: string | undefined;
}

type Reply = {
  id: number;
  result?: JsonObject;
  error?: { code: SocketErrorCode; message: string; data?: SocketErrorData };
};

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
 * Portable `/ws/fap` JSON-RPC 2.0 client implementing the FAP `Link` contract.
 * Supports optional remote machine targeting (`/ws/fap?machine_id=<id>`),
 * 64/32 stream credit flow control, V2 vocabulary preference with V1 fallback,
 * request/stream cancellation, and `Symbol.asyncDispose`.
 */
export function createFapLink(
  open: (path: FapSocketPath) => OvisWebSocketLike,
  options?: CreateFapLinkOptions,
): FapLink {
  const socketPath = fapSocketPath(options?.machineId);
  let socket: OvisWebSocketLike | undefined;
  let wasOpen = false;
  let nextId = 1;
  let greeting: Promise<SocketHello> | undefined;
  let finished: LinkUnavailable | undefined;
  let markEnded: (why: LinkUnavailable) => void = () => undefined;
  const ended = new Promise<LinkUnavailable>((resolve) => {
    markEnded = resolve;
  });
  const waiting = new Map<number, (reply: Reply | undefined) => void>();
  const sent = new Set<number>();
  let opening: (() => void)[] = [];
  const release = () => {
    const waiters = opening;
    opening = [];
    for (const resolve of waiters) resolve();
  };
  const streams = new Map<number, { push(event: Delivered): void; end(error?: FapError): void }>();

  const finish = (why: LinkUnavailable) => {
    if (finished !== undefined) return;
    finished = why;
    for (const settle of waiting.values()) settle(undefined);
    waiting.clear();
    for (const stream of streams.values()) {
      stream.end({
        code: "device_unavailable",
        message: "The link to this PC ended.",
        details: { reason: "link_lost" },
      });
    }
    streams.clear();
    markEnded(why);
    release();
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
      let ws: OvisWebSocketLike;
      try {
        ws = open(socketPath);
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
        let frame: { id?: unknown; method?: unknown; params?: unknown };
        try {
          frame = JSON.parse(String(event.data)) as typeof frame;
        } catch {
          return;
        }
        if (typeof frame.id === "number") {
          const settle = waiting.get(frame.id);
          waiting.delete(frame.id);
          settle?.(frame as Reply);
          return;
        }
        const params = frame.params as { sub?: number; event?: Delivered; error?: FapError } | undefined;
        const stream = params?.sub === undefined ? undefined : streams.get(params.sub);
        if (frame.method === "event" && params?.event !== undefined) {
          stream?.push(params.event);
        } else if (frame.method === "end" && params?.sub !== undefined) {
          streams.delete(params.sub);
          stream?.end(params.error);
        }
      };
      ws.onclose = () => {
        finish({ reason: "lost" });
      };
      ws.onerror = () => undefined;
      // Handle sockets that are already OPEN synchronously upon construction.
      if (ws.readyState === ws.OPEN) {
        wasOpen = true;
        release();
      }
    });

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

  const hello = (): Promise<SocketHello> => {
    if (finished?.reason === "closed") return Promise.reject(new LinkUnavailableError({ reason: "closed" }));
    greeting ??= (async () => {
      const reply = await request("hello", { versions: [1] }).answer;
      if (reply?.result !== undefined) {
        const answered = reply.result as unknown as SocketHello;
        if (answered.wire > FAP_WIRE) throw new LinkUnavailableError({ reason: "app_outdated" });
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
    return greeting;
  };

  const call = async (op: string, params: Json, limits?: { readonly signal?: StopSignal }): Promise<Result> => {
    if (finished !== undefined) {
      return localError(
        finished.reason === "closed" ? "link_closed" : "link_lost",
        "not_reached",
        "This link is closed.",
      );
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
              const reason = error instanceof LinkUnavailableError ? error.why.reason : "hello_failed";
              over = {
                error: {
                  code: "device_unavailable",
                  message: error instanceof Error ? error.message : String(error),
                  details: { reason: reason === "closed" ? "link_closed" : reason },
                },
              };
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
            const vocabulary = preferredVocabulary(offered, params.vocabulary);
            if (vocabulary !== undefined) wire["vocabulary"] = vocabulary;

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
              if (!done && sent.has(id)) {
                send({ jsonrpc: "2.0", method: "credit", params: { sub: id, n: WINDOW } });
              }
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

  const close = async (): Promise<void> => {
    if (finished?.reason === "closed") return;
    const live = finished === undefined;
    finished = undefined;
    finish({ reason: "closed" });
    if (live) socket?.close(1000, "Closed");
  };

  return {
    ended,
    opened: () => wasOpen,
    hello,
    call,
    subscribe,
    cancel,
    close,
    [Symbol.asyncDispose]: close,
  };
}

export interface FapSupport {
  connect(bootId: string): Promise<{ readonly link: FapLink } | { readonly unavailable: LinkUnavailable }>;
  reset(bootId?: string): void;
}

/**
 * Per-`bootId` FAP compatibility detector. Remembers `not_offered` only while `isConnected()` holds
 * so a host upgrade (new `bootId`) or transport reconnect re-probes cleanly.
 */
export function createFapSupport(
  open: (path: FapSocketPath) => OvisWebSocketLike,
  probe: () => Promise<number>,
  isConnected: () => boolean,
  options?: CreateFapLinkOptions,
): FapSupport {
  const notOffered = new Set<string>();

  const whyNotOpened = async (): Promise<LinkUnavailable> => {
    try {
      return (await probe()) === 200 && isConnected() ? { reason: "not_offered" } : { reason: "lost" };
    } catch {
      return { reason: "lost" };
    }
  };

  return {
    async connect(bootId: string): Promise<{ readonly link: FapLink } | { readonly unavailable: LinkUnavailable }> {
      if (notOffered.has(bootId)) {
        if (isConnected()) return { unavailable: { reason: "not_offered" } };
        notOffered.delete(bootId);
      }
      const link = createFapLink(open, options);
      try {
        await link.hello();
        return { link };
      } catch (error) {
        const said: LinkUnavailable = error instanceof LinkUnavailableError ? error.why : { reason: "lost" };
        const why = link.opened() ? said : await whyNotOpened();
        if (why.reason === "not_offered") notOffered.add(bootId);
        await link.close();
        return { unavailable: why };
      }
    },
    reset(bootId?: string): void {
      if (bootId === undefined) notOffered.clear();
      else notOffered.delete(bootId);
    },
  };
}
