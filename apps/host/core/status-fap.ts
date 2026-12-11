import { join } from "node:path";
import type { Link } from "../../../packages/fap-link/link.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import type { SeenFinish } from "../../../packages/protocol/seen.ts";
import type { startStatusCollector } from "../herdr-host/collector.ts";
import { sessionSnapshot } from "../herdr/client.ts";
import { hostBridge } from "../services/fap/bridge.ts";
import { createThreadHub, type FapThreadNotice, type ThreadHub } from "../services/fap/thread-hub.ts";
import type { PushService } from "../services/notify/push-payload.ts";

/** Target namespace for FAP thread push and seen notifications (`fap:<threadId>`). */
export const FAP_TARGET_PREFIX = "fap:";

/** Seen-store epoch for FAP thread finishes (outlives herdr restarts). */
export const FAP_SEEN_EPOCH = "fap";

/** Persisted takeover write-lock and explicit-release tombstone filename under `stateDir`. */
export const FAP_HANDOFF_LOCKS_FILE = "fap-handoff-locks.json";

export function fapTarget(threadId: string): string {
  return `${FAP_TARGET_PREFIX}${threadId}`;
}

export function isFapTarget(paneId: string): boolean {
  return paneId.startsWith(FAP_TARGET_PREFIX);
}

interface ThreadMeta {
  title: string;
  agentKind?: "permission" | "input";
  pendingRequests: Set<string>;
  lastSeq: number;
  lastNotifiedSeq: number;
}

export type ReconcilableFapPane = Pick<HerdrPane, "pane_id" | "fap_owner_only" | "fap_thread" | "fap_handoff_mode">;

export interface FapStatusBridge {
  lookupPane(target: string): { title: string; agent_kind?: string };
  seen(finish: Pick<SeenFinish, "pc" | "pane">): void;
  paneGone(paneId: string): string[];
  reconcilePanes(panes: readonly ReconcilableFapPane[], newer: ReadonlySet<string>): string[];
  clearPanes(): string[];
  resetForHerdrReplace(): void;
  markOwnerOnlyPane(paneId: string): void;
  isKnownOwnerOnlyPane(paneId: string): boolean;
  isOwnerOnlyPane(paneId: string): Promise<boolean>;
  stop(): void;
}

/**
 * Bridges `ThreadHub` host notices into `desktop-activity`, `PushService`, and `SeenStore` under the
 * `fap:<threadId>` target namespace, and reconciles terminal takeover write-locks against live `hc` panes.
 *
 * Historical replay notices (`notice.replayed === true`) and previously seen sequences (`notice.seq <= lastNotifiedSeq`)
 * silently seed metadata without invoking `PushService` or webhooks, so opening an old failed thread never re-fires alerts.
 */
export function createFapStatusBridge({ hub, push, onActivityChanged, logPushError, onPanesSynced }: {
  hub: ThreadHub;
  push: Pick<PushService, "assume" | "onStatus" | "onFailed">;
  onActivityChanged: () => void;
  logPushError: (error: unknown) => void;
  onPanesSynced?: (panes: readonly ReconcilableFapPane[]) => void;
}): FapStatusBridge {
  const threads = new Map<string, ThreadMeta>();
  const seenPanes = new Set<string>();
  const ownerOnlyPanes = new Set<string>();
  const markedOwnerOnlyPanes = new Set<string>();
  const observedPanes = new Set<string>();

  const syncOwnerOnly = (panes: readonly Pick<ReconcilableFapPane, "pane_id" | "fap_owner_only">[]): void => {
    ownerOnlyPanes.clear();
    observedPanes.clear();
    for (const pane of panes) {
      observedPanes.add(pane.pane_id);
      if (pane.fap_owner_only === true) ownerOnlyPanes.add(pane.pane_id);
    }
  };

  const metaOf = (threadId: string): ThreadMeta => {
    const target = fapTarget(threadId);
    let meta = threads.get(target);
    if (meta === undefined) {
      meta = { title: threadId, pendingRequests: new Set(), lastSeq: 0, lastNotifiedSeq: 0 };
      threads.set(target, meta);
    }
    return meta;
  };

  const shouldNotify = (meta: ThreadMeta, seq: number, replayed: boolean): boolean => {
    meta.lastSeq = Math.max(meta.lastSeq, seq);
    if (replayed) {
      meta.lastNotifiedSeq = Math.max(meta.lastNotifiedSeq, seq);
      return false;
    }
    if (seq <= meta.lastNotifiedSeq) return false;
    meta.lastNotifiedSeq = seq;
    return true;
  };

  const handleNotice = (notice: FapThreadNotice): void => {
    switch (notice.kind) {
      case "active_changed":
        onActivityChanged();
        return;

      case "turn_started": {
        const target = fapTarget(notice.thread);
        const meta = metaOf(notice.thread);
        if (meta.title === notice.thread && notice.model !== "") {
          meta.title = `${notice.thread} (${notice.model})`;
        }
        delete meta.agentKind;
        if (!shouldNotify(meta, notice.seq, notice.replayed)) return;
        push.assume(target, "idle");
        push.onStatus(target, "working", "local", "working").catch(logPushError);
        return;
      }

      case "request": {
        const target = fapTarget(notice.thread);
        const meta = metaOf(notice.thread);
        const title = notice.title.trim();
        if (title !== "") meta.title = title;
        meta.agentKind = notice.requestKind === "approval" || notice.approvalKind !== undefined ? "permission" : "input";
        meta.pendingRequests.add(notice.requestId);
        if (!shouldNotify(meta, notice.seq, notice.replayed)) return;
        push.assume(target, "working");
        push.onStatus(target, "blocked", "local", "blocked").catch(logPushError);
        return;
      }

      case "request_resolved": {
        const target = fapTarget(notice.thread);
        const meta = metaOf(notice.thread);
        meta.pendingRequests.delete(notice.requestId);
        if (meta.pendingRequests.size === 0) {
          delete meta.agentKind;
        }
        if (!shouldNotify(meta, notice.seq, notice.replayed)) return;
        if (meta.pendingRequests.size === 0) {
          const next = hub.threadActivity(notice.thread)?.active === true ? "working" : "idle";
          push.onStatus(target, next, "local", next).catch(logPushError);
        }
        return;
      }

      case "turn_ended": {
        const target = fapTarget(notice.thread);
        const meta = metaOf(notice.thread);
        meta.pendingRequests.clear();
        delete meta.agentKind;
        if (!shouldNotify(meta, notice.seq, notice.replayed)) return;
        const failed = notice.status === "failed" || notice.status === "error" || notice.status === "lost" || (notice.error !== undefined && notice.error !== "");
        const cancelled = notice.status === "canceled" || notice.status === "cancelled" || notice.status === "interrupted" || notice.status === "aborted";
        if (failed) {
          push.assume(target, "working");
          push.onStatus(target, "idle", "local", "idle").catch(logPushError);
          push.onFailed(target, "local").catch(logPushError);
        } else if (cancelled) {
          push.onStatus(target, "idle", "local", "idle").catch(logPushError);
        } else {
          push.assume(target, "working");
          push.onStatus(target, "done", "local", "done").catch(logPushError);
        }
        return;
      }
    }
  };

  const stopNotice = hub.onNotice(handleNotice);

  return {
    lookupPane(target) {
      const meta = threads.get(target);
      const title = meta?.title ?? target.slice(FAP_TARGET_PREFIX.length);
      return meta?.agentKind === undefined ? { title } : { title, agent_kind: meta.agentKind };
    },

    seen(finish) {
      if (finish.pc !== "local" || !isFapTarget(finish.pane)) return;
      // Calling off a pending finish alert once a browser has marked the FAP thread seen.
      push.onStatus(finish.pane, "idle", "local", "idle").catch(logPushError);
    },

    paneGone(paneId) {
      seenPanes.delete(paneId);
      ownerOnlyPanes.delete(paneId);
      markedOwnerOnlyPanes.delete(paneId);
      observedPanes.delete(paneId);
      return hub.unlockByPane(paneId);
    },

    reconcilePanes(panes, newer) {
      syncOwnerOnly(panes);
      onPanesSynced?.(panes);
      const present = new Set(panes.map((pane) => pane.pane_id));
      const { unlocked } = hub.reconcileLivePanes(panes, newer);
      for (const paneId of [...seenPanes]) {
        if (!present.has(paneId) && !newer.has(paneId)) {
          seenPanes.delete(paneId);
        }
      }
      for (const paneId of present) seenPanes.add(paneId);
      for (const paneId of newer) seenPanes.add(paneId);
      return unlocked;
    },

    clearPanes() {
      // Do not clear persisted takeover locks on transient holder loss: live hc panes survive disconnects and are
      // reconciled again on the next baseline/resync.
      seenPanes.clear();
      observedPanes.clear();
      return [];
    },

    resetForHerdrReplace() {
      seenPanes.clear();
      ownerOnlyPanes.clear();
      markedOwnerOnlyPanes.clear();
      observedPanes.clear();
      hub.clearLocksOnHerdrReplace();
    },

    markOwnerOnlyPane(paneId) {
      markedOwnerOnlyPanes.add(paneId);
      ownerOnlyPanes.add(paneId);
    },

    isKnownOwnerOnlyPane(paneId) {
      return ownerOnlyPanes.has(paneId) || markedOwnerOnlyPanes.has(paneId);
    },

    async isOwnerOnlyPane(paneId) {
      if (ownerOnlyPanes.has(paneId) || markedOwnerOnlyPanes.has(paneId)) return true;
      if (observedPanes.has(paneId)) return false;
      try {
        const snap = await sessionSnapshot();
        syncOwnerOnly(snap.panes);
        return ownerOnlyPanes.has(paneId) || markedOwnerOnlyPanes.has(paneId);
      } catch {
        return ownerOnlyPanes.has(paneId) || markedOwnerOnlyPanes.has(paneId);
      }
    },

    stop() {
      stopNotice();
    },
  };
}

/**
 * Creates a default status-hub `ThreadHub` backed by the process-wide `hostBridge()` singleton without closing that
 * shared bridge when an individual status hub tears down, persisting takeover locks under `stateDir`.
 */
export function createDefaultFapHub(stateDir?: string): ThreadHub {
  const bridge = hostBridge();
  const sharedLink: Link = {
    hello: () => bridge.hello(),
    call: (op, params, limits) => bridge.call(op, params, limits),
    subscribe: (params) => bridge.subscribe(params),
    close: async () => {},
  };
  return createThreadHub(sharedLink, stateDir === undefined ? {} : { lockStatePath: join(stateDir, FAP_HANDOFF_LOCKS_FILE) });
}

/**
 * Attaches FAP terminal-takeover lock reconciliation to `startStatusCollector` arguments without altering
 * `statusCollectorArgs` or any turn-gate call site.
 */
export function attachFapCollectorHooks(
  args: Parameters<typeof startStatusCollector>,
  bridge: Pick<FapStatusBridge, "reconcilePanes" | "clearPanes">,
): Parameters<typeof startStatusCollector> {
  const [handlers, collectorOptions] = args;
  const { onBaseline, onResync, onHolderLost } = handlers;
  return [{
    ...handlers,
    onBaseline: (panes, newer, askedAt, created, tabs) => {
      onBaseline(panes, newer, askedAt, created, tabs);
      bridge.reconcilePanes(panes, newer ?? new Set());
    },
    onResync: (panes, newer, askedAt) => {
      onResync?.(panes, newer, askedAt);
      bridge.reconcilePanes(panes, newer);
    },
    onHolderLost: () => {
      bridge.clearPanes();
      onHolderLost?.();
    },
  }, collectorOptions];
}
