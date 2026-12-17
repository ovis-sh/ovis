import type { HerdrTab, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { pinnedFirst, pinnedTabIds } from "./tabPins.ts";

export type TabCloseScope = "others" | "right";

/**
 * The tabs a bulk close takes from `tabId`, in the order the row draws them: every other tab, or the ones after it.
 * Never the tab itself, and never one `kept` holds back (a pinned tab, a tab holding a locked agent).
 */
export function bulkCloseTabs<T extends { tab_id: string }>(row: readonly T[], tabId: string, scope: TabCloseScope, kept: (tab: T) => boolean): T[] {
  const at = row.findIndex((tab) => tab.tab_id === tabId);
  if (at < 0) return [];
  return row.filter((tab, index) => (scope === "others" ? index !== at : index > at) && !kept(tab));
}

/**
 * The tabs a bulk close asked on `tabId` closes on this PC: those of its workspace's row as the tab strip draws it
 * (pinned tabs first), less the pinned ones and the ones holding a locked agent. The strip's menu and the command
 * palette both ask here, so neither offers nor closes what the other would not.
 */
export function tabsToBulkClose(snapshot: Pick<SessionSnapshot, "tabs" | "panes">, machineId: string, tabId: string, scope: TabCloseScope, pins: readonly string[], paneLocked: (paneId: string) => boolean): HerdrTab[] {
  const workspaceId = snapshot.tabs.find((tab) => tab.tab_id === tabId)?.workspace_id;
  if (workspaceId === undefined) return [];
  const pinned = pinnedTabIds(pins, machineId, snapshot.panes);
  const row = pinnedFirst(snapshot.tabs.filter((tab) => tab.workspace_id === workspaceId), pinned);
  return bulkCloseTabs(row, tabId, scope, (tab) => pinned.has(tab.tab_id) || snapshot.panes.some((pane) => pane.tab_id === tab.tab_id && paneLocked(pane.pane_id)));
}
