import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import type { Access } from "../access/access.ts";

export const FAP_OWNER_ONLY_CODE = "owner_only";
export const FAP_OWNER_ONLY_MESSAGE = "Only this PC's owner can access a FAP handed-off terminal pane";

/**
 * True for visitors who are barred from FAP (`open` LAN and `portal`, even when granted `drive` for ordinary panes).
 * Authenticated bridge peers receive full snapshots so the receiving server enforces ACL for its own visitors.
 */
export function isFapVisitor(access: Access, bridgeAuthorized = false): boolean {
  return !bridgeAuthorized && access.level === "full" && (access.via === "open" || access.via === "portal");
}

/** True when a pane carries the FAP handoff owner-only flag (`ovis.fap_owner_only="1"`). */
export function isFapOwnerOnlyPane(pane: Pick<HerdrPane, "fap_owner_only">): boolean {
  return pane.fap_owner_only === true;
}

/** Collects the pane IDs marked `fap_owner_only` in a session snapshot. */
export function ownerOnlyPaneIds(snapshot: Pick<SessionSnapshot, "panes">): Set<string> {
  const hidden = new Set<string>();
  for (const pane of snapshot.panes) {
    if (pane.fap_owner_only === true) hidden.add(pane.pane_id);
  }
  return hidden;
}

/**
 * Removes `fap_owner_only` panes (and tabs/workspaces left empty solely by removing them) from a session snapshot.
 * Ordinary panes, tabs, and workspaces remain untouched; returns the original snapshot unchanged when none are hidden.
 */
export function filterFapOwnerOnlySnapshot<S extends SessionSnapshot>(snapshot: S): S {
  const hidden = ownerOnlyPaneIds(snapshot);
  if (hidden.size === 0) return snapshot;

  const panes = snapshot.panes.filter((pane) => !hidden.has(pane.pane_id));
  const agents = snapshot.agents.filter((agent) => !hidden.has(agent.pane_id));

  const paneCountsByTab = new Map<string, number>();
  const paneCountsByWorkspace = new Map<string, number>();
  for (const pane of panes) {
    paneCountsByTab.set(pane.tab_id, (paneCountsByTab.get(pane.tab_id) ?? 0) + 1);
    paneCountsByWorkspace.set(pane.workspace_id, (paneCountsByWorkspace.get(pane.workspace_id) ?? 0) + 1);
  }

  const tabs = snapshot.tabs
    .filter((tab) => (paneCountsByTab.get(tab.tab_id) ?? 0) > 0)
    .map((tab) => {
      const count = paneCountsByTab.get(tab.tab_id) ?? 0;
      return count === tab.pane_count ? tab : { ...tab, pane_count: count };
    });

  const tabsByWorkspace = new Map<string, typeof tabs>();
  for (const tab of tabs) {
    const list = tabsByWorkspace.get(tab.workspace_id);
    if (list === undefined) tabsByWorkspace.set(tab.workspace_id, [tab]);
    else list.push(tab);
  }

  const workspaces = snapshot.workspaces
    .filter((workspace) => (tabsByWorkspace.get(workspace.workspace_id)?.length ?? 0) > 0)
    .map((workspace) => {
      const wsTabs = tabsByWorkspace.get(workspace.workspace_id) ?? [];
      const paneCount = paneCountsByWorkspace.get(workspace.workspace_id) ?? 0;
      const tabCount = wsTabs.length;
      const activeTabId = wsTabs.some((tab) => tab.tab_id === workspace.active_tab_id)
        ? workspace.active_tab_id
        : wsTabs[0]!.tab_id;
      if (paneCount === workspace.pane_count && tabCount === workspace.tab_count && activeTabId === workspace.active_tab_id) {
        return workspace;
      }
      return { ...workspace, pane_count: paneCount, tab_count: tabCount, active_tab_id: activeTabId };
    });

  const visibleTabs = new Set(tabs.map((tab) => tab.tab_id));
  const visibleWorkspaces = new Set(workspaces.map((workspace) => workspace.workspace_id));

  const layouts = snapshot.layouts
    .filter((layout) => visibleTabs.has(layout.tab_id))
    .map((layout) => {
      const layoutPanes = layout.panes.filter((pane) => !hidden.has(pane.pane_id));
      if (layoutPanes.length === layout.panes.length) return layout;
      const focusedPaneId = hidden.has(layout.focused_pane_id)
        ? (layoutPanes[0]?.pane_id ?? layout.focused_pane_id)
        : layout.focused_pane_id;
      return { ...layout, panes: layoutPanes, focused_pane_id: focusedPaneId };
    })
    .filter((layout) => layout.panes.length > 0);

  return {
    ...snapshot,
    panes,
    agents,
    tabs,
    workspaces,
    layouts,
    focused_pane_id: typeof snapshot.focused_pane_id === "string" && hidden.has(snapshot.focused_pane_id) ? null : snapshot.focused_pane_id,
    focused_tab_id: typeof snapshot.focused_tab_id === "string" && !visibleTabs.has(snapshot.focused_tab_id) ? null : snapshot.focused_tab_id,
    focused_workspace_id: typeof snapshot.focused_workspace_id === "string" && !visibleWorkspaces.has(snapshot.focused_workspace_id) ? null : snapshot.focused_workspace_id,
  };
}

/** Projects a machine roster for an `open` / `portal` visitor, removing `fap_owner_only` panes from every snapshot. */
export function filterFapOwnerOnlyMachines(machines: readonly Machine[]): Machine[] {
  let changed = false;
  const next = machines.map((machine) => {
    if (!machine.snapshot) return machine;
    const snapshot = filterFapOwnerOnlySnapshot(machine.snapshot);
    if (snapshot === machine.snapshot) return machine;
    changed = true;
    return { ...machine, snapshot };
  });
  return changed ? next : [...machines];
}

function addNonEmpty(target: Set<string>, value: unknown): void {
  if (typeof value === "string" && value.trim() !== "") target.add(value.trim());
}

/** Extracts any pane IDs referenced by an HTTP `/api/pane/*` request (query params and/or JSON body). */
export async function extractRequestPaneIds(request: Request, url: URL): Promise<string[]> {
  const ids = new Set<string>();
  for (const key of ["pane_id", "target_pane_id", "other_pane_id"]) {
    addNonEmpty(ids, url.searchParams.get(key));
  }
  const csv = url.searchParams.get("pane_ids");
  if (csv !== null && csv.trim() !== "") {
    for (const part of csv.split(",")) addNonEmpty(ids, part);
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
    if (contentType === "" || contentType.includes("application/json")) {
      try {
        const body = await request.clone().json() as unknown;
        if (typeof body === "object" && body !== null && !Array.isArray(body)) {
          const obj = body as Record<string, unknown>;
          for (const key of ["pane_id", "target_pane_id", "other_pane_id"]) {
            addNonEmpty(ids, obj[key]);
          }
          if (Array.isArray(obj["pane_ids"])) {
            for (const entry of obj["pane_ids"]) addNonEmpty(ids, entry);
          }
        }
      } catch {
        // Non-JSON or empty body: route handler will report invalid_json as usual.
      }
    }
  }
  return [...ids];
}
