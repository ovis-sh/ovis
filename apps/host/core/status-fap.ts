import { join } from "node:path";
import type { Link } from "../../../packages/fap-link/link.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import type { SeenFinish } from "../../../packages/protocol/seen.ts";
import type { startStatusCollector } from "../herdr-host/collector.ts";
import { sessionSnapshot } from "../herdr/client.ts";
import { hostBridge } from "../services/fap/bridge.ts";
import { FAP_HANDOFF_LOCKS_FILE, FAP_SEEN_EPOCH, FAP_TARGET_PREFIX, fapTarget, isFapTarget } from "../services/fap/ops.ts";
import { isPathWithinOwnerOnlyCwd } from "../services/fap/owner-only-panes.ts";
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

export interface OwnerOnlyPaneMeta {
  readonly cwd?: string;
  readonly tabId?: string;
  readonly workspaceId?: string;
}

export interface FapStatusBridge {
  lookupPane(target: string): { title: string; agent_kind?: string };
  seen(finish: Pick<SeenFinish, "pc" | "pane">): void;
  paneGone(paneId: string): string[];
  reconcilePanes(panes: readonly ReconcilableFapPane[], newer: ReadonlySet<string>): string[];
  clearPanes(): string[];
  resetForHerdrReplace(): void;
  markOwnerOnlyPane(paneId: string, meta?: OwnerOnlyPaneMeta): void;
  ownerOnlyPaneSet(): ReadonlySet<string>;
  isKnownOwnerOnlyPane(paneId: string): boolean;
  isOwnerOnlyPane(paneId: string): Promise<boolean>;
  isOwnerOnlyTab(tabId: string): Promise<boolean>;
  isOwnerOnlyWorkspace(workspaceId: string, options?: { readonly destructive?: boolean; readonly checkFolder?: boolean }): Promise<boolean>;
  isOwnerOnlyPath(targetPath: string, basePaneId?: string): Promise<boolean>;
  stop(): void;
}

interface ObservedPaneInfo {
  readonly paneId: string;
  readonly ownerOnly: boolean;
  readonly cwd?: string;
  readonly tabId?: string;
  readonly workspaceId?: string;
}

/**
 * Bridges `ThreadHub` host notices into `desktop-activity`, `PushService`, and `SeenStore` under the
 * `fap:<threadId>` target namespace, reconciles terminal handoff locks against live `hc` panes, and tracks
 * owner-only panes (including their tabs, workspaces, and cwds) so visitors are refused access across every route.
 *
 * Historical replay notices (`notice.replayed === true`) and previously seen sequences (`notice.seq <= lastNotifiedSeq`)
 * silently seed metadata without invoking `PushService` or webhooks, so opening an old failed thread never re-fires alerts.
 */
export function createFapStatusBridge({ hub, push, onActivityChanged, logPushError, onPanesSynced, herdrIdentity, readSnapshot }: {
  hub: ThreadHub;
  push: Pick<PushService, "assume" | "onStatus" | "onFailed">;
  onActivityChanged: () => void;
  logPushError: (error: unknown) => void;
  onPanesSynced?: (panes: readonly ReconcilableFapPane[]) => void;
  herdrIdentity?: () => string | null;
  readSnapshot?: () => Promise<{ readonly panes: readonly ReconcilableFapPane[] }>;
}): FapStatusBridge {
  const threads = new Map<string, ThreadMeta>();
  const seenPanes = new Set<string>();
  const ownerOnlyPanes = new Set<string>();
  const markedOwnerOnlyPanes = new Map<string, OwnerOnlyPaneMeta>();
  const observedPanes = new Map<string, ObservedPaneInfo>();
  let snapshotSynced = false;

  const syncOwnerOnly = (panes: readonly ReconcilableFapPane[]): void => {
    ownerOnlyPanes.clear();
    observedPanes.clear();
    snapshotSynced = true;
    for (const pane of panes) {
      const marked = markedOwnerOnlyPanes.get(pane.pane_id);
      const ownerOnly = pane.fap_owner_only === true || marked !== undefined;
      const cwd = pane.foreground_cwd || pane.cwd || marked?.cwd;
      const tabId = pane.tab_id ?? marked?.tabId;
      const workspaceId = pane.workspace_id ?? marked?.workspaceId;
      observedPanes.set(pane.pane_id, {
        paneId: pane.pane_id,
        ownerOnly,
        ...(cwd ? { cwd } : {}),
        ...(tabId ? { tabId } : {}),
        ...(workspaceId ? { workspaceId } : {}),
      });
      if (ownerOnly) ownerOnlyPanes.add(pane.pane_id);
    }
  };

  const refreshIfNeeded = async (force = false): Promise<void> => {
    if (!force && snapshotSynced) return;
    try {
      const snap = await (readSnapshot ?? sessionSnapshot)();
      syncOwnerOnly(snap.panes);
    } catch {
      // Keep existing known state if snapshot cannot be read right now.
    }
  };

  const allPaneEntries = (): ObservedPaneInfo[] => {
    const entries = new Map<string, ObservedPaneInfo>(observedPanes);
    for (const [paneId, meta] of markedOwnerOnlyPanes) {
      if (!entries.has(paneId)) {
        entries.set(paneId, {
          paneId,
          ownerOnly: true,
          ...(meta.cwd ? { cwd: meta.cwd } : {}),
          ...(meta.tabId ? { tabId: meta.tabId } : {}),
          ...(meta.workspaceId ? { workspaceId: meta.workspaceId } : {}),
        });
      }
    }
    return [...entries.values()];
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
      const { unlocked } = hub.reconcileLivePanes(panes, newer, herdrIdentity?.());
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
      // Do not clear persisted handoff locks on transient holder loss: live hc panes survive disconnects and are
      // reconciled again on the next baseline/resync.
      seenPanes.clear();
      observedPanes.clear();
      snapshotSynced = false;
      return [];
    },

    resetForHerdrReplace() {
      seenPanes.clear();
      ownerOnlyPanes.clear();
      markedOwnerOnlyPanes.clear();
      observedPanes.clear();
      snapshotSynced = false;
      hub.clearLocksOnHerdrReplace(herdrIdentity?.());
    },

    markOwnerOnlyPane(paneId, meta = {}) {
      markedOwnerOnlyPanes.set(paneId, meta);
      ownerOnlyPanes.add(paneId);
      const existing = observedPanes.get(paneId);
      const cwd = meta.cwd ?? existing?.cwd;
      const tabId = meta.tabId ?? existing?.tabId;
      const workspaceId = meta.workspaceId ?? existing?.workspaceId;
      observedPanes.set(paneId, {
        paneId,
        ownerOnly: true,
        ...(cwd !== undefined ? { cwd } : {}),
        ...(tabId !== undefined ? { tabId } : {}),
        ...(workspaceId !== undefined ? { workspaceId } : {}),
      });
    },

    ownerOnlyPaneSet() {
      if (markedOwnerOnlyPanes.size === 0) return ownerOnlyPanes;
      const merged = new Set(ownerOnlyPanes);
      for (const id of markedOwnerOnlyPanes.keys()) merged.add(id);
      return merged;
    },

    isKnownOwnerOnlyPane(paneId) {
      return ownerOnlyPanes.has(paneId) || markedOwnerOnlyPanes.has(paneId);
    },

    async isOwnerOnlyPane(paneId) {
      if (ownerOnlyPanes.has(paneId) || markedOwnerOnlyPanes.has(paneId)) return true;
      if (observedPanes.has(paneId)) return false;
      await refreshIfNeeded(true);
      return ownerOnlyPanes.has(paneId) || markedOwnerOnlyPanes.has(paneId);
    },

    async isOwnerOnlyTab(tabId) {
      await refreshIfNeeded(!snapshotSynced);
      let entries = allPaneEntries();
      if (!entries.some((entry) => entry.tabId === tabId)) {
        await refreshIfNeeded(true);
        entries = allPaneEntries();
      }
      return entries.some((entry) => entry.tabId === tabId && entry.ownerOnly);
    },

    async isOwnerOnlyWorkspace(workspaceId, wsOptions) {
      await refreshIfNeeded(!snapshotSynced);
      let entries = allPaneEntries();
      if (!entries.some((entry) => entry.workspaceId === workspaceId)) {
        await refreshIfNeeded(true);
        entries = allPaneEntries();
      }
      const inWorkspace = entries.filter((entry) => entry.workspaceId === workspaceId);
      const hiddenInWs = inWorkspace.filter((entry) => entry.ownerOnly);
      if (hiddenInWs.length === 0) return false;
      if (wsOptions?.destructive === true) return true;
      const visibleInWs = inWorkspace.filter((entry) => !entry.ownerOnly);
      if (visibleInWs.length === 0) return true;
      if (wsOptions?.checkFolder === true) {
        const visibleCwds = entries.filter((entry) => !entry.ownerOnly && entry.cwd).map((entry) => entry.cwd!);
        const hiddenCwds = hiddenInWs.filter((entry) => entry.cwd).map((entry) => entry.cwd!);
        // If any hidden pane's folder in this workspace is not shared by any visible pane, and no visible pane has a cwd in this workspace, refuse.
        if (visibleInWs.every((entry) => !entry.cwd) && hiddenCwds.some((cwd) => isPathWithinOwnerOnlyCwd(cwd, hiddenCwds, visibleCwds))) {
          return true;
        }
      }
      return false;
    },

    async isOwnerOnlyPath(targetPath, basePaneId) {
      await refreshIfNeeded(!snapshotSynced);
      let entries = allPaneEntries();
      if (entries.every((entry) => !entry.ownerOnly) && markedOwnerOnlyPanes.size === 0 && !snapshotSynced) {
        await refreshIfNeeded(true);
        entries = allPaneEntries();
      }
      const hiddenCwds = entries.filter((entry) => entry.ownerOnly && entry.cwd).map((entry) => entry.cwd!);
      if (hiddenCwds.length === 0) return false;
      const visibleCwds = entries.filter((entry) => !entry.ownerOnly && entry.cwd).map((entry) => entry.cwd!);
      const baseDir = basePaneId !== undefined ? entries.find((entry) => entry.paneId === basePaneId && !entry.ownerOnly)?.cwd : undefined;
      return isPathWithinOwnerOnlyCwd(targetPath, hiddenCwds, visibleCwds, baseDir);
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
 * Attaches FAP terminal-handoff lock reconciliation to `startStatusCollector` arguments without altering
 * `statusCollectorArgs` or any turn-gate call site.
 */
export function attachFapCollectorHooks(
  args: Parameters<typeof startStatusCollector>,
  bridge: Pick<FapStatusBridge, "reconcilePanes" | "clearPanes"> | undefined,
): Parameters<typeof startStatusCollector> {
  if (bridge === undefined) return args;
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
