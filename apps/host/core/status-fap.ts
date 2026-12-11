import { join } from "node:path";
import type { Link } from "../../../packages/fap-link/link.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import type { SeenFinish } from "../../../packages/protocol/seen.ts";
import type { startStatusCollector } from "../herdr-host/collector.ts";
import { sessionSnapshot } from "../herdr/client.ts";
import { hostBridge } from "../services/fap/bridge.ts";
import { FAP_HANDOFF_LOCKS_FILE, FAP_SEEN_EPOCH, FAP_TARGET_PREFIX, fapTarget, isFapTarget } from "../services/fap/ops.ts";
import type { PaneAccess } from "../services/fap/pane-access.ts";
import { createThreadHub, type FapThreadNotice, type ThreadHub } from "../services/fap/thread-hub.ts";
import type { PushService } from "../services/notify/push-payload.ts";

export { FAP_HANDOFF_LOCKS_FILE, FAP_SEEN_EPOCH, FAP_TARGET_PREFIX, fapTarget, isFapTarget };

interface ThreadMeta {
  title: string;
  agentKind?: "permission" | "input";
  pendingRequests: Set<string>;
  lastSeq: number;
  lastNotifiedSeq: number;
}

export type ReconcilableFapPane = Pick<HerdrPane, "pane_id" | "fap_owner_only" | "fap_thread" | "fap_handoff_mode"> &
  Partial<Pick<HerdrPane, "cwd" | "foreground_cwd" | "tab_id" | "workspace_id">>;

export interface FapStatusBridge {
  lookupPane(target: string): { title: string; agent_kind?: string };
  seen(finish: Pick<SeenFinish, "pc" | "pane">): void;
  paneGone(paneId: string): string[];
  reconcilePanes(panes: readonly ReconcilableFapPane[], newer: ReadonlySet<string>, snapshotStartEpoch?: number): string[];
  currentBindEpoch(): number;
  clearPanes(): string[];
  resetForHerdrReplace(): void;
  stop(): void;
}

/**
 * Bridges `ThreadHub` host notices into `desktop-activity`, `PushService`, and `SeenStore` under the
 * `fap:<threadId>` target namespace and reconciles terminal handoff locks against live `hc` panes.
 * Only created when `experimentalFapHandoff` is enabled (pane privacy lives unconditionally in `PaneAccess`).
 *
 * Historical replay notices (`notice.replayed === true`) and previously seen sequences (`notice.seq <= lastNotifiedSeq`)
 * silently seed metadata without invoking `PushService` or webhooks, so opening an old failed thread never re-fires alerts.
 */
export function createFapStatusBridge({ hub, push, onActivityChanged, logPushError, onPanesSynced, herdrIdentity }: {
  hub: ThreadHub;
  push: Pick<PushService, "assume" | "onStatus" | "onFailed">;
  onActivityChanged: () => void;
  logPushError: (error: unknown) => void;
  onPanesSynced?: (panes: readonly ReconcilableFapPane[]) => void;
  herdrIdentity?: () => string | null;
}): FapStatusBridge {
  const threads = new Map<string, ThreadMeta>();
  const seenPanes = new Set<string>();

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
      push.onStatus(finish.pane, "idle", "local", "idle").catch(logPushError);
    },

    paneGone(paneId) {
      seenPanes.delete(paneId);
      return hub.unlockByPane(paneId);
    },

    reconcilePanes(panes, newer, snapshotStartEpoch) {
      onPanesSynced?.(panes);
      const present = new Set(panes.map((pane) => pane.pane_id));
      const { unlocked } = hub.reconcileLivePanes(panes, newer, herdrIdentity?.(), snapshotStartEpoch);
      for (const paneId of [...seenPanes]) {
        if (!present.has(paneId) && !newer.has(paneId)) {
          seenPanes.delete(paneId);
        }
      }
      for (const paneId of present) seenPanes.add(paneId);
      for (const paneId of newer) seenPanes.add(paneId);
      return unlocked;
    },

    currentBindEpoch() {
      return hub.currentBindEpoch();
    },

    clearPanes() {
      // Do not clear persisted handoff locks on transient holder loss: live hc panes survive disconnects and are
      // reconciled again on the next baseline/resync.
      seenPanes.clear();
      return [];
    },

    resetForHerdrReplace() {
      seenPanes.clear();
      hub.clearLocksOnHerdrReplace(herdrIdentity?.());
    },

    stop() {
      stopNotice();
    },
  };
}

/**
 * Creates a default status-hub `ThreadHub` backed by the process-wide `hostBridge()` singleton without closing that
 * shared bridge when an individual status hub tears down, persisting handoff locks under `stateDir`.
 */
export function createDefaultFapHub(stateDir?: string, herdrIdentity?: () => string | null): ThreadHub {
  const sharedLink: Link = {
    hello: () => hostBridge().hello(),
    call: (op, params, limits) => hostBridge().call(op, params, limits),
    subscribe: (params) => hostBridge().subscribe(params),
    close: async () => {},
  };
  return createThreadHub(sharedLink, {
    ...(stateDir === undefined ? {} : { lockStatePath: join(stateDir, FAP_HANDOFF_LOCKS_FILE), requireBaseline: true }),
    ...(herdrIdentity === undefined ? {} : { herdrIdentity }),
  });
}

/**
 * Attaches FAP terminal-handoff lock reconciliation and snapshot-start-epoch tracking to `startStatusCollector`
 * arguments without altering `statusCollectorArgs` or any turn-gate call site.
 */
export function attachFapCollectorHooks(
  args: Parameters<typeof startStatusCollector>,
  bridge: Pick<FapStatusBridge, "reconcilePanes" | "clearPanes" | "currentBindEpoch"> | undefined,
  paneAccess?: Pick<PaneAccess, "observePanes" | "paneMoved">,
): Parameters<typeof startStatusCollector> {
  if (bridge === undefined && paneAccess === undefined) return args;
  const [handlers, collectorOptions] = args;
  const { onBaseline, onResync, onHolderLost, onPaneMoved } = handlers;
  let lastSnapshotStartEpoch: number | undefined;
  const wrappedHandlers: Parameters<typeof startStatusCollector>[0] = {
    ...handlers,
    onBaseline: (panes, newer, askedAt, created, tabs) => {
      paneAccess?.observePanes(panes);
      onBaseline(panes, newer, askedAt, created, tabs);
      bridge?.reconcilePanes(panes, newer ?? new Set(), lastSnapshotStartEpoch);
    },
    onResync: (panes, newer, askedAt) => {
      paneAccess?.observePanes(panes);
      onResync?.(panes, newer, askedAt);
      bridge?.reconcilePanes(panes, newer, lastSnapshotStartEpoch);
    },
    ...(paneAccess === undefined ? {} : {
      onPaneMoved: (from, to, target) => {
        paneAccess.paneMoved(from, to);
        onPaneMoved?.(from, to, target);
      },
    }),
    ...(bridge === undefined ? {} : {
      onHolderLost: () => {
        bridge.clearPanes();
        onHolderLost?.();
      },
    }),
  };
  if (bridge === undefined) return [wrappedHandlers, collectorOptions];
  const readSnapshot = collectorOptions?.snapshot ?? sessionSnapshot;
  return [wrappedHandlers, {
    ...collectorOptions,
    snapshot: async () => {
      lastSnapshotStartEpoch = bridge.currentBindEpoch();
      return readSnapshot();
    },
  }];
}
