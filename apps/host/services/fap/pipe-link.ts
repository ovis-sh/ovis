import type { CallParams, CallerFrame, Delivered, FapError, Hello, Json, JsonObject, Link, LinkRequest, Result, StopSignal, SubscribeParams } from "../../../../packages/fap-link/link.ts";
import { ENV_GIVEN_OPS, RETRY } from "./ops.ts";

/** One line pipe to `link serve`: what is written is one frame per line, `lines` is each line it sends back. */
export interface LinePipe {
  write(line: string): Promise<void>;
  readonly lines: AsyncIterable<string>;
  close(): Promise<void>;
  /** Ends the far end at once: a pipe that broke the protocol or stalled is not used again. */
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
  "thread_receipt", "thread_send", "thread_interrupt", "thread_retract", "thread_set_model", "thread_set_reasoning",
  "thread_close", "thread_read", "thread_rename", "request_answer", "thread_config_get", "thread_config_set", "entity_cancel",
]);
const WHOLE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const selectorOf = (thread: unknown): "exact" | "bare" => typeof thread === "string" && WHOLE_ID.test(thread) ? "exact" : "bare";

/** A create names no thread yet (`bare`, as the spec's own frames send it); a thread is `exact` only by its whole id. */
function selectorFor(op: string, params: JsonObject): "exact" | "bare" | undefined {
  if (op === "thread_create") return "bare";
  return SELECTOR_OPS.has(op) ? selectorOf(params["thread"]) : undefined;
}

/** The events a caller grants at a time, and how few may be left before it grants more (the spec's 64 and 32). */
export const WINDOW = 64;
const TOP_UP_AT = 32;

export interface PipeLinkOptions {
  helloMs?: number;
  callMs?: number;
  closeMs?: number;
}

type Reply = { result: JsonObject } | { error: { code: number; message: string } };
/**
 * How a request ended. `unsent`: the pipe had ended before its line was started, so it cannot have run. `lost`: its
 * line was written, or may have been, and no answer came. `late`: its deadline passed; `stalled` when the pipe sent
 * nothing back since the request went out, and the pipe is then ended.
 */
type Outcome = Reply | { unsent: true } | { lost: true } | { aborted: true } | { late: true; stalled: boolean };

export interface PipeLink extends Link {
  /** Settles once the pipe has ended, for any reason. */
  readonly ended: Promise<void>;
  /** How many lines the host has sent: none means it wrote nothing on its stdout. */
  linesRead(): number;
}

/**
 * The Link over one pipe. It sends one `hello` before anything else, refuses an op the host did not list, and answers
 * a request the pipe lost by its phase. `details.reason` says what to do next: `not_sent` and `not_dispatched` (the
 * host's goodbye, error 2) ran nothing and may be sent again anywhere; `delivery_unknown` is a write that may have run
 * (`prior_effect`) and is never sent again; `link_lost` and `timeout` are a read that got no answer. A line that is no
 * frame, or a call past its deadline on a pipe silent since it went out, ends the pipe.
 */
export function pipeLink(pipe: LinePipe, { helloMs = 30_000, callMs = 120_000, closeMs = 5_000 }: PipeLinkOptions = {}): PipeLink {
  let nextId = 1;
  let closed = false;
  let ended = false;
  let heard = 0;
  let helloAnswer: Promise<Hello> | undefined;
  const pending = new Map<number, (reply: Reply | { lost: true }) => void>();
  const feeds = new Map<number, Feed>();

  const finish = () => {
    if (ended) return;
    ended = true;
    for (const settle of pending.values()) settle({ lost: true });
    pending.clear();
    for (const feed of feeds.values()) feed.end(linkFailure("link_lost", "unanswered", "The link to the agent host ended while this stream was open."));
    feeds.clear();
  };

  const broken = () => {
    if (pipe.kill) pipe.kill(); else void pipe.close();
  };

  const reading = (async () => {
    try {
      for await (const line of pipe.lines) {
        heard += 1;
        const frame = parse(line);
        if (frame === undefined) { broken(); break; }
        if (typeof frame.id === "number" && ("result" in frame) !== ("error" in frame)) {
          const settle = pending.get(frame.id);
          pending.delete(frame.id);
          settle?.("error" in frame ? { error: frame.error as { code: number; message: string } } : { result: frame.result as JsonObject });
        } else if (frame.id === undefined && (frame.method === "event" || frame.method === "end") && typeof frame.params === "object" && frame.params !== null) {
          const params = frame.params as { sub: number; event?: Delivered; error?: FapError };
          const feed = feeds.get(params.sub);
          if (frame.method === "event" && params.event !== undefined) feed?.push(params.event);
          else if (frame.method === "end") { feeds.delete(params.sub); feed?.end(params.error); }
        } else {
          broken();
          break;
        }
      }
    } catch {
      // a pipe that breaks while read ends like one that closed
    } finally {
      finish();
    }
  })();

  const send = (frame: CallerFrame) => pipe.write(JSON.stringify(frame));

  /** Writes a request and settles on its reply, the end of the pipe, its deadline or its signal, whichever comes first, even while the write itself is under way. */
  const request = async (frame: LinkRequest, ms: number, signal?: StopSignal, afterWrite?: () => void): Promise<Outcome> => {
    if (ended) return { unsent: true };
    const answer = new Promise<Reply | { lost: true }>((resolve) => pending.set(frame.id, resolve));
    const heardAtSend = heard;
    const written = send(frame).then(() => { afterWrite?.(); return answer; }, () => ({ lost: true }) as const);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<Outcome>((resolve) => { timer = setTimeout(() => resolve({ late: true, stalled: heard === heardAtSend }), ms); });
    const stop = signal === undefined ? [] : [new Promise<Outcome>((resolve) => {
      if (signal.aborted) resolve({ aborted: true });
      else signal.addEventListener("abort", () => resolve({ aborted: true }), { once: true });
    })];
    try {
      const outcome = await Promise.race([written, late, ...stop]);
      if ("late" in outcome || "aborted" in outcome) {
        pending.delete(frame.id);
        if ("late" in outcome && outcome.stalled) broken();
        else if (!ended) void send({ jsonrpc: "2.0", method: "cancel", params: { id: frame.id } }).catch(() => undefined);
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
      if ("late" in reply) broken();
      throw new LinkError(linkFailure("hello_failed", "not_reached", "The agent host did not answer hello."));
    })();
    return helloAnswer;
  };

  const closedError = () => linkFailure("link_closed", "not_reached", "This link to the agent host is closed.");

  const call = async (op: string, params: Json, limits?: { readonly signal?: StopSignal }): Promise<Result> => {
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
    const frame = { op, params: fields, ...(ENV_GIVEN_OPS.has(op) ? { env_given: false } : {}), ...(selector === undefined ? {} : { selector }) } as CallParams;
    const waitMs = typeof fields["wait_ms"] === "number" ? fields["wait_ms"] + 5_000 : 0;
    const reply = await request({ jsonrpc: "2.0", id: nextId++, method: "call", params: frame }, Math.max(callMs, waitMs), limits?.signal);
    const write = RETRY[op] !== "read";
    const mayHaveRun = (why: string) => refused(linkFailure("delivery_unknown", "unanswered", `${why}: read the thread before calling again.`, { prior_effect: true }));
    if ("result" in reply) return reply.result as unknown as Result;
    if ("error" in reply) {
      return reply.error.code === 2
        ? refused(linkFailure("not_dispatched", "not_reached", "The agent host had said goodbye and ran none of this call."))
        : refused(linkFailure("host_error", "unanswered", "The agent host failed this call.", { output: reply.error.message }));
    }
    if ("unsent" in reply) return refused(linkFailure("not_sent", "not_reached", "The link to the agent host had ended before this call was sent."));
    if ("aborted" in reply) return write ? mayHaveRun("The call was stopped after it was sent") : refused(linkFailure("aborted", "unanswered", "The call was stopped after it was sent."));
    if ("late" in reply && !reply.stalled) return write ? mayHaveRun("The agent host did not answer in time") : refused(linkFailure("timeout", "unanswered", "The agent host did not answer in time."));
    return write ? mayHaveRun("The link to the agent host ended before this call was answered") : refused(linkFailure("link_lost", "unanswered", "The link to the agent host ended before this call was answered."));
  };

  /** One subscription as an iterator whose `return()` ends it at once, even while it waits for the next event. */
  const subscribe = ({ signal, thread, from_seq, from_turn, replay, until_idle, all_scope, vocabulary }: SubscribeParams): AsyncIterator<Delivered> => {
    const queue: Delivered[] = [];
    let waiting: ((result: IteratorResult<Delivered>) => void) | undefined;
    let failing: ((error: unknown) => void) | undefined;
    let over: { error?: FapError } | undefined;
    let id: number | undefined;
    let done = false;
    let granted = WINDOW;
    let consumed = 0;

    const stop = () => {
      if (done) return;
      done = true;
      if (id !== undefined) {
        feeds.delete(id);
        if (over === undefined && !ended) void send({ jsonrpc: "2.0", method: "cancel", params: { id } }).catch(() => undefined);
      }
      waiting?.({ done: true, value: undefined });
      waiting = undefined; failing = undefined;
    };
    signal?.addEventListener("abort", stop, { once: true });

    const settleNext = () => {
      if (waiting === undefined) return;
      const value = queue.shift();
      if (value !== undefined) {
        const resolve = waiting;
        waiting = undefined; failing = undefined;
        consumed += 1;
        if (granted - consumed <= TOP_UP_AT && id !== undefined && !ended && !done) {
          const n = WINDOW - (granted - consumed);
          granted += n;
          void send({ jsonrpc: "2.0", method: "credit", params: { sub: id, n } }).catch(() => undefined);
        }
        resolve({ done: false, value });
      } else if (over !== undefined) {
        const fail = failing;
        const resolve = waiting;
        done = true;
        waiting = undefined; failing = undefined;
        if (over.error !== undefined) fail?.(new LinkError(over.error)); else resolve({ done: true, value: undefined });
      }
    };

    const opened = (async () => {
      if (closed) throw new LinkError(closedError());
      await hello();
      if (done) return;
      id = nextId++;
      feeds.set(id, {
        push: (value) => { queue.push(value); settleNext(); },
        end: (error) => { over = error === undefined ? {} : { error }; settleNext(); },
      });
      const sub = id;
      const wire = {
        thread,
        ...(from_seq === undefined ? {} : { from_seq }), ...(from_turn === undefined ? {} : { from_turn }),
        ...(replay === undefined ? {} : { replay }), ...(until_idle === undefined ? {} : { until_idle }),
        ...(vocabulary === undefined ? {} : { vocabulary }), ...(all_scope === undefined ? {} : { all_scope }),
        selector: selectorOf(thread),
      };
      const reply = await request({ jsonrpc: "2.0", id: sub, method: "subscribe", params: wire }, helloMs, undefined,
        () => { void send({ jsonrpc: "2.0", method: "credit", params: { sub, n: WINDOW } }).catch(() => undefined); });
      if (done) return;
      if (!("result" in reply)) {
        over = { error: "error" in reply
          ? linkFailure("host_error", "unanswered", "The agent host failed this stream.", { output: reply.error.message })
          : linkFailure("cursor_unknown", "not_reached", "The stream to the agent host was lost before it started.") };
        feeds.delete(sub);
        settleNext();
      }
    })();
    opened.catch((error: unknown) => { over = { error: error instanceof LinkError ? error.error : linkFailure("hello_failed", "not_reached", String(error)) }; settleNext(); });

    return {
      next() {
        if (done) return Promise.resolve({ done: true, value: undefined });
        return new Promise<IteratorResult<Delivered>>((resolve, reject) => {
          waiting = resolve; failing = reject;
          settleNext();
        });
      },
      return() {
        stop();
        return Promise.resolve({ done: true, value: undefined });
      },
    };
  };

  return {
    ended: reading,
    linesRead: () => heard,

    async hello() {
      if (closed) throw new LinkError(closedError());
      return hello();
    },

    call,

    subscribe(params: SubscribeParams): AsyncIterable<Delivered> {
      return { [Symbol.asyncIterator]: () => subscribe(params) };
    },

    /** Sends `close {}` (bounded by closeMs) and ends the pipe's input; ending the far end, if it stays, is the owner's. */
    async close() {
      if (closed) return;
      closed = true;
      if (!ended && helloAnswer !== undefined) await request({ jsonrpc: "2.0", id: nextId++, method: "close", params: {} }, closeMs);
      await pipe.close().catch(() => undefined);
    },
  };
}

interface Feed {
  push(value: Delivered): void;
  end(error?: FapError): void;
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
