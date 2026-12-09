import type { CallParams, CallerFrame, Delivered, FapError, Hello, Json, JsonObject, Link, LinkRequest, Result, StopSignal, SubscribeParams } from "../../../../packages/fap-link/link.ts";
import { ENV_GIVEN_OPS } from "./ops.ts";

/** One line pipe to `link serve`: what is written is one frame per line, `lines` is each line it sends back. */
export interface LinePipe {
  write(line: string): Promise<void>;
  readonly lines: AsyncIterable<string>;
  close(): Promise<void>;
  /** Ends the far end at once, for a pipe taken for stalled. */
  kill?(): void;
}

/** A Link failure raised where the contract has no Result to answer with: `hello()` and a subscription. */
export class LinkError extends Error {
  constructor(readonly error: FapError) { super(error.message); }
}

type Phase = "not_reached" | "unanswered";

/** How a pipe failure reads to the caller: `phase` says whether the request can have run on the host. */
export function linkFailure(reason: string, phase: Phase, message: string, details: JsonObject = {}): FapError {
  return { code: "device_unavailable", message, details: { ...details, reason, link: { phase, route: "pipe" } } };
}

const refused = (error: FapError): Result => ({ kind: "error", error });

const SELECTOR_OPS = new Set([
  "thread_create", "thread_receipt", "thread_send", "thread_interrupt", "thread_retract", "thread_set_model", "thread_set_reasoning",
  "thread_close", "thread_read", "thread_rename", "request_answer", "thread_config_get", "thread_config_set", "entity_cancel",
]);
const WHOLE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A create names no thread yet (`bare`, as the spec's own frames send it); a thread is `exact` only by its whole id. */
function selectorFor(op: string, params: JsonObject): "exact" | "bare" | undefined {
  if (!SELECTOR_OPS.has(op)) return undefined;
  const thread = params["thread"];
  return typeof thread === "string" && WHOLE_ID.test(thread) ? "exact" : "bare";
}

/** The events a caller grants at a time, and how few may be left before it grants more (the spec's 64 and 32). */
const WINDOW = 64;
const TOP_UP_AT = 32;

export interface PipeLinkOptions {
  helloMs?: number;
  callMs?: number;
  closeMs?: number;
}

type Reply = { result: JsonObject } | { error: { code: number; message: string } } | { ended: Phase };
type Outcome = Reply | { aborted: true } | { late: true; stalled: boolean };

interface Feed {
  push(value: Delivered): void;
  end(error?: FapError): void;
}

export interface PipeLink extends Link {
  /** Settles once the pipe has ended, for any reason. */
  readonly ended: Promise<void>;
}

/**
 * The Link over one pipe. It sends one `hello` before anything else, refuses an op the host did not list, and answers a
 * request the pipe lost by its phase: `not_reached` when its line was never written, `unanswered` once it was, with
 * `details.lost` saying whether the pipe ended (`ended`) or the call ran past its deadline (`late`). A host's goodbye
 * (error 2) answers `not_dispatched`. A call past its deadline on a pipe that sent nothing back since the call went out
 * ends the pipe: it is taken for stalled.
 */
export function pipeLink(pipe: LinePipe, { helloMs = 30_000, callMs = 120_000, closeMs = 5_000 }: PipeLinkOptions = {}): PipeLink {
  let nextId = 1;
  let closed = false;
  let ended = false;
  let heard = 0;
  let helloAnswer: Promise<Hello> | undefined;
  const pending = new Map<number, (reply: Reply) => void>();
  const feeds = new Map<number, Feed>();

  const finish = () => {
    if (ended) return;
    ended = true;
    for (const settle of pending.values()) settle({ ended: "unanswered" });
    pending.clear();
    for (const feed of feeds.values()) feed.end(linkFailure("link_lost", "unanswered", "The link to the agent host ended while this stream was open."));
    feeds.clear();
  };

  const reading = (async () => {
    try {
      for await (const line of pipe.lines) {
        heard += 1;
        const frame = parse(line);
        if (frame === undefined) break;
        if (typeof frame.id === "number") {
          const settle = pending.get(frame.id);
          pending.delete(frame.id);
          settle?.("error" in frame ? { error: frame.error as { code: number; message: string } } : { result: frame.result as JsonObject });
        } else if (frame.method === "event" || frame.method === "end") {
          const params = frame.params as { sub: number; event?: Delivered; error?: FapError };
          const feed = feeds.get(params.sub);
          if (frame.method === "event" && params.event !== undefined) feed?.push(params.event);
          else if (frame.method === "end") { feeds.delete(params.sub); feed?.end(params.error); }
        }
      }
    } catch {
      // a pipe that breaks while read ends like one that closed
    } finally {
      finish();
    }
  })();

  const send = (frame: CallerFrame) => pipe.write(JSON.stringify(frame));

  const request = async (frame: LinkRequest, ms: number, signal?: StopSignal): Promise<Outcome> => {
    if (ended) return { ended: "not_reached" };
    const answer = new Promise<Reply>((resolve) => pending.set(frame.id, resolve));
    try {
      await send(frame);
    } catch {
      pending.delete(frame.id);
      return { ended: "not_reached" };
    }
    const heardAtSend = heard;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<Outcome>((resolve) => { timer = setTimeout(() => resolve({ late: true, stalled: heard === heardAtSend }), ms); });
    const stop = signal === undefined ? [] : [new Promise<Outcome>((resolve) => {
      if (signal.aborted) resolve({ aborted: true });
      else signal.addEventListener("abort", () => resolve({ aborted: true }), { once: true });
    })];
    try {
      const outcome = await Promise.race([answer, late, ...stop]);
      if ("late" in outcome || "aborted" in outcome) {
        pending.delete(frame.id);
        if ("late" in outcome && outcome.stalled) {
          if (pipe.kill) pipe.kill(); else await pipe.close();
        } else if (!ended) {
          await send({ jsonrpc: "2.0", method: "cancel", params: { id: frame.id } }).catch(() => undefined);
        }
      }
      return outcome;
    } finally {
      clearTimeout(timer);
    }
  };

  const hello = (): Promise<Hello> => {
    helloAnswer ??= (async () => {
      const reply = await request({ jsonrpc: "2.0", id: nextId++, method: "hello", params: { versions: [1] } }, helloMs);
      if ("result" in reply && reply.result["link"] === 1 && Array.isArray(reply.result["ops"])) return reply.result as unknown as Hello;
      if ("result" in reply || ("error" in reply && reply.error.code === 3)) {
        throw new LinkError({ code: "unsupported", message: "The agent host speaks another link version.", details: { reason: "link_version" } });
      }
      throw new LinkError(linkFailure("hello_failed", "not_reached", "The agent host did not answer hello."));
    })();
    return helloAnswer;
  };

  const closedError = () => linkFailure("link_closed", "not_reached", "This link to the agent host is closed.");

  return {
    ended: reading,

    async hello() {
      if (closed) throw new LinkError(closedError());
      return hello();
    },

    async call(op: string, params: Json, limits?: { readonly signal?: StopSignal }) {
      if (closed) return refused(closedError());
      if (typeof params !== "object" || params === null || Array.isArray(params)) {
        return refused({ code: "invalid_arguments", message: "A call's params are an object.", details: { reason: "params_not_object" } });
      }
      const fields = params as JsonObject;
      if (limits?.signal?.aborted) return refused(linkFailure("aborted", "not_reached", "The call was stopped before it was sent."));
      let host: Hello;
      try {
        host = await hello();
      } catch (error) {
        return refused(error instanceof LinkError ? error.error : linkFailure("hello_failed", "not_reached", String(error)));
      }
      if (!host.ops.includes(op)) {
        return refused({ code: "unsupported", message: `The agent host does not answer ${op}.`, details: { op, host_revision: host.skill_head ?? null } });
      }
      const selector = selectorFor(op, fields);
      const call = { op, params: fields, ...(ENV_GIVEN_OPS.has(op) ? { env_given: false } : {}), ...(selector === undefined ? {} : { selector }) } as CallParams;
      const waitMs = typeof fields["wait_ms"] === "number" ? fields["wait_ms"] + 5_000 : 0;
      const reply = await request({ jsonrpc: "2.0", id: nextId++, method: "call", params: call }, Math.max(callMs, waitMs), limits?.signal);
      if ("result" in reply) return reply.result as unknown as Result;
      if ("error" in reply) {
        return reply.error.code === 2
          ? refused(linkFailure("not_dispatched", "not_reached", "The agent host had said goodbye and ran none of this call."))
          : refused(linkFailure("host_error", "unanswered", "The agent host failed this call.", { output: reply.error.message }));
      }
      if ("aborted" in reply) return refused(linkFailure("aborted", "unanswered", "The call was stopped after it was sent: read the thread before calling again.", { prior_effect: true }));
      if ("late" in reply) return refused(linkFailure("delivery_unknown", "unanswered", "The agent host did not answer in time: read the thread before calling again.", { prior_effect: true, lost: reply.stalled ? "ended" : "late" }));
      return refused(reply.ended === "not_reached"
        ? linkFailure("not_dispatched", "not_reached", "The link to the agent host ended before this call was sent.")
        : linkFailure("delivery_unknown", "unanswered", "The link to the agent host ended before this call was answered: read the thread before calling again.", { prior_effect: true, lost: "ended" }));
    },

    subscribe(params: SubscribeParams): AsyncIterable<Delivered> {
      return { [Symbol.asyncIterator]: () => stream(params) };
    },

    async close() {
      if (closed) return;
      closed = true;
      if (!ended && helloAnswer !== undefined) await request({ jsonrpc: "2.0", id: nextId++, method: "close", params: {} }, closeMs);
      await pipe.close();
      finish();
      await reading;
    },
  };

  async function* stream({ signal, ...wire }: SubscribeParams): AsyncGenerator<Delivered> {
    if (closed) throw new LinkError(closedError());
    await hello();
    const id = nextId++;
    const queue: Delivered[] = [];
    let wake: (() => void) | undefined;
    let over: { error?: FapError } | undefined;
    feeds.set(id, {
      push: (value) => { queue.push(value); wake?.(); },
      end: (error) => { over = error === undefined ? {} : { error }; wake?.(); },
    });
    let done = false;
    try {
      const selector = WHOLE_ID.test(wire.thread) ? "exact" : "bare";
      const reply = await request({ jsonrpc: "2.0", id, method: "subscribe", params: { ...wire, selector } }, helloMs, signal);
      if (!("result" in reply)) {
        done = true;
        if ("aborted" in reply) return;
        throw new LinkError("error" in reply
          ? linkFailure("host_error", "unanswered", "The agent host failed this stream.", { output: reply.error.message })
          : linkFailure("cursor_unknown", "not_reached", "The stream to the agent host was lost before it started."));
      }
      let granted = WINDOW;
      let consumed = 0;
      await send({ jsonrpc: "2.0", method: "credit", params: { sub: id, n: WINDOW } });
      const aborted = new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }));
      while (true) {
        if (signal?.aborted) return;
        const value = queue.shift();
        if (value !== undefined) {
          yield value;
          consumed += 1;
          if (granted - consumed <= TOP_UP_AT && !ended) {
            const n = WINDOW - (granted - consumed);
            granted += n;
            await send({ jsonrpc: "2.0", method: "credit", params: { sub: id, n } });
          }
          continue;
        }
        if (over !== undefined) {
          done = true;
          if (over.error !== undefined) throw new LinkError(over.error);
          return;
        }
        await Promise.race([new Promise<void>((resolve) => { wake = resolve; }), aborted]);
        wake = undefined;
      }
    } finally {
      feeds.delete(id);
      if (!done && !ended) await send({ jsonrpc: "2.0", method: "cancel", params: { id } }).catch(() => undefined);
    }
  }
}

/** A host frame, or undefined for a line that is none: a host that breaks the protocol is not read further. */
function parse(line: string): ({ id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: unknown }) | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null && !Array.isArray(value) && (value as { jsonrpc?: unknown }).jsonrpc === "2.0" ? value : undefined;
  } catch {
    return undefined;
  }
}
