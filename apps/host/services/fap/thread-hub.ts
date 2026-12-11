import { randomUUID } from "node:crypto";
import type { Delivered, EventVocabulary, FapError, Json, JsonObject, Link, Result, StopSignal, SubscribeParams } from "../../../../packages/fap-link/link.ts";
import {
  defaultVerifyDirectorySync,
  isHandoffLockMode,
  loadLockState,
  persistLockState,
  tombstoneKey,
  type HandoffLockMode,
  type PersistedHandoffLock,
  type ReleasedHandoffTombstone,
  type RuntimeHandoffLock,
} from "./lock-store.ts";
import { MUTATING_THREAD_OPS, RETRY } from "./ops.ts";
import { LinkError, linkFailure } from "./pipe-link.ts";
import type { ThreadWriteHold, ThreadWriteLock } from "./session.ts";

export type { HandoffLockMode, PersistedHandoffLock, ReleasedHandoffTombstone };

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
  readonly handoffPaneId?: string;
  readonly handoffMode?: HandoffLockMode;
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
  /** Optional path to persist handoff locks and explicit-release tombstones atomically (`0600`). */
  readonly lockStatePath?: string;
  /**
   * When `true` (default whenever `lockStatePath` is provided), all lock-sensitive writes, handoffs, and releases
   * are refused fail-closed until `reconcileLivePanes` completes the initial live-pane baseline.
   */
  readonly requireBaseline?: boolean;
  /** Current herdr core lifetime identity provider used to scope locks and tombstones. */
  readonly herdrIdentity?: () => string | null;
  /** Optional platform override for testing POSIX parent-directory fsync behavior. */
  readonly platform?: NodeJS.Platform;
  /** Optional parent-directory fsync hook (defaults to `privateStateFs` open/fsync/close). */
  readonly verifyDirectorySync?: (directory: string) => void;
}

export interface ThreadReadScope {
  readonly cwd?: string;
  readonly harness?: string;
  readonly all_scope?: boolean;
}

export type HandoffReserveResult =
  | { readonly ok: true; readonly generation: number }
  | {
      readonly ok: false;
      readonly paneId?: string;
      readonly pending?: boolean;
      readonly mode?: HandoffLockMode;
      readonly reason?: "lock_store_corrupt" | "baseline_not_ready" | "core_identity_unavailable";
    };

export type TakeoverReserveResult = HandoffReserveResult;

export interface HandoffHold extends ThreadWriteHold {
  readonly mode: HandoffLockMode;
}

export type UnlockMatchingResult =
  | "released"
  | "mismatch"
  | "not_found"
  | "lock_store_corrupt"
  | "baseline_not_ready"
  | "core_identity_unavailable"
  | "persist_failed";

export type CheckMatchingLockResult =
  | "match"
  | "mismatch"
  | "not_found"
  | "lock_store_corrupt"
  | "baseline_not_ready"
  | "core_identity_unavailable";

export interface ThreadHub extends Link, ThreadWriteLock {
  /** Number of threads currently mid-turn or awaiting a pending request. */
  activeCount(): number;
  /** Ids of threads currently active (mid-turn or awaiting a pending request). */
  activeThreads(): readonly string[];
  /** Snapshot of a tracked or locked thread's current activity state. */
  threadActivity(threadId: string): FapThreadActivity | undefined;
  /** Subscribe to host-level thread notices (`turn_started`, `turn_ended`, `request`, `request_resolved`, `active_changed`). */
  onNotice(listener: (notice: FapThreadNotice) => void): () => void;
  /** True once the initial live-pane baseline has reconciled cleanly (and lock store is not corrupt). */
  isBaselineReady(): boolean;
  /** True when the lock state file on disk was unreadable, non-regular, or corrupt (refuses all writes fail-closed). */
  isLockStoreCorrupt(): boolean;
  /** Monotonic counter incremented on every handoff pane bind; captured before snapshots to guard against stale reconciliation. */
  currentBindEpoch(): number;
  /** Resolves a thread selector fresh against the live FAP server via `thread_read` (refuses fail-closed if no authoritative id is returned). */
  resolveCanonicalThreadId(
    selector: string,
    limitsOrScope?: { readonly signal?: StopSignal } | ThreadReadScope,
    limits?: { readonly signal?: StopSignal },
  ): Promise<{ readonly id?: string; readonly read?: JsonObject; readonly error?: FapError }>;
  /**
   * Synchronously reserves handoff ownership (`takeover` or `co-attach`) for `canonicalThreadId` BEFORE any side effect
   * (`thread_interrupt` or `terminal.run`), immediately preventing concurrent takeovers or conflicting co-attaches.
   */
  reserveHandoff(canonicalThreadId: string, mode: HandoffLockMode): HandoffReserveResult;
  /** Convenience wrapper for `reserveHandoff(canonicalThreadId, "takeover")`. */
  reserveTakeover(canonicalThreadId: string): TakeoverReserveResult;
  /** Interrupts an active thread using a live takeover reservation generation, bypassing the caller's own hold. */
  interruptReservedTakeover(canonicalThreadId: string, generation: number): Promise<Result>;
  /** Binds an active handoff reservation to the `hc` pane id returned by launch and persists it to disk. */
  bindHandoffPane(canonicalThreadId: string, generation: number, paneId: string): boolean;
  /** Convenience wrapper for `bindHandoffPane`. */
  bindTakeoverPane(canonicalThreadId: string, generation: number, paneId: string): boolean;
  /** Cancels an active handoff reservation (only called when confirmed no pane was launched). */
  cancelHandoffReservation(canonicalThreadId: string, generation: number): boolean;
  /** Convenience wrapper for `cancelHandoffReservation`. */
  cancelTakeoverReservation(canonicalThreadId: string, generation: number): boolean;
  /** Locks `threadId` for terminal handoff by `paneId` (`mode` defaults to `"takeover"`). */
  lockThreadForPane(threadId: string, paneId: string, mode?: HandoffLockMode): boolean;
  /** Removes a handoff lock on `threadId` and persists an explicit-release tombstone for `(herdrIdentity, threadId, paneId)`. */
  unlockThread(threadId: string): boolean;
  /**
   * Removes every handoff lock owned by `paneId`. Pass `{ explicit: true }` on user-initiated release to record
   * tombstones so live-pane reconciliation never re-locks that `(herdrIdentity, threadId, paneId)`; omit on natural pane exit.
   */
  unlockByPane(paneId: string, options?: { readonly explicit?: boolean }): string[];
  /** Checks whether `(threadId, paneId)` matches an active lock without mutating lock state. */
  checkMatchingLock(threadId: string, paneId: string): CheckMatchingLockResult;
  /**
   * Removes a handoff lock only when `threadId` is currently held by `paneId` under the current core identity,
   * persisting an explicit-release tombstone. Rolls back and returns `"persist_failed"` if saving fails.
   */
  unlockMatching(threadId: string, paneId: string): UnlockMatchingResult;
  /**
   * Reconciles persisted locks, tombstones, and live `hc` panes bearing `ovis.fap_thread` +
   * `ovis.handoff_mode` (`"takeover"` or `"co-attach"`), scoped by `herdrIdentity` and `snapshotStartEpoch`.
   */
  reconcileLivePanes(
    panes: readonly LiveHandoffPane[],
    newer?: ReadonlySet<string>,
    herdrIdentity?: string | null,
    snapshotStartEpoch?: number,
  ): { readonly unlocked: string[]; readonly recovered: string[] };
  /** Clears all pane locks and tombstones when the underlying herdr instance itself is replaced with a new process. */
  clearLocksOnHerdrReplace(nextIdentity?: string | null): void;
  /** Returns the owning terminal pane id if `threadId` is write-locked (`takeover`), else undefined. */
  lockedPaneOf(threadId: string): string | undefined;
  /** Returns active write-lock or in-flight takeover reservation for `threadId` (blocks web FAP writes). */
  writeHoldOf(threadId: string): ThreadWriteHold | undefined;
  /** Returns active ownership hold (`takeover` OR `co-attach`) for `threadId` (blocks conflicting handoffs). */
  handoffHoldOf(threadId: string): HandoffHold | undefined;
  /** True when `threadId` is write-locked (`takeover`) or has an active takeover reservation. */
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
  streamStartedFromBeginning: boolean;
  bufferEvicted: boolean;
  bufferCoverageStartSeq: number | undefined;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(value: unknown, key: string): string | undefined {
  if (!isObject(value)) return undefined;
  const field = value[key];
  return typeof field === "string" && field.trim() !== "" ? field.trim() : undefined;
}

function normalizeIdentity(identity: string | null | undefined): string | null {
  const trimmed = identity?.trim();
  return trimmed && trimmed !== "" ? trimmed : null;
}

/**
 * Extracts the authoritative immutable thread UUID from a `thread_read` or `thread_create` response.
 * Never falls back to a mutable caller selector.
 */
export function extractCanonicalThreadId(result: JsonObject): string | undefined {
  const nested = isObject(result["thread"]) ? result["thread"] : undefined;
  if (nested !== undefined) {
    const id = stringField(nested, "thread") ?? stringField(nested, "id");
    if (id !== undefined) return id;
  }
  return stringField(result, "thread") ?? stringField(result, "id");
}

function extractScopeFromParams(params: Json): ThreadReadScope {
  if (!isObject(params)) return {};
  const cwd = stringField(params, "cwd");
  const harness = stringField(params, "harness");
  const allScope = typeof params["all_scope"] === "boolean" ? params["all_scope"] : undefined;
  return {
    ...(cwd === undefined ? {} : { cwd }),
    ...(harness === undefined ? {} : { harness }),
    ...(allScope === undefined ? {} : { all_scope: allScope }),
  };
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

function corruptStoreResult(): Result {
  return {
    kind: "error",
    error: {
      code: "device_unavailable",
      message: "FAP handoff lock store is corrupt; writes are refused.",
      details: { reason: "lock_store_corrupt" },
    },
  };
}

function baselineNotReadyResult(): Result {
  return {
    kind: "error",
    error: {
      code: "device_unavailable",
      message: "FAP handoff lock baseline is not ready yet; writes are refused.",
      details: { reason: "baseline_not_ready" },
    },
  };
}

function coreIdentityUnavailableResult(): Result {
  return {
    kind: "error",
    error: {
      code: "device_unavailable",
      message: "herdr core identity is unavailable; FAP writes and handoffs are refused.",
      details: { reason: "core_identity_unavailable" },
    },
  };
}

/**
 * Lazy upstream `Link.subscribe` multiplexer with fail-closed baseline/corrupt lock handling, canonical-ID fresh
 * resolution + param rewriting, `(herdrIdentity, threadId, paneId)` scoped takeover/co-attach ownership and tombstones,
 * and strict replay-vs-live notice separation.
 */
export function createThreadHub(upstream: Link, options: ThreadHubOptions = {}): ThreadHub {
  const maxBufferEvents = options.maxBufferEvents ?? DEFAULT_BUFFER_EVENTS;
  const maxSubscriberQueue = options.maxSubscriberQueue ?? DEFAULT_SUBSCRIBER_QUEUE;
  const lockStatePath = options.lockStatePath;
  const requireBaseline = options.requireBaseline ?? (lockStatePath !== undefined);
  const requiresRealIdentity = options.herdrIdentity !== undefined || lockStatePath !== undefined;
  const ephemeralIdentity = requiresRealIdentity ? null : `ephemeral:${randomUUID()}`;
  const platform = options.platform ?? process.platform;
  const verifyDirectorySync = options.verifyDirectorySync ?? defaultVerifyDirectorySync;
  const threads = new Map<string, ThreadEntry>();
  const loaded = loadLockState(lockStatePath);
  const locks = new Map<string, RuntimeHandoffLock>(loaded.locks);
  const tombstones = loaded.tombstones;
  const lockStoreCorrupt = loaded.corrupt;
  let baselineReady = !requireBaseline && !lockStoreCorrupt;
  let activeHerdrIdentity: string | null = requiresRealIdentity
    ? normalizeIdentity(options.herdrIdentity?.())
    : ephemeralIdentity;
  let nextGeneration = loaded.nextGeneration;
  let bindEpoch = 0;
  const reservations = new Map<string, { readonly generation: number; readonly mode: HandoffLockMode }>();
  const listeners = new Set<(notice: FapThreadNotice) => void>();
  let closed = false;

  const currentIdentity = (): string | null => {
    if (options.herdrIdentity !== undefined) {
      activeHerdrIdentity = normalizeIdentity(options.herdrIdentity());
      return activeHerdrIdentity;
    }
    return activeHerdrIdentity;
  };

  const saveLocks = (): boolean => {
    if (lockStoreCorrupt) return false;
    return persistLockState(lockStatePath, locks, tombstones, platform, verifyDirectorySync).ok;
  };

  const handoffHoldForCanonical = (canonicalId: string): HandoffHold | undefined => {
    const clean = canonicalId.trim();
    const lock = locks.get(clean);
    if (lock !== undefined) return { paneId: lock.paneId, mode: lock.mode };
    const res = reservations.get(clean);
    if (res !== undefined) return { pending: true, mode: res.mode };
    return undefined;
  };

  const writeHoldForCanonical = (canonicalId: string): ThreadWriteHold | undefined => {
    const hold = handoffHoldForCanonical(canonicalId);
    if (hold === undefined || hold.mode !== "takeover") return undefined;
    return hold.paneId !== undefined ? { paneId: hold.paneId } : { pending: true };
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
      streamStartedFromBeginning: false,
      bufferEvicted: false,
      bufferCoverageStartSeq: undefined,
    };
    threads.set(thread, entry);
    return entry;
  };

  interface ReplayTracker {
    replayComplete: boolean;
    cursorSeq: number | undefined;
  }

  const recordAndNotify = (entry: ThreadEntry, event: Delivered, replay: ReplayTracker): void => {
    if (event.kind === "cursor") {
      entry.cursorSeen = true;
      if (entry.initialCursor === undefined) entry.initialCursor = event.seq;
      if (entry.bufferCoverageStartSeq === undefined) {
        entry.bufferCoverageStartSeq = entry.streamStartedFromBeginning ? 0 : event.seq + 1;
      }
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
      const evicted = entry.buffer.shift();
      entry.bufferEvicted = true;
      const evictedSeq = evicted === undefined ? undefined : eventSeq(evicted);
      if (evictedSeq !== undefined) {
        entry.bufferCoverageStartSeq = Math.max(entry.bufferCoverageStartSeq ?? 0, evictedSeq + 1);
      } else {
        entry.bufferCoverageStartSeq = undefined;
      }
      entry.buffer.push(event);
    } else {
      entry.bufferEvicted = true;
      entry.bufferCoverageStartSeq = undefined;
    }

    if (event.kind === "replay_complete") {
      replay.replayComplete = true;
      syncActive(entry);
      return;
    }

    if (event.kind === "idle") {
      replay.replayComplete = true;
      entry.hostTracked = false;
      entry.inTurn = false;
      entry.pendingRequests.clear();
      syncActive(entry);
      return;
    }

    // Any event received before `replay_complete` on a replay/resumed subscription is unconditionally `replayed: true`.
    const replayed = !replay.replayComplete || (replay.cursorSeq !== undefined && seq !== undefined && seq <= replay.cursorSeq);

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
    upstreamOptions: { readonly suppressInitialCursor?: boolean; readonly expectReplay?: boolean } = {},
  ): void => {
    if (closed || entry.upstream !== undefined) return;
    if (!entry.cursorSeen && entry.buffer.length === 0) {
      entry.streamStartedFromBeginning = seed.replay === true || (seed.from_seq !== undefined && seed.from_seq <= 1);
      entry.bufferEvicted = false;
      entry.bufferCoverageStartSeq = seed.replay === true ? 0 : seed.from_seq;
    }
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

    const expectReplay = upstreamOptions.expectReplay
      ?? (seed.replay === true || seed.from_seq !== undefined || seed.from_turn !== undefined);
    const replayTracker: ReplayTracker = {
      replayComplete: !expectReplay,
      cursorSeq: undefined,
    };

    const run = (async () => {
      const iterator = upstream.subscribe(subParams)[Symbol.asyncIterator]();
      let streamError: unknown;
      let hasStreamError = false;
      let reopenAsLive = false;
      let skipCursor = upstreamOptions.suppressInitialCursor === true;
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
              break;
            }
            if (entry.upstreamUntilIdle) {
              reopenAsLive = true;
              break;
            }
          } else if (!entry.upstreamUntilIdle && !entry.active && !entry.hostTracked && entry.subscribers.size === 0) {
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
          ensureUpstream(
            entry,
            entry.lastSeq === undefined ? {} : { from_seq: entry.lastSeq + 1 },
            { suppressInitialCursor: true, expectReplay: false },
          );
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
    ensureUpstream(entry, fromTurn === undefined ? {} : { from_turn: fromTurn }, { expectReplay: false });
  };

  /**
   * Always resolves fresh via `thread_read` against the live FAP server, preserving caller scope
   * (`cwd`, `harness`, `all_scope`). Refuses fail-closed if `thread_read` returns no authoritative canonical id.
   */
  const resolveCanonicalThreadId = async (
    selector: string,
    limitsOrScope?: { readonly signal?: StopSignal } | ThreadReadScope,
    explicitLimits?: { readonly signal?: StopSignal },
  ): Promise<{ readonly id?: string; readonly read?: JsonObject; readonly error?: FapError }> => {
    const clean = selector.trim();
    if (clean === "") {
      return { error: { code: "invalid_arguments", message: "thread must be a non-empty string" } };
    }
    let scope: ThreadReadScope = {};
    let limits = explicitLimits;
    if (limitsOrScope !== undefined) {
      if ("signal" in limitsOrScope && limits === undefined) {
        limits = limitsOrScope;
      } else {
        scope = limitsOrScope as ThreadReadScope;
      }
    }
    const readParams: JsonObject = {
      thread: clean,
      ...(scope.cwd === undefined ? {} : { cwd: scope.cwd }),
      ...(scope.harness === undefined ? {} : { harness: scope.harness }),
      ...(scope.all_scope === undefined ? {} : { all_scope: scope.all_scope }),
    };
    const res = await upstream.call("thread_read", readParams, limits);
    if (res.kind === "error") {
      return { error: res.error };
    }
    const canonical = extractCanonicalThreadId(res);
    if (canonical === undefined) {
      return {
        error: {
          code: "device_unavailable",
          message: "thread_read did not return an authoritative canonical thread id.",
          details: { reason: "canonical_id_missing" },
        },
      };
    }
    return { id: canonical, read: res };
  };

  const reserveHandoff = (canonicalThreadId: string, mode: HandoffLockMode): HandoffReserveResult => {
    if (lockStoreCorrupt) return { ok: false, reason: "lock_store_corrupt" };
    if (!baselineReady) return { ok: false, reason: "baseline_not_ready" };
    if (currentIdentity() === null) return { ok: false, reason: "core_identity_unavailable" };
    const id = canonicalThreadId.trim();
    const existingLock = locks.get(id);
    if (existingLock !== undefined) {
      return { ok: false, paneId: existingLock.paneId, mode: existingLock.mode };
    }
    const existingRes = reservations.get(id);
    if (existingRes !== undefined) {
      return { ok: false, pending: true, mode: existingRes.mode };
    }
    const generation = nextGeneration++;
    reservations.set(id, { generation, mode });
    return { ok: true, generation };
  };

  const bindHandoffPane = (canonicalThreadId: string, generation: number, paneId: string): boolean => {
    if (lockStoreCorrupt) return false;
    const id = canonicalThreadId.trim();
    const res = reservations.get(id);
    if (res === undefined || res.generation !== generation) return false;
    const identity = currentIdentity();
    if (identity === null) return false;
    bindEpoch += 1;
    reservations.delete(id);
    tombstones.delete(tombstoneKey(identity, id, paneId));
    locks.set(id, { herdrIdentity: identity, paneId, mode: res.mode, generation, boundAtEpoch: bindEpoch });
    // Even if persisting to disk fails, keep the in-memory lock active fail-closed and return `false` so callers report error.
    return saveLocks();
  };

  const cancelHandoffReservation = (canonicalThreadId: string, generation: number): boolean => {
    const id = canonicalThreadId.trim();
    const res = reservations.get(id);
    if (res === undefined || res.generation !== generation) return false;
    reservations.delete(id);
    return true;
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
      const id = threadId.trim();
      const entry = threads.get(id);
      const lock = locks.get(id);
      if (entry === undefined && lock === undefined) return undefined;
      return {
        thread: id,
        active: entry?.active ?? false,
        ...(entry?.turnId === undefined ? {} : { turnId: entry.turnId }),
        pendingRequestIds: entry === undefined ? [] : [...entry.pendingRequests],
        ...(entry?.lastSeq === undefined ? {} : { lastSeq: entry.lastSeq }),
        ...(lock?.mode === "takeover" ? { lockedPaneId: lock.paneId } : {}),
        ...(lock === undefined ? {} : { handoffPaneId: lock.paneId, handoffMode: lock.mode }),
      };
    },

    onNotice(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    isBaselineReady: () => baselineReady && (!requiresRealIdentity || currentIdentity() !== null),
    isLockStoreCorrupt: () => lockStoreCorrupt,
    currentBindEpoch: () => bindEpoch,

    resolveCanonicalThreadId,

    reserveHandoff,
    reserveTakeover: (canonicalThreadId: string) => reserveHandoff(canonicalThreadId, "takeover"),

    async interruptReservedTakeover(canonicalThreadId: string, generation: number): Promise<Result> {
      if (closed) {
        return { kind: "error", error: linkFailure("link_closed", "not_reached", "This link to the agent host is closed.") };
      }
      const id = canonicalThreadId.trim();
      const res = reservations.get(id);
      if (res === undefined || res.generation !== generation || res.mode !== "takeover") {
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

    bindHandoffPane,
    bindTakeoverPane: bindHandoffPane,

    cancelHandoffReservation,
    cancelTakeoverReservation: cancelHandoffReservation,

    lockThreadForPane(threadId: string, paneId: string, mode: HandoffLockMode = "takeover"): boolean {
      if (lockStoreCorrupt) return false;
      const identity = currentIdentity();
      if (identity === null) return false;
      const id = threadId.trim();
      bindEpoch += 1;
      reservations.delete(id);
      tombstones.delete(tombstoneKey(identity, id, paneId));
      locks.set(id, { herdrIdentity: identity, paneId, mode, generation: nextGeneration++, boundAtEpoch: bindEpoch });
      return saveLocks();
    },

    unlockThread(threadId: string): boolean {
      if (lockStoreCorrupt || !baselineReady) return false;
      if (currentIdentity() === null) return false;
      const id = threadId.trim();
      const existing = locks.get(id);
      if (existing === undefined) return false;
      const key = tombstoneKey(existing.herdrIdentity, id, existing.paneId);
      const hadTombstone = tombstones.has(key);
      locks.delete(id);
      tombstones.set(key, { herdrIdentity: existing.herdrIdentity, threadId: id, paneId: existing.paneId });
      if (!saveLocks()) {
        locks.set(id, existing);
        if (!hadTombstone) tombstones.delete(key);
        return false;
      }
      return true;
    },

    unlockByPane(paneId: string, unlockOptions?: { readonly explicit?: boolean }): string[] {
      if (lockStoreCorrupt) return [];
      const identity = currentIdentity();
      if (identity === null) return [];
      const unlocked: { threadId: string; entry: RuntimeHandoffLock }[] = [];
      for (const [threadId, entry] of locks) {
        if (entry.paneId === paneId && entry.herdrIdentity === identity) {
          unlocked.push({ threadId, entry });
        }
      }
      const addedTombstones: string[] = [];
      const removedTombstones: [string, ReleasedHandoffTombstone][] = [];
      for (const { threadId, entry } of unlocked) {
        locks.delete(threadId);
        if (unlockOptions?.explicit === true) {
          const key = tombstoneKey(entry.herdrIdentity, threadId, entry.paneId);
          if (!tombstones.has(key)) {
            tombstones.set(key, { herdrIdentity: entry.herdrIdentity, threadId, paneId: entry.paneId });
            addedTombstones.push(key);
          }
        }
      }
      if (unlockOptions?.explicit !== true) {
        for (const [key, t] of [...tombstones]) {
          if (t.herdrIdentity === identity && t.paneId === paneId) {
            tombstones.delete(key);
            removedTombstones.push([key, t]);
          }
        }
      }
      if (unlocked.length > 0 || addedTombstones.length > 0 || removedTombstones.length > 0) {
        if (!saveLocks() && unlockOptions?.explicit === true) {
          for (const { threadId, entry } of unlocked) locks.set(threadId, entry);
          for (const key of addedTombstones) tombstones.delete(key);
          return [];
        }
      }
      return unlocked.map((item) => item.threadId);
    },

    checkMatchingLock(threadId: string, paneId: string): CheckMatchingLockResult {
      if (lockStoreCorrupt) return "lock_store_corrupt";
      if (!baselineReady) return "baseline_not_ready";
      const identity = currentIdentity();
      if (identity === null) return "core_identity_unavailable";
      const id = threadId.trim();
      if (reservations.has(id)) return "mismatch";
      const owner = locks.get(id);
      if (owner !== undefined) {
        return owner.paneId === paneId && owner.herdrIdentity === identity ? "match" : "mismatch";
      }
      for (const entry of locks.values()) {
        if (entry.paneId === paneId && entry.herdrIdentity === identity) return "mismatch";
      }
      return "not_found";
    },

    unlockMatching(threadId: string, paneId: string): UnlockMatchingResult {
      if (lockStoreCorrupt) return "lock_store_corrupt";
      if (!baselineReady) return "baseline_not_ready";
      const identity = currentIdentity();
      if (identity === null) return "core_identity_unavailable";
      const id = threadId.trim();
      if (reservations.has(id)) return "mismatch";
      const owner = locks.get(id);
      if (owner !== undefined) {
        if (owner.paneId !== paneId || owner.herdrIdentity !== identity) return "mismatch";
        const key = tombstoneKey(identity, id, paneId);
        const hadTombstone = tombstones.has(key);
        locks.delete(id);
        tombstones.set(key, { herdrIdentity: identity, threadId: id, paneId });
        if (!saveLocks()) {
          locks.set(id, owner);
          if (!hadTombstone) tombstones.delete(key);
          return "persist_failed";
        }
        return "released";
      }
      for (const entry of locks.values()) {
        if (entry.paneId === paneId && entry.herdrIdentity === identity) return "mismatch";
      }
      return "not_found";
    },

    reconcileLivePanes(
      panes: readonly LiveHandoffPane[],
      newer: ReadonlySet<string> = new Set(),
      herdrIdentity?: string | null,
      snapshotStartEpoch?: number,
    ): { readonly unlocked: string[]; readonly recovered: string[] } {
      if (herdrIdentity !== undefined) {
        activeHerdrIdentity = normalizeIdentity(herdrIdentity);
      } else {
        currentIdentity();
      }
      if (lockStoreCorrupt) {
        return { unlocked: [], recovered: [] };
      }
      const identity = activeHerdrIdentity;
      if (identity === null) {
        // Core identity unavailable: fail closed, never map to "default", and never drop persisted locks.
        return { unlocked: [], recovered: [] };
      }

      const liveByPane = new Map(panes.map((pane) => [pane.pane_id, pane]));
      const unlocked: string[] = [];
      const recovered: string[] = [];
      let changed = false;

      for (const [threadId, entry] of [...locks]) {
        if (entry.herdrIdentity !== identity) {
          locks.delete(threadId);
          unlocked.push(threadId);
          changed = true;
          continue;
        }
        // Snapshot-vs-bind epoch guard: never drop a lock bound AFTER this snapshot began.
        if (snapshotStartEpoch !== undefined && entry.boundAtEpoch !== undefined && entry.boundAtEpoch > snapshotStartEpoch) {
          continue;
        }
        if (newer.has(entry.paneId)) {
          continue;
        }
        const live = liveByPane.get(entry.paneId);
        // Keep persisted lock ONLY if the live hc pane still matches BOTH threadId AND mode!
        if (live === undefined || live.fap_thread?.trim() !== threadId || live.fap_handoff_mode !== entry.mode) {
          locks.delete(threadId);
          unlocked.push(threadId);
          changed = true;
        }
      }
      for (const [key, entry] of [...tombstones]) {
        if (entry.herdrIdentity !== identity || (!liveByPane.has(entry.paneId) && !newer.has(entry.paneId))) {
          tombstones.delete(key);
          changed = true;
        }
      }
      for (const pane of panes) {
        if (!isHandoffLockMode(pane.fap_handoff_mode)) continue;
        const threadId = pane.fap_thread?.trim();
        if (threadId === undefined || threadId === "") continue;
        if (tombstones.has(tombstoneKey(identity, threadId, pane.pane_id))) continue;
        if (locks.has(threadId) || reservations.has(threadId)) continue;
        bindEpoch += 1;
        locks.set(threadId, { herdrIdentity: identity, paneId: pane.pane_id, mode: pane.fap_handoff_mode, generation: nextGeneration++, boundAtEpoch: bindEpoch });
        recovered.push(threadId);
        changed = true;
      }

      baselineReady = true;
      if (changed) saveLocks();
      return { unlocked, recovered };
    },

    clearLocksOnHerdrReplace(nextIdentity?: string | null): void {
      if (nextIdentity !== undefined) {
        activeHerdrIdentity = normalizeIdentity(nextIdentity);
      } else if (requiresRealIdentity) {
        activeHerdrIdentity = normalizeIdentity(options.herdrIdentity?.());
      }
      if (requireBaseline) baselineReady = false;
      if (locks.size === 0 && reservations.size === 0 && tombstones.size === 0) return;
      locks.clear();
      reservations.clear();
      tombstones.clear();
      saveLocks();
    },

    lockedPaneOf(threadId: string): string | undefined {
      const lock = locks.get(threadId.trim());
      return lock?.mode === "takeover" ? lock.paneId : undefined;
    },

    writeHoldOf: writeHoldForCanonical,
    handoffHoldOf: handoffHoldForCanonical,

    isWriteLocked(threadId: string): boolean {
      return writeHoldForCanonical(threadId) !== undefined;
    },

    async hello() {
      if (closed) throw new LinkError(linkFailure("link_closed", "not_reached", "This link to the agent host is closed."));
      return upstream.hello();
    },

    async call(op: string, params: Json, limits?: { readonly signal?: StopSignal }): Promise<Result> {
      if (closed) {
        return { kind: "error", error: linkFailure("link_closed", "not_reached", "This link to the agent host is closed.") };
      }
      let outboundParams: Json = params;
      let resolvedCanonical: string | undefined;

      const isMutating = MUTATING_THREAD_OPS.has(op) || op === "thread_create" || RETRY[op] === "write";
      if (isMutating) {
        if (lockStoreCorrupt) return corruptStoreResult();
        if (!baselineReady) return baselineNotReadyResult();
        if (requiresRealIdentity && currentIdentity() === null) return coreIdentityUnavailableResult();
      }

      if (MUTATING_THREAD_OPS.has(op)) {
        const submitted = stringField(params, "thread");
        if (submitted !== undefined) {
          const scope = extractScopeFromParams(params);
          const resolved = await resolveCanonicalThreadId(submitted, scope, limits);
          if (resolved.error !== undefined || resolved.id === undefined) {
            return {
              kind: "error",
              error: resolved.error ?? {
                code: "device_unavailable",
                message: "thread_read did not return an authoritative canonical thread id.",
                details: { reason: "canonical_id_missing" },
              },
            };
          }
          resolvedCanonical = resolved.id;
          const hold = writeHoldForCanonical(resolvedCanonical);
          if (hold !== undefined) {
            return writesHeldResult(resolvedCanonical, hold);
          }
          // Rewrite the outbound call params to the exact canonical UUID that was checked.
          if (isObject(params)) {
            outboundParams = { ...params, thread: resolvedCanonical };
          }
        }
      }

      const result = await upstream.call(op, outboundParams, limits);
      if (result.kind === "ok" && !closed) {
        if (op === "thread_create") {
          const thread = extractCanonicalThreadId(result);
          if (thread !== undefined) {
            trackFromHost(thread, createdTurnId(result));
          }
        } else if (op === "thread_send") {
          const thread = extractCanonicalThreadId(result) ?? resolvedCanonical;
          if (thread !== undefined) {
            trackFromHost(thread, stringField(result, "turn_id"));
          }
        } else if (op === "thread_read") {
          const canonical = extractCanonicalThreadId(result);
          if (canonical !== undefined) {
            const lock = locks.get(canonical);
            if (lock?.mode === "takeover") {
              return { ...result, handed_off_to_pane: lock.paneId };
            }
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
          const entry = getOrCreateEntry(params.thread.trim());
          const vocabulary = params.vocabulary ?? 2;
          const alreadyOpen = entry.upstream !== undefined;

          // If a late subscriber asks for history earlier than what the shared in-memory buffer covers,
          // open a dedicated upstream replay stream instead of silently skipping the gap.
          const hasFullHistory = (entry.streamStartedFromBeginning || entry.initialCursor === 0) && !entry.bufferEvicted;
          const needsDedicatedReplay = alreadyOpen && (
            params.from_turn !== undefined
            || (params.replay === true && !hasFullHistory)
            || (params.from_seq !== undefined && (entry.bufferCoverageStartSeq === undefined || params.from_seq < entry.bufferCoverageStartSeq))
          );

          if (needsDedicatedReplay) {
            const dedicated = upstream.subscribe(params)[Symbol.asyncIterator]();
            return {
              async next(): Promise<IteratorResult<Delivered>> {
                while (true) {
                  if (closed) {
                    throw new LinkError(linkFailure("link_closed", "not_reached", "This link to the agent host is closed."));
                  }
                  const step = await dedicated.next();
                  if (step.done) return { done: true, value: undefined };
                  if (!matchesVocabulary(step.value, vocabulary)) continue;
                  return { done: false, value: step.value };
                }
              },
              async return(): Promise<IteratorResult<Delivered>> {
                try {
                  await dedicated.return?.();
                } catch {
                  // Ignore teardown errors from an already-broken upstream stream.
                }
                return { done: true, value: undefined };
              },
            };
          }

          const sub: Subscriber = {
            vocabulary,
            untilIdle: params.until_idle === true,
            queue: [],
            wake: undefined,
            done: false,
            error: undefined,
            hasError: false,
          };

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
            const expectReplay = params.replay === true || params.from_seq !== undefined || params.from_turn !== undefined;
            ensureUpstream(entry, seed, { expectReplay });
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
