import type { Delivered, EventVocabulary, Json, JsonObject, Link, Result, StopSignal, SubscribeParams } from "../../../../packages/fap-link/link.ts";
import { MUTATING_THREAD_OPS } from "./ops.ts";
import { LinkError, linkFailure } from "./pipe-link.ts";
import type { ThreadWriteLock } from "./session.ts";

/** Structured host-side notices emitted by `ThreadHub` for activity, push alerts, seen tracking, and `/ws` summaries. */
export type FapThreadNotice =
  | {
      readonly kind: "turn_started";
      readonly thread: string;
      readonly turnId: string;
      readonly seq: number;
      readonly at: string;
      readonly model: string;
    }
  | {
      readonly kind: "turn_ended";
      readonly thread: string;
      readonly turnId: string;
      readonly seq: number;
      readonly at: string;
      readonly status: string;
      readonly response: string;
      readonly error?: string;
    }
  | {
      readonly kind: "request";
      readonly thread: string;
      readonly turnId: string;
      readonly seq: number;
      readonly at: string;
      readonly requestId: string;
      readonly requestKind: string;
      readonly approvalKind?: string;
      readonly title: string;
      readonly description?: string;
      readonly blocking: boolean;
    }
  | {
      readonly kind: "request_resolved";
      readonly thread: string;
      readonly turnId: string;
      readonly seq: number;
      readonly at: string;
      readonly requestId: string;
      readonly outcome: string;
    }
  | {
      readonly kind: "active_changed";
      readonly activeCount: number;
      readonly activeThreads: readonly string[];
    };

export interface FapThreadActivity {
  readonly thread: string;
  readonly active: boolean;
  readonly turnId?: string;
  readonly pendingRequestIds: readonly string[];
  readonly lastSeq?: number;
  readonly lockedPaneId?: string;
}

export interface ThreadHubOptions {
  /** Max events buffered per active thread for mid-stream fan-out joiners (default 4096). */
  readonly maxBufferEvents?: number;
  /** Max unread events queued for one slow subscriber before that subscriber is dropped (default 1024). */
  readonly maxSubscriberQueue?: number;
}

export interface ThreadHub extends Link, ThreadWriteLock {
  /** Number of threads currently mid-turn or awaiting a pending request. */
  activeCount(): number;
  /** Ids of threads currently active (mid-turn or awaiting a pending request). */
  activeThreads(): readonly string[];
  /** Snapshot of a tracked or locked thread's current activity state. */
  threadActivity(threadId: string): FapThreadActivity | undefined;
  /** Subscribe to host-level thread notices (`turn_started`, `turn_ended`, `request`, `request_resolved`, `active_changed`). */
  onNotice(listener: (notice: FapThreadNotice) => void): () => void;
  /** Locks `threadId` for exclusive terminal takeover by `paneId`, refusing FAP mutating ops on that thread. */
  lockThreadForPane(threadId: string, paneId: string): void;
  /** Removes a write-lock on `threadId`. Returns true if a lock was present. */
  unlockThread(threadId: string): boolean;
  /** Removes every write-lock owned by `paneId` (for example when the pane exits). Returns unlocked thread ids. */
  unlockByPane(paneId: string): string[];
  /** Returns the owning terminal pane id if `threadId` is write-locked, else undefined. */
  lockedPaneOf(threadId: string): string | undefined;
  /** True when `threadId` is write-locked for terminal takeover. */
  isWriteLocked(threadId: string): boolean;
}

const DEFAULT_BUFFER_EVENTS = 4096;
const DEFAULT_SUBSCRIBER_QUEUE = 1024;

interface Subscriber {
  readonly vocabulary: EventVocabulary;
  readonly untilIdle: boolean;
  readonly queue: Delivered[];
  wake: (() => void) | undefined;
  done: boolean;
  error: unknown;
  hasError: boolean;
}

interface ThreadEntry {
  readonly thread: string;
  readonly subscribers: Set<Subscriber>;
  readonly buffer: Delivered[];
  readonly pendingRequests: Set<string>;
  upstream: Promise<void> | undefined;
  upstreamStop: AbortController | undefined;
  upstreamUntilIdle: boolean;
  hostTracked: boolean;
  inTurn: boolean;
  active: boolean;
  turnId: string | undefined;
  cursorSeen: boolean;
  initialCursor: number | undefined;
  lastSeq: number | undefined;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(value: unknown, key: string): string | undefined {
  if (!isObject(value)) return undefined;
  const field = value[key];
  return typeof field === "string" && field !== "" ? field : undefined;
}

function createdTurnId(result: JsonObject): string | undefined {
  const direct = stringField(result, "turn_id");
  if (direct !== undefined) return direct;
  const prompt = result["prompt"];
  return isObject(prompt) ? stringField(prompt, "turn_id") : undefined;
}

function matchesVocabulary(event: Delivered, vocabulary: EventVocabulary): boolean {
  if (vocabulary === 2) return true;
  return !("v" in event && event.v === 2);
}

function eventSeq(event: Delivered): number | undefined {
  return "seq" in event && typeof event.seq === "number" ? event.seq : undefined;
}

/**
 * Lazy upstream `Link.subscribe` multiplexer.
 *
 * Starts nothing on construction (never spawns `link serve` at host boot). Tracks threads only when `thread_create`,
 * `thread_send`, or a client `subscribe` occurs, keeping at most one upstream `vocabulary: 2` subscription per thread.
 * Uses `until_idle: true` when only host tracking or `until_idle: true` subscribers are attached so upstream ends on
 * idle; uses `until_idle: false` while any live subscriber (`until_idle !== true`) is attached and tears down upstream
 * immediately once the last live subscriber disconnects on an idle thread so `Bridge`'s quiet timer retires `link serve`.
 */
export function createThreadHub(upstream: Link, options: ThreadHubOptions = {}): ThreadHub {
  const maxBufferEvents = options.maxBufferEvents ?? DEFAULT_BUFFER_EVENTS;
  const maxSubscriberQueue = options.maxSubscriberQueue ?? DEFAULT_SUBSCRIBER_QUEUE;
  const threads = new Map<string, ThreadEntry>();
  const locks = new Map<string, string>();
  const listeners = new Set<(notice: FapThreadNotice) => void>();
  let closed = false;

  const emit = (notice: FapThreadNotice): void => {
    for (const listener of listeners) {
      try {
        listener(notice);
      } catch {
        // An observer error must not interrupt event fan-out to other observers or subscribers.
      }
    }
  };

  const activeThreadIds = (): string[] => {
    const ids: string[] = [];
    for (const entry of threads.values()) {
      if (entry.active) ids.push(entry.thread);
    }
    return ids;
  };

  const syncActive = (entry: ThreadEntry): void => {
    const next = entry.inTurn || entry.pendingRequests.size > 0;
    if (next === entry.active) return;
    entry.active = next;
    const ids = activeThreadIds();
    emit({ kind: "active_changed", activeCount: ids.length, activeThreads: ids });
  };

  const pushToSubscriber = (sub: Subscriber, event: Delivered): void => {
    if (sub.done || sub.hasError || !matchesVocabulary(event, sub.vocabulary)) return;
    if (sub.queue.length >= maxSubscriberQueue) {
      sub.hasError = true;
      sub.error = new LinkError({
        code: "device_unavailable",
        message: "This stream fell too far behind the thread's event rate.",
        details: { reason: "slow_consumer" },
      });
      sub.done = true;
      sub.wake?.();
      return;
    }
    sub.queue.push(event);
    sub.wake?.();
  };

  const getOrCreateEntry = (thread: string): ThreadEntry => {
    let entry = threads.get(thread);
    if (entry !== undefined) return entry;
    entry = {
      thread,
      subscribers: new Set(),
      buffer: [],
      pendingRequests: new Set(),
      upstream: undefined,
      upstreamStop: undefined,
      upstreamUntilIdle: true,
      hostTracked: false,
      inTurn: false,
      active: false,
      turnId: undefined,
      cursorSeen: false,
      initialCursor: undefined,
      lastSeq: undefined,
    };
    threads.set(thread, entry);
    return entry;
  };

  const recordAndNotify = (entry: ThreadEntry, event: Delivered): void => {
    if (event.kind === "cursor") {
      entry.cursorSeen = true;
      if (entry.initialCursor === undefined) entry.initialCursor = event.seq;
      entry.lastSeq = entry.lastSeq === undefined ? event.seq : Math.max(entry.lastSeq, event.seq);
      return;
    }
    const seq = eventSeq(event);
    if (seq !== undefined) {
      entry.lastSeq = entry.lastSeq === undefined ? seq : Math.max(entry.lastSeq, seq);
    }
    if (entry.buffer.length < maxBufferEvents) {
      entry.buffer.push(event);
    } else if (maxBufferEvents > 0) {
      entry.buffer.shift();
      entry.buffer.push(event);
    }

    switch (event.kind) {
      case "turn_started": {
        if ("v" in event) return;
        entry.inTurn = true;
        entry.turnId = event.turn_id;
        emit({
          kind: "turn_started",
          thread: entry.thread,
          turnId: event.turn_id,
          seq: event.seq,
          at: event.at,
          model: event.model,
        });
        syncActive(entry);
        return;
      }
      case "turn_ended": {
        if ("v" in event) return;
        entry.inTurn = false;
        emit({
          kind: "turn_ended",
          thread: entry.thread,
          turnId: event.turn_id,
          seq: event.seq,
          at: event.at,
          status: event.status,
          response: event.response,
          ...(event.error === undefined ? {} : { error: event.error }),
        });
        syncActive(entry);
        if (!entry.active && !entry.upstreamUntilIdle) entry.hostTracked = false;
        return;
      }
      case "request": {
        if ("v" in event && event.v === 2 && "request_id" in event && typeof event.request_id === "string") {
          entry.pendingRequests.add(event.request_id);
          emit({
            kind: "request",
            thread: entry.thread,
            turnId: event.turn_id,
            seq: event.seq,
            at: event.at,
            requestId: event.request_id,
            requestKind: typeof event.request_kind === "string" ? event.request_kind : "unknown",
            ...(typeof event.approval_kind === "string" ? { approvalKind: event.approval_kind } : {}),
            title: typeof event.title === "string" ? event.title : "",
            ...(typeof event.description === "string" ? { description: event.description } : {}),
            blocking: Boolean(event.blocking),
          });
          syncActive(entry);
        }
        return;
      }
      case "request_resolved": {
        if ("v" in event && event.v === 2 && "request_id" in event && typeof event.request_id === "string") {
          entry.pendingRequests.delete(event.request_id);
          emit({
            kind: "request_resolved",
            thread: entry.thread,
            turnId: event.turn_id,
            seq: event.seq,
            at: event.at,
            requestId: event.request_id,
            outcome: typeof event.outcome === "string" ? event.outcome : "answered",
          });
          syncActive(entry);
          if (!entry.active && !entry.upstreamUntilIdle) entry.hostTracked = false;
        }
        return;
      }
      case "idle": {
        entry.hostTracked = false;
        entry.inTurn = false;
        entry.pendingRequests.clear();
        syncActive(entry);
        return;
      }
    }
  };

  const hasLiveSubscribers = (entry: ThreadEntry): boolean => {
    for (const sub of entry.subscribers) {
      if (!sub.untilIdle) return true;
    }
    return false;
  };

  const ensureUpstream = (
    entry: ThreadEntry,
    seed: Omit<SubscribeParams, "thread" | "signal" | "until_idle" | "vocabulary"> = {},
    suppressInitialCursor = false,
  ): void => {
    if (closed || entry.upstream !== undefined) return;
    const stop = new AbortController();
    const untilIdle = !hasLiveSubscribers(entry);
    entry.upstreamStop = stop;
    entry.upstreamUntilIdle = untilIdle;
    const subParams: SubscribeParams = {
      thread: entry.thread,
      until_idle: untilIdle,
      vocabulary: 2,
      signal: stop.signal,
      ...(seed.from_seq === undefined ? {} : { from_seq: seed.from_seq }),
      ...(seed.from_turn === undefined ? {} : { from_turn: seed.from_turn }),
      ...(seed.replay === undefined ? {} : { replay: seed.replay }),
      ...(seed.all_scope === undefined ? {} : { all_scope: seed.all_scope }),
    };

    const run = (async () => {
      const iterator = upstream.subscribe(subParams)[Symbol.asyncIterator]();
      let streamError: unknown;
      let hasStreamError = false;
      let reopenAsLive = false;
      let skipCursor = suppressInitialCursor;
      try {
        while (!stop.signal.aborted && !closed) {
          const next = await iterator.next();
          if (next.done || stop.signal.aborted || closed) break;
          const event = next.value;
          recordAndNotify(entry, event);
          if (skipCursor && event.kind === "cursor") {
            skipCursor = false;
            continue;
          }
          skipCursor = false;
          for (const sub of [...entry.subscribers]) {
            pushToSubscriber(sub, event);
            if (sub.done && sub.hasError) entry.subscribers.delete(sub);
          }
          if (event.kind === "idle") {
            for (const sub of [...entry.subscribers]) {
              if (sub.untilIdle) {
                sub.done = true;
                sub.wake?.();
                entry.subscribers.delete(sub);
              }
            }
            if (!hasLiveSubscribers(entry)) {
              // Reached idle with no live subscriber remaining: release upstream immediately.
              break;
            }
            if (entry.upstreamUntilIdle) {
              // Upstream was opened with `until_idle: true` before a live subscriber joined: seamlessly reopen live.
              reopenAsLive = true;
              break;
            }
          } else if (!entry.upstreamUntilIdle && !entry.active && !entry.hostTracked && entry.subscribers.size === 0) {
            // All subscribers disconnected from a live stream and the active turn has ended: release upstream.
            break;
          }
        }
        if (!reopenAsLive && entry.upstreamUntilIdle && !stop.signal.aborted && !closed && hasLiveSubscribers(entry)) {
          reopenAsLive = true;
        }
      } catch (error) {
        if (!stop.signal.aborted && !closed) {
          streamError = error;
          hasStreamError = true;
        }
      } finally {
        try {
          await iterator.return?.();
        } catch {
          // Ignore teardown errors from an already-broken upstream stream.
        }
        entry.upstream = undefined;
        entry.upstreamStop = undefined;
        entry.hostTracked = false;
        if (entry.inTurn || entry.pendingRequests.size > 0) {
          entry.inTurn = false;
          entry.pendingRequests.clear();
          syncActive(entry);
        }
        if (reopenAsLive && !closed && !hasStreamError && hasLiveSubscribers(entry)) {
          ensureUpstream(entry, entry.lastSeq === undefined ? {} : { from_seq: entry.lastSeq + 1 }, true);
        } else {
          for (const sub of entry.subscribers) {
            if (hasStreamError && !sub.hasError) {
              sub.hasError = true;
              sub.error = streamError;
            }
            sub.done = true;
            sub.wake?.();
          }
          entry.subscribers.clear();
          if (threads.get(entry.thread) === entry) {
            threads.delete(entry.thread);
          }
        }
      }
    })();

    entry.upstream = run;
  };

  const trackFromHost = (thread: string, fromTurn?: string): void => {
    if (closed) return;
    const entry = getOrCreateEntry(thread);
    entry.hostTracked = true;
    ensureUpstream(entry, fromTurn === undefined ? {} : { from_turn: fromTurn });
  };

  return {
    activeCount() {
      let count = 0;
      for (const entry of threads.values()) {
        if (entry.active) count += 1;
      }
      return count;
    },

    activeThreads: activeThreadIds,

    threadActivity(threadId: string): FapThreadActivity | undefined {
      const entry = threads.get(threadId);
      const lockedPaneId = locks.get(threadId);
      if (entry === undefined && lockedPaneId === undefined) return undefined;
      return {
        thread: threadId,
        active: entry?.active ?? false,
        ...(entry?.turnId === undefined ? {} : { turnId: entry.turnId }),
        pendingRequestIds: entry === undefined ? [] : [...entry.pendingRequests],
        ...(entry?.lastSeq === undefined ? {} : { lastSeq: entry.lastSeq }),
        ...(lockedPaneId === undefined ? {} : { lockedPaneId }),
      };
    },

    onNotice(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    lockThreadForPane(threadId: string, paneId: string): void {
      locks.set(threadId, paneId);
    },

    unlockThread(threadId: string): boolean {
      return locks.delete(threadId);
    },

    unlockByPane(paneId: string): string[] {
      const unlocked: string[] = [];
      for (const [threadId, owner] of locks) {
        if (owner === paneId) {
          locks.delete(threadId);
          unlocked.push(threadId);
        }
      }
      return unlocked;
    },

    lockedPaneOf(threadId: string): string | undefined {
      return locks.get(threadId);
    },

    isWriteLocked(threadId: string): boolean {
      return locks.has(threadId);
    },

    async hello() {
      if (closed) throw new LinkError(linkFailure("link_closed", "not_reached", "This link to the agent host is closed."));
      return upstream.hello();
    },

    async call(op: string, params: Json, limits?: { readonly signal?: StopSignal }): Promise<Result> {
      if (closed) {
        return { kind: "error", error: linkFailure("link_closed", "not_reached", "This link to the agent host is closed.") };
      }
      if (MUTATING_THREAD_OPS.has(op)) {
        const thread = stringField(params, "thread");
        if (thread !== undefined) {
          const paneId = locks.get(thread);
          if (paneId !== undefined) {
            return {
              kind: "error",
              error: {
                code: "writes_held",
                message: `Thread ${thread} is handed off to terminal pane ${paneId}.`,
                details: { reason: "handed_off_to_pane", pane_id: paneId },
              },
            };
          }
        }
      }
      const result = await upstream.call(op, params, limits);
      if (result.kind === "ok" && !closed) {
        if (op === "thread_create") {
          const thread = stringField(result, "thread");
          if (thread !== undefined) trackFromHost(thread, createdTurnId(result));
        } else if (op === "thread_send") {
          const thread = stringField(result, "thread") ?? stringField(params, "thread");
          if (thread !== undefined) trackFromHost(thread, stringField(result, "turn_id"));
        } else if (op === "thread_read") {
          const thread = stringField(params, "thread") ?? stringField(result, "thread");
          const lockedPane = thread !== undefined ? locks.get(thread) : undefined;
          if (lockedPane !== undefined) {
            return { ...result, handed_off_to_pane: lockedPane };
          }
        }
      }
      return result;
    },

    subscribe(params: SubscribeParams): AsyncIterable<Delivered> {
      return {
        [Symbol.asyncIterator]() {
          if (params.signal?.aborted) {
            return {
              next: async () => ({ done: true, value: undefined }),
              return: async () => ({ done: true, value: undefined }),
            };
          }
          if (closed) {
            return {
              next: async () => {
                throw new LinkError(linkFailure("link_closed", "not_reached", "This link to the agent host is closed."));
              },
              return: async () => ({ done: true, value: undefined }),
            };
          }
          const entry = getOrCreateEntry(params.thread);
          const sub: Subscriber = {
            vocabulary: params.vocabulary ?? 2,
            untilIdle: params.until_idle === true,
            queue: [],
            wake: undefined,
            done: false,
            error: undefined,
            hasError: false,
          };

          const alreadyOpen = entry.upstream !== undefined;
          entry.subscribers.add(sub);
          if (alreadyOpen) {
            if (params.replay === true) {
              if (entry.initialCursor !== undefined) {
                pushToSubscriber(sub, { kind: "cursor", seq: entry.initialCursor });
              }
              for (const buffered of entry.buffer) pushToSubscriber(sub, buffered);
            } else if (params.from_seq !== undefined) {
              if (entry.initialCursor !== undefined) {
                pushToSubscriber(sub, { kind: "cursor", seq: entry.initialCursor });
              }
              for (const buffered of entry.buffer) {
                const seq = eventSeq(buffered);
                if (seq === undefined || seq >= params.from_seq) pushToSubscriber(sub, buffered);
              }
            } else if (entry.cursorSeen) {
              pushToSubscriber(sub, { kind: "cursor", seq: entry.lastSeq ?? entry.initialCursor ?? 0 });
            }
          } else {
            const seed: Omit<SubscribeParams, "thread" | "signal" | "until_idle" | "vocabulary"> = {
              ...(params.from_seq === undefined ? {} : { from_seq: params.from_seq }),
              ...(params.from_turn === undefined ? {} : { from_turn: params.from_turn }),
              ...(params.replay === undefined ? {} : { replay: params.replay }),
              ...(params.all_scope === undefined ? {} : { all_scope: params.all_scope }),
            };
            ensureUpstream(entry, seed);
          }

          let released = false;
          const release = () => {
            if (released) return;
            released = true;
            params.signal?.removeEventListener("abort", onAbort);
            sub.done = true;
            sub.wake?.();
            entry.subscribers.delete(sub);
            if (entry.subscribers.size === 0 && !entry.hostTracked && !entry.active) {
              entry.upstreamStop?.abort();
            }
          };

          function onAbort() {
            release();
          }
          params.signal?.addEventListener("abort", onAbort, { once: true });

          return {
            async next(): Promise<IteratorResult<Delivered>> {
              while (true) {
                if (sub.queue.length > 0) {
                  return { done: false, value: sub.queue.shift() as Delivered };
                }
                if (sub.hasError) {
                  const err = sub.error;
                  sub.hasError = false;
                  sub.done = true;
                  release();
                  throw err;
                }
                if (sub.done) {
                  release();
                  return { done: true, value: undefined };
                }
                await new Promise<void>((resolve) => {
                  sub.wake = resolve;
                });
                sub.wake = undefined;
              }
            },
            async return(): Promise<IteratorResult<Delivered>> {
              const upstreamRun = entry.upstream;
              release();
              // If aborting upstream because this was the last subscriber on an idle stream, wait for upstream release.
              if (entry.subscribers.size === 0 && !entry.hostTracked && !entry.active && upstreamRun !== undefined) {
                await upstreamRun;
              }
              return { done: true, value: undefined };
            },
          };
        },
      };
    },

    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      const pending: Promise<void>[] = [];
      for (const entry of [...threads.values()]) {
        entry.hostTracked = false;
        if (entry.upstream !== undefined) pending.push(entry.upstream);
        entry.upstreamStop?.abort();
        for (const sub of entry.subscribers) {
          sub.done = true;
          sub.wake?.();
        }
        entry.subscribers.clear();
      }
      await Promise.allSettled(pending);
      threads.clear();
      await upstream.close();
    },
  };
}
