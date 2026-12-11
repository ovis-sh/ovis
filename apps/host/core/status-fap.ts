import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import type { SeenFinish } from "../../../packages/protocol/seen.ts";
import type { FapThreadNotice, ThreadHub } from "../services/fap/thread-hub.ts";
import type { PushService } from "../services/notify/push-payload.ts";

/** Target namespace for FAP thread push and seen notifications (`fap:<threadId>`). */
export const FAP_TARGET_PREFIX = "fap:";

/** Seen-store epoch for FAP thread finishes (outlives herdr restarts). */
export const FAP_SEEN_EPOCH = "fap";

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
}

export interface FapStatusBridge {
  lookupPane(target: string): { title: string; agent_kind?: string };
  seen(finish: Pick<SeenFinish, "pc" | "pane">): void;
  paneGone(paneId: string): string[];
  reconcilePanes(panes: readonly Pick<HerdrPane, "pane_id">[], newer: ReadonlySet<string>): string[];
  clearPanes(): string[];
  stop(): void;
}

/**
 * Bridges `ThreadHub` host notices into `desktop-activity`, `PushService`, and `SeenStore` under the
 * `fap:<threadId>` target namespace, and auto-releases terminal takeover write-locks whenever a tracked pane exits
 * or disappears from a status sweep.
 */
export function createFapStatusBridge({ hub, push, onActivityChanged, logPushError }: {
  hub: ThreadHub;
  push: Pick<PushService, "assume" | "onStatus" | "onFailed">;
  onActivityChanged: () => void;
  logPushError: (error: unknown) => void;
}): FapStatusBridge {
  const threads = new Map<string, ThreadMeta>();
  const seenPanes = new Set<string>();

  const metaOf = (threadId: string): ThreadMeta => {
    const target = fapTarget(threadId);
    let meta = threads.get(target);
    if (meta === undefined) {
      meta = { title: threadId, pendingRequests: new Set(), lastSeq: 0 };
      threads.set(target, meta);
    }
    return meta;
  };

  const handleNotice = (notice: FapThreadNotice): void => {
    switch (notice.kind) {
      case "active_changed":
        onActivityChanged();
        return;

      case "turn_started": {
        const target = fapTarget(notice.thread);
        const meta = metaOf(notice.thread);
        meta.lastSeq = Math.max(meta.lastSeq, notice.seq);
        if (meta.title === notice.thread && notice.model !== "") {
          meta.title = `${notice.thread} (${notice.model})`;
        }
        delete meta.agentKind;
        push.assume(target, "idle");
        push.onStatus(target, "working", "local", "working").catch(logPushError);
        return;
      }

      case "request": {
        const target = fapTarget(notice.thread);
        const meta = metaOf(notice.thread);
        meta.lastSeq = Math.max(meta.lastSeq, notice.seq);
        const title = notice.title.trim();
        if (title !== "") meta.title = title;
        meta.agentKind = notice.requestKind === "approval" || notice.approvalKind !== undefined ? "permission" : "input";
        meta.pendingRequests.add(notice.requestId);
        push.assume(target, "working");
        push.onStatus(target, "blocked", "local", "blocked").catch(logPushError);
        return;
      }

      case "request_resolved": {
        const target = fapTarget(notice.thread);
        const meta = metaOf(notice.thread);
        meta.lastSeq = Math.max(meta.lastSeq, notice.seq);
        meta.pendingRequests.delete(notice.requestId);
        if (meta.pendingRequests.size === 0) {
          delete meta.agentKind;
          const next = hub.threadActivity(notice.thread)?.active === true ? "working" : "idle";
          push.onStatus(target, next, "local", next).catch(logPushError);
        }
        return;
      }

      case "turn_ended": {
        const target = fapTarget(notice.thread);
        const meta = metaOf(notice.thread);
        meta.lastSeq = Math.max(meta.lastSeq, notice.seq);
        meta.pendingRequests.clear();
        delete meta.agentKind;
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
      return hub.unlockByPane(paneId);
    },

    reconcilePanes(panes, newer) {
      const present = new Set(panes.map((pane) => pane.pane_id));
      const unlocked: string[] = [];
      for (const paneId of [...seenPanes]) {
        if (!present.has(paneId) && !newer.has(paneId)) {
          seenPanes.delete(paneId);
          unlocked.push(...hub.unlockByPane(paneId));
        }
      }
      for (const paneId of present) seenPanes.add(paneId);
      for (const paneId of newer) seenPanes.add(paneId);
      return unlocked;
    },

    clearPanes() {
      const unlocked: string[] = [];
      for (const paneId of [...seenPanes]) {
        unlocked.push(...hub.unlockByPane(paneId));
      }
      seenPanes.clear();
      return unlocked;
    },

    stop() {
      stopNotice();
    },
  };
}
