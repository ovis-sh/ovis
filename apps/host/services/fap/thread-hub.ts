import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Delivered, EventVocabulary, FapError, Json, JsonObject, Link, Result, StopSignal, SubscribeParams } from "../../../../packages/fap-link/link.ts";
import { MUTATING_THREAD_OPS } from "./ops.ts";
import { LinkError, linkFailure } from "./pipe-link.ts";
import type { ThreadWriteHold, ThreadWriteLock } from "./session.ts";

/** Structured host-side notices emitted by `ThreadHub` for activity, push alerts, seen tracking, and `/ws` summaries. */
export type FapThreadNotice =
  | {
      readonly kind: "turn_started";
      readonly thread: string;
      readonly turnId: string;
      readonly seq: number;
      readonly at: string;
      readonly model: string;
      /** True when emitted while replaying stored history; host alerts must never fire on replayed notices. */
      readonly replayed: boolean;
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
      /** True when emitted while replaying stored history; host alerts must never fire on replayed notices. */
      readonly replayed: boolean;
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
      /** True when emitted while replaying stored history; host alerts must never fire on replayed notices. */
      readonly replayed: boolean;
    }
  | {
      readonly kind: "request_resolved";
      readonly thread: string;
      readonly turnId: string;
      readonly seq: number;
      readonly at: string;
      readonly requestId: string;
      readonly outcome: string;
      /** True when emitted while replaying stored history; host alerts must never fire on replayed notices. */
      readonly replayed: boolean;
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

export interface PersistedHandoffLock {
  readonly paneId: string;
  readonly generation: number;
}

export interface LiveHandoffPane {
  readonly pane_id: string;
  readonly fap_thread?: string;
  readonly fap_handoff_mode?: string;
}

export interface ThreadHubOptions {
  /** Max events buffered per active thread for mid-stream fan-out joiners (default 4096). */
  readonly maxBufferEvents?: number;
  /** Max unread events queued for one slow subscriber before that subscriber is dropped (default 1024). */
  readonly maxSubscriberQueue?: number;
  /** Optional path to persist takeover write-locks and explicit-release tombstones atomically (`0600`). */
  readonly lockStatePath?: string;
}

export type TakeoverReserveResult =
  | { readonly ok: true; readonly generation: number }
  | { readonly ok: false; readonly paneId?: string; readonly pending?: boolean };

export interface ThreadHub extends Link, ThreadWriteLock {
  /** Number of threads currently mid-turn or awaiting a pending request. */
  activeCount(): number;
  /** Ids of threads currently active (mid-turn or awaiting a pending request). */
  activeThreads(): readonly string[];
  /** Snapshot of a tracked or locked thread's current activity state. */
  threadActivity(threadId: string): FapThreadActivity | undefined;
  /** Subscribe to host-level thread notices (`turn_started`, `turn_ended`, `request`, `request_resolved`, `active_changed`). */
  onNotice(listener: (notice: FapThreadNotice) => void): () => void;
  /** Records that `selector` (e.g. a name or unique prefix) resolves to the canonical immutable thread UUID `canonicalId`. */
  rememberThreadAlias(selector: string, canonicalId: string): void;
  /** Resolves a thread selector to its canonical immutable thread UUID via cached aliases or `thread_read`. */
  resolveCanonicalThreadId(selector: string, limits?: { readonly signal?: StopSignal }): Promise<{ readonly id: string; readonly read?: JsonObject; readonly error?: FapError }>;
  /**
   * Synchronously reserves exclusive takeover ownership for `canonicalThreadId` BEFORE any side effect
   * (`thread_interrupt` or `terminal.run`), immediately blocking concurrent takeovers, co-attaches, and web writes.
   */
  reserveTakeover(canonicalThreadId: string): TakeoverReserveResult;
  /** Interrupts an active thread using a live takeover reservation generation, bypassing the caller's own hold. */
  interruptReservedTakeover(canonicalThreadId: string, generation: number): Promise<Result>;
  /** Binds an active takeover reservation to the `hc` pane id returned by launch and persists it to disk. */
  bindTakeoverPane(canonicalThreadId: string, generation: number, paneId: string): boolean;
  /** Cancels an active takeover reservation (only called when confirmed no pane was launched). */
  cancelTakeoverReservation(canonicalThreadId: string, generation: number): boolean;
  /** Locks `threadId` for exclusive terminal takeover by `paneId`, refusing FAP mutating ops on that thread. */
  lockThreadForPane(threadId: string, paneId: string): void;
  /** Removes a write-lock on `threadId` and records an explicit-release tombstone for its pane. Returns true if a lock was present. */
  unlockThread(threadId: string): boolean;
  /**
   * Removes every write-lock owned by `paneId`. Pass `{ explicit: true }` on user-initiated release to record a tombstone
   * so live-pane reconciliation never re-locks that pane; omit on natural pane exit.
   */
  unlockByPane(paneId: string, options?: { readonly explicit?: boolean }): string[];
  /**
   * Removes a write-lock only when `threadId` is currently locked by `paneId` (recording an explicit-release tombstone).
   * Returns `"released"` if unlocked, `"mismatch"` if either `threadId` or `paneId` is held under a different pair or
   * has a takeover in flight (without modifying any lock), or `"not_found"` if neither is locked.
   */
  unlockMatching(threadId: string, paneId: string): "released" | "mismatch" | "not_found";
  /** Reconciles persisted locks and live `hc` panes bearing `ovis.fap_thread` + `ovis.handoff_mode="takeover"`. */
  reconcileLivePanes(panes: readonly LiveHandoffPane[], newer?: ReadonlySet<string>): { readonly unlocked: string[]; readonly recovered: string[] };
  /** Clears all pane locks when the underlying herdr instance itself is replaced with a new process. */
  clearLocksOnHerdrReplace(): void;
  /** Returns the owning terminal pane id if `threadId` (or its known alias) is write-locked, else undefined. */
  lockedPaneOf(threadId: string): string | undefined;
  /** Returns active lock or in-flight takeover reservation for `threadId` (or its known alias). */
  writeHoldOf(threadId: string): ThreadWriteHold | undefined;
  /** True when `threadId` (or its known alias) is write-locked or has an active takeover reservation. */
  isWriteLocked(threadId: string): boolean;
}

const DEFAULT_BUFFER_EVENTS = 4096;
const DEFAULT_SUBSCRIBER_QUEUE = 1024;
const MAX_RELEASED_PANES = 2048;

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

interface LockStateFile {
  readonly version: 1;
  readonly locks: Record<string, PersistedHandoffLock>;
  readonly releasedPanes: readonly string[];
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(value: unknown, key: string): string | undefined {
  if (!isObject(value)) return undefined;
  const field = value[key];
  return typeof field === "string" && field.trim() !== "" ? field.trim() : undefined;
}

/** Extracts the authoritative immutable thread UUID from a `thread_read` or `thread_create` response. */
export function extractCanonicalThreadId(result: JsonObject, fallback?: string): string | undefined {
  const nested = isObject(result["thread"]) ? result["thread"] : undefined;
  if (nested !== undefined) {
    const id = stringField(nested, "thread") ?? stringField(nested, "id");
    if (id !== undefined) return id;
  }
  return stringField(result, "thread") ?? stringField(result, "id") ?? fallback;
}

function extractThreadName(result: JsonObject): string | undefined {
  const nested = isObject(result["thread"]) ? result["thread"] : undefined;
  return (nested === undefined ? undefined : stringField(nested, "name")) ?? stringField(result, "name");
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

function loadLockState(lockStatePath: string | undefined): {
  locks: Map<string, PersistedHandoffLock>;
  releasedPanes: Set<string>;
  nextGeneration: number;
} {
  const locks = new Map<string, PersistedHandoffLock>();
  const releasedPanes = new Set<string>();
  let maxGen = 0;
  if (lockStatePath === undefined || !existsSync(lockStatePath)) {
    return { locks, releasedPanes, nextGeneration: 1 };
  }
  try {
    const raw = JSON.parse(readFileSync(lockStatePath, "utf8")) as unknown;
    if (!isObject(raw)) return { locks, releasedPanes, nextGeneration: 1 };
    if (isObject(raw["locks"])) {
      for (const [threadId, value] of Object.entries(raw["locks"])) {
        if (threadId.trim() === "" || !isObject(value)) continue;
        const paneId = stringField(value, "paneId");
        const gen = typeof value["generation"] === "number" && Number.isSafeInteger(value["generation"]) && value["generation"] > 0
          ? value["generation"]
          : 1;
        if (paneId === undefined) continue;
        locks.set(threadId, { paneId, generation: gen });
        if (gen > maxGen) maxGen = gen;
      }
    }
    if (Array.isArray(raw["releasedPanes"])) {
      for (const entry of raw["releasedPanes"]) {
        if (typeof entry === "string" && entry.trim() !== "") {
          releasedPanes.add(entry.trim());
        }
      }
    }
  } catch (error) {
    console.warn(`fap-handoff-locks: could not read ${lockStatePath}:`, error instanceof Error ? error.message : String(error));
  }
  return { locks, releasedPanes, nextGeneration: maxGen + 1 };
}

function persistLockState(
  lockStatePath: string | undefined,
  locks: ReadonlyMap<string, PersistedHandoffLock>,
  releasedPanes: ReadonlySet<string>,
): void {
  if (lockStatePath === undefined) return;
  const serializedLocks: Record<string, PersistedHandoffLock> = {};
  for (const [threadId, entry] of locks) {
    serializedLocks[threadId] = { paneId: entry.paneId, generation: entry.generation };
  }
  const tombstones = [...releasedPanes].slice(-MAX_RELEASED_PANES);
  const doc: LockStateFile = {
    version: 1,
    locks: serializedLocks,
    releasedPanes: tombstones,
  };
  const payload = `${JSON.stringify(doc, null, 2)}\n`;
  try {
    mkdirSync(dirname(lockStatePath), { recursive: true });
    const tmp = `${lockStatePath}.${process.pid}.${randomUUID()}.tmp`;
    writeFileSync(tmp, payload, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // Best-effort on filesystems without POSIX chmod support.
    }
    renameSync(tmp, lockStatePath);
  } catch (error) {
    console.warn(`fap-handoff-locks: could not save ${lockStatePath}:`, error instanceof Error ? error.message : String(error));
  }
}

function writesHeldResult(thread: string, hold: ThreadWriteHold): Result {
  const details: JsonObject = hold.paneId !== undefined
    ? { reason: "handed_off_to_pane", pane_id: hold.paneId }
    : { reason: "handed_off_to_pane", pending: true };
  return {
    kind: "error",
    error: {
      code: "writes_held",
      message: hold.paneId !== undefined
        ? `Thread ${thread} is handed off to terminal pane ${hold.paneId}.`
        : `Thread ${thread} has a terminal takeover in progress.`,
      details,
    },
  };
}

/**
 * Lazy upstream `Link.subscribe` multiplexer with canonical-ID atomic takeover locks, restart persistence, and
 * strict replay-vs-live notice separation.
 *
 * Starts nothing on construction (never spawns `link serve` at host boot). Tracks threads only when `thread_create`,
 * `thread_send`, or a client `subscribe` occurs, keeping at most one upstream `vocabulary: 2` subscription per thread.
 * Marks historical replay notices with `replayed: true` so host alerts (push / webhook) never re-fire when opening
 * an old failed thread.
 */
export function createThreadHub(upstream: Link, options: ThreadHubOptions = {}): ThreadHub {
  const maxBufferEvents = options.maxBufferEvents ?? DEFAULT_BUFFER_EVENTS;
  const maxSubscriberQueue = options.maxSubscriberQueue ?? DEFAULT_SUBSCRIBER_QUEUE;
  const lockStatePath = options.lockStatePath;
  const threads = new Map<string, ThreadEntry>();
  const loaded = loadLockState(lockStatePath);
  const locks = loaded.locks;
  const releasedPanes = loaded.releasedPanes;
  let nextGeneration = loaded.nextGeneration;
  const reservations = new Map<string, number>();
  const aliases = new Map<string, string>();
  const listeners = new Set<(notice: FapThreadNotice) => void>();
  let closed = false;

  const saveLocks = (): void => {
    persistLockState(lockStatePath, locks, releasedPanes);
  };

  const rememberAlias = (selector: string, canonicalId: string): void => {
    const cleanSel = selector.trim();
    const cleanCan = canonicalId.trim();
    if (cleanSel === "" || cleanCan === "" || cleanSel === cleanCan) return;
    aliases.set(cleanSel, cleanCan);
    if (aliases.size > 4096) {
      const oldest = aliases.keys().next().value;
      if (oldest !== undefined) aliases.delete(oldest);
    }
  };

  const canonicalKnown = (selector: string): string => {
    const clean = selector.trim();
    if (locks.has(clean) || reservations.has(clean)) return clean;
    return aliases.get(clean) ?? clean;
  };

  const writeHoldFor = (selector: string): ThreadWriteHold | undefined => {
    const canonical = canonicalKnown(selector);
    const lock = locks.get(canonical);
    if (lock !== undefined) return { paneId: lock.paneId };
    if (reservations.has(canonical)) return { pending: true };
    return undefined;
  };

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

  interface ReplayTracker {
    inReplayPhase: boolean;
    cursorSeq: number | undefined;
  }

  const recordAndNotify = (entry: ThreadEntry, event: Delivered, replay: ReplayTracker): void => {
    if (event.kind === "cursor") {
      entry.cursorSeen = true;
      if (entry.initialCursor === undefined) entry.initialCursor = event.seq;
      entry.lastSeq = entry.lastSeq === undefined ? event.seq : Math.max(entry.lastSeq, event.seq);
      replay.cursorSeq = event.seq;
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

    if (event.kind === "replay_complete") {
      replay.inReplayPhase = false;
      syncActive(entry);
      return;
    }

    if (event.kind === "idle") {
      replay.inReplayPhase = false;
      entry.hostTracked = false;
      entry.inTurn = false;
      entry.pendingRequests.clear();
      syncActive(entry);
      return;
    }

    if (replay.cursorSeq !== undefined && replay.cursorSeq > 0 && seq !== undefined && seq > replay.cursorSeq) {
      replay.inReplayPhase = false;
    }
    const replayed = replay.inReplayPhase || (replay.cursorSeq !== undefined && seq !== undefined && seq <= replay.cursorSeq);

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
          replayed,
        });
        if (!replayed) syncActive(entry);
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
          replayed,
        });
        if (!replayed) syncActive(entry);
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
            replayed,
          });
          if (!replayed) syncActive(entry);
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
            replayed,
          });
          if (!replayed) syncActive(entry);
          if (!entry.active && !entry.upstreamUntilIdle) entry.hostTracked = false;
        }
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

    const replayTracker: ReplayTracker = {
      inReplayPhase: seed.replay === true,
      cursorSeq: undefined,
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
          recordAndNotify(entry, event, replayTracker);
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

  const resolveCanonicalThreadId = async (
    selector: string,
    limits?: { readonly signal?: StopSignal },
  ): Promise<{ readonly id: string; readonly read?: JsonObject; readonly error?: FapError }> => {
    const clean = selector.trim();
    if (clean === "") return { id: selector };
    if (locks.has(clean) || reservations.has(clean)) return { id: clean };
    const cached = aliases.get(clean);
    if (cached !== undefined) return { id: cached };
    const res = await upstream.call("thread_read", { thread: clean }, limits);
    if (res.kind === "error") {
      return { id: clean, error: res.error };
    }
    const canonical = extractCanonicalThreadId(res, clean) ?? clean;
    rememberAlias(clean, canonical);
    const name = extractThreadName(res);
    if (name !== undefined) rememberAlias(name, canonical);
    return { id: canonical, read: res };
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
      const canonical = canonicalKnown(threadId);
      const entry = threads.get(canonical) ?? threads.get(threadId);
      const lockedPaneId = locks.get(canonical)?.paneId;
      if (entry === undefined && lockedPaneId === undefined) return undefined;
      return {
        thread: canonical,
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

    rememberThreadAlias: rememberAlias,

    resolveCanonicalThreadId,

    reserveTakeover(canonicalThreadId: string): TakeoverReserveResult {
      const id = canonicalKnown(canonicalThreadId);
      const existingLock = locks.get(id);
      if (existingLock !== undefined) {
        return { ok: false, paneId: existingLock.paneId };
      }
      if (reservations.has(id)) {
        return { ok: false, pending: true };
      }
      const generation = nextGeneration++;
      reservations.set(id, generation);
      return { ok: true, generation };
    },

    async interruptReservedTakeover(canonicalThreadId: string, generation: number): Promise<Result> {
      if (closed) {
        return { kind: "error", error: linkFailure("link_closed", "not_reached", "This link to the agent host is closed.") };
      }
      const id = canonicalKnown(canonicalThreadId);
      if (reservations.get(id) !== generation) {
        return {
          kind: "error",
          error: {
            code: "writes_held",
            message: `Takeover reservation for thread ${id} is no longer active.`,
            details: { reason: "reservation_lost" },
          },
        };
      }
      return upstream.call("thread_interrupt", { thread: id });
    },

    bindTakeoverPane(canonicalThreadId: string, generation: number, paneId: string): boolean {
      const id = canonicalKnown(canonicalThreadId);
      if (reservations.get(id) !== generation) return false;
      reservations.delete(id);
      releasedPanes.delete(paneId);
      locks.set(id, { paneId, generation });
      saveLocks();
      return true;
    },

    cancelTakeoverReservation(canonicalThreadId: string, generation: number): boolean {
      const id = canonicalKnown(canonicalThreadId);
      if (reservations.get(id) !== generation) return false;
      reservations.delete(id);
      return true;
    },

    lockThreadForPane(threadId: string, paneId: string): void {
      const id = canonicalKnown(threadId);
      reservations.delete(id);
      releasedPanes.delete(paneId);
      locks.set(id, { paneId, generation: nextGeneration++ });
      saveLocks();
    },

    unlockThread(threadId: string): boolean {
      const id = canonicalKnown(threadId);
      const existing = locks.get(id);
      if (existing === undefined) return false;
      locks.delete(id);
      releasedPanes.add(existing.paneId);
      saveLocks();
      return true;
    },

    unlockByPane(paneId: string, unlockOptions?: { readonly explicit?: boolean }): string[] {
      const unlocked: string[] = [];
      for (const [threadId, entry] of locks) {
        if (entry.paneId === paneId) {
          locks.delete(threadId);
          unlocked.push(threadId);
        }
      }
      let tombstoneChanged = false;
      if (unlockOptions?.explicit === true) {
        if (!releasedPanes.has(paneId)) {
          releasedPanes.add(paneId);
          tombstoneChanged = true;
        }
      } else {
        tombstoneChanged = releasedPanes.delete(paneId);
      }
      if (unlocked.length > 0 || tombstoneChanged) saveLocks();
      return unlocked;
    },

    unlockMatching(threadId: string, paneId: string): "released" | "mismatch" | "not_found" {
      const id = canonicalKnown(threadId);
      if (reservations.has(id)) return "mismatch";
      const owner = locks.get(id);
      if (owner !== undefined) {
        if (owner.paneId !== paneId) return "mismatch";
        locks.delete(id);
        releasedPanes.add(paneId);
        saveLocks();
        return "released";
      }
      for (const entry of locks.values()) {
        if (entry.paneId === paneId) return "mismatch";
      }
      return "not_found";
    },

    reconcileLivePanes(panes: readonly LiveHandoffPane[], newer: ReadonlySet<string> = new Set()): { readonly unlocked: string[]; readonly recovered: string[] } {
      const present = new Set(panes.map((pane) => pane.pane_id));
      const unlocked: string[] = [];
      const recovered: string[] = [];
      let changed = false;

      for (const [threadId, entry] of [...locks]) {
        if (!present.has(entry.paneId) && !newer.has(entry.paneId)) {
          locks.delete(threadId);
          unlocked.push(threadId);
          changed = true;
        }
      }
      for (const paneId of [...releasedPanes]) {
        if (!present.has(paneId) && !newer.has(paneId)) {
          releasedPanes.delete(paneId);
          changed = true;
        }
      }
      for (const pane of panes) {
        if (pane.fap_handoff_mode !== "takeover") continue;
        const threadId = pane.fap_thread?.trim();
        if (threadId === undefined || threadId === "") continue;
        if (releasedPanes.has(pane.pane_id)) continue;
        const canonical = canonicalKnown(threadId);
        if (locks.has(canonical) || reservations.has(canonical)) continue;
        locks.set(canonical, { paneId: pane.pane_id, generation: nextGeneration++ });
        recovered.push(canonical);
        changed = true;
      }

      if (changed) saveLocks();
      return { unlocked, recovered };
    },

    clearLocksOnHerdrReplace(): void {
      if (locks.size === 0 && reservations.size === 0 && releasedPanes.size === 0) return;
      locks.clear();
      reservations.clear();
      releasedPanes.clear();
      saveLocks();
    },

    lockedPaneOf(threadId: string): string | undefined {
      return locks.get(canonicalKnown(threadId))?.paneId;
    },

    writeHoldOf: writeHoldFor,

    isWriteLocked(threadId: string): boolean {
      const id = canonicalKnown(threadId);
      return locks.has(id) || reservations.has(id);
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
        if (thread !== undefined && (locks.size > 0 || reservations.size > 0)) {
          let hold = writeHoldFor(thread);
          if (hold === undefined) {
            const resolved = await resolveCanonicalThreadId(thread, limits);
            if (resolved.error !== undefined && (resolved.error.code === "ambiguous_target" || resolved.error.code === "device_unavailable")) {
              return { kind: "error", error: resolved.error };
            }
            hold = writeHoldFor(resolved.id);
          }
          if (hold !== undefined) {
            return writesHeldResult(thread, hold);
          }
        }
      }
      const result = await upstream.call(op, params, limits);
      if (result.kind === "ok" && !closed) {
        if (op === "thread_create") {
          const thread = extractCanonicalThreadId(result);
          const name = extractThreadName(result);
          if (thread !== undefined) {
            if (name !== undefined) rememberAlias(name, thread);
            trackFromHost(thread, createdTurnId(result));
          }
        } else if (op === "thread_send") {
          const submitted = stringField(params, "thread");
          const thread = extractCanonicalThreadId(result, submitted);
          if (thread !== undefined) {
            if (submitted !== undefined) rememberAlias(submitted, thread);
            trackFromHost(thread, stringField(result, "turn_id"));
          }
        } else if (op === "thread_read") {
          const submitted = stringField(params, "thread");
          const canonical = extractCanonicalThreadId(result, submitted);
          const name = extractThreadName(result);
          if (canonical !== undefined) {
            if (submitted !== undefined) rememberAlias(submitted, canonical);
            if (name !== undefined) rememberAlias(name, canonical);
            const lockedPane = locks.get(canonical)?.paneId;
            if (lockedPane !== undefined) {
              return { ...result, handed_off_to_pane: lockedPane };
            }
          }
        } else if (op === "thread_list" && Array.isArray(result["threads"])) {
          for (const item of result["threads"]) {
            if (!isObject(item)) continue;
            const id = stringField(item, "thread") ?? stringField(item, "id");
            const name = stringField(item, "name");
            if (id !== undefined && name !== undefined) rememberAlias(name, id);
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
          const entry = getOrCreateEntry(canonicalKnown(params.thread));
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
