import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { PullRequestOverviewItem, PullRequestsOverviewResponse } from "../../../../packages/protocol/pull-request.ts";
import { useMachineApi } from "./machineContext.tsx";
import { usePageVisible } from "./visibility.ts";

const REFRESH_MS = 60_000;

export interface SidebarPullRequestsState {
  machineId: string;
  data: PullRequestsOverviewResponse | null;
  byWorkspaceId: ReadonlyMap<string, PullRequestOverviewItem>;
  attentionCount: number;
  refresh: () => void;
  onOpenOverview: () => void;
}

export const SidebarPullRequestsContext = createContext<SidebarPullRequestsState | null>(null);

export function useSidebarPullRequestsContext(): SidebarPullRequestsState | null {
  return useContext(SidebarPullRequestsContext);
}

export function isPrNeedingAttention(item: PullRequestOverviewItem): boolean {
  return item.checks_state === "fail" || item.review_decision === "CHANGES_REQUESTED";
}

export function useSidebarPullRequests(
  machineId: string,
  enabled: boolean,
  workspaceSignature: string,
  onOpenOverview: () => void,
): SidebarPullRequestsState {
  const { fetchPullRequestsOverview } = useMachineApi();
  const visible = usePageVisible();
  const [data, setData] = useState<PullRequestsOverviewResponse | null>(null);
  const [nonce, setNonce] = useState(0);

  const refresh = useCallback(() => {
    setNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!enabled) {
      setData(null);
      return;
    }
    if (!visible) return;
    let active = true;
    const controller = new AbortController();
    const load = (force: boolean) => {
      void fetchPullRequestsOverview(force, controller.signal)
        .then((res) => {
          if (active && !controller.signal.aborted) setData(res);
        })
        .catch(() => {
          // Sidebar badge fetch is best-effort; full error details show in PullRequestsOverviewDialog.
        });
    };
    load(nonce > 0);
    const timer = window.setInterval(() => {
      if (visible) load(false);
    }, REFRESH_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
      controller.abort();
    };
  }, [enabled, visible, machineId, workspaceSignature, nonce, fetchPullRequestsOverview]);

  const byWorkspaceId = useMemo(() => {
    const map = new Map<string, PullRequestOverviewItem>();
    for (const item of data?.items ?? []) {
      if (item.workspace_id && !map.has(item.workspace_id)) {
        map.set(item.workspace_id, item);
      }
    }
    return map;
  }, [data]);

  const attentionCount = useMemo(
    () => (data?.items ?? []).filter((item) => isPrNeedingAttention(item)).length,
    [data],
  );

  return useMemo(
    () => ({ machineId, data, byWorkspaceId, attentionCount, refresh, onOpenOverview }),
    [machineId, data, byWorkspaceId, attentionCount, refresh, onOpenOverview],
  );
}
