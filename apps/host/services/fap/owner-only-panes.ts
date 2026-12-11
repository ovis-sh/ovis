import { realpathSync } from "node:fs";
import { isAbsolute, resolve, sep } from "node:path";
import { rollUp } from "../../../../packages/hc/snapshot.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, ServerMessage, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { userHome } from "../../../../packages/protocol/user-home.ts";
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
 * Removes `fap_owner_only` panes (and tabs/workspaces left empty solely by removing them) from a session snapshot,
 * and recomputes tab and workspace `agent_status` roll-ups solely from the remaining visible panes so mixed tabs
 * never leak hidden pane status into the sidebar.
 */
export function filterFapOwnerOnlySnapshot<S extends SessionSnapshot>(snapshot: S, extraHidden?: ReadonlySet<string>): S {
  const hidden = ownerOnlyPaneIds(snapshot);
  if (extraHidden !== undefined) {
    for (const id of extraHidden) hidden.add(id);
  }
  if (hidden.size === 0) return snapshot;

  const panes = snapshot.panes.filter((pane) => !hidden.has(pane.pane_id));
  if (panes.length === snapshot.panes.length) return snapshot;
  const agents = snapshot.agents.filter((agent) => !hidden.has(agent.pane_id));

  const panesByTab = new Map<string, typeof panes>();
  const panesByWorkspace = new Map<string, typeof panes>();
  for (const pane of panes) {
    const tabList = panesByTab.get(pane.tab_id);
    if (tabList === undefined) panesByTab.set(pane.tab_id, [pane]);
    else tabList.push(pane);

    const wsList = panesByWorkspace.get(pane.workspace_id);
    if (wsList === undefined) panesByWorkspace.set(pane.workspace_id, [pane]);
    else wsList.push(pane);
  }

  const tabs = snapshot.tabs
    .filter((tab) => (panesByTab.get(tab.tab_id)?.length ?? 0) > 0)
    .map((tab) => {
      const visiblePanes = panesByTab.get(tab.tab_id) ?? [];
      const count = visiblePanes.length;
      const agentStatus = rollUp(visiblePanes.map((pane) => pane.agent_status));
      if (count === tab.pane_count && agentStatus === tab.agent_status) return tab;
      return { ...tab, pane_count: count, agent_status: agentStatus };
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
      const wsPanes = panesByWorkspace.get(workspace.workspace_id) ?? [];
      const paneCount = wsPanes.length;
      const tabCount = wsTabs.length;
      const activeTabId = wsTabs.some((tab) => tab.tab_id === workspace.active_tab_id)
        ? workspace.active_tab_id
        : wsTabs[0]!.tab_id;
      const agentStatus = rollUp(wsPanes.map((pane) => pane.agent_status));
      if (
        paneCount === workspace.pane_count
        && tabCount === workspace.tab_count
        && activeTabId === workspace.active_tab_id
        && agentStatus === workspace.agent_status
      ) {
        return workspace;
      }
      return { ...workspace, pane_count: paneCount, tab_count: tabCount, active_tab_id: activeTabId, agent_status: agentStatus };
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
export function filterFapOwnerOnlyMachines(machines: readonly Machine[], extraLocalHidden?: ReadonlySet<string>): Machine[] {
  let changed = false;
  const next = machines.map((machine) => {
    if (!machine.snapshot) return machine;
    const extra = machine.id === "local" ? extraLocalHidden : undefined;
    const snapshot = filterFapOwnerOnlySnapshot(machine.snapshot, extra);
    if (snapshot === machine.snapshot) return machine;
    changed = true;
    return { ...machine, snapshot };
  });
  return changed ? next : [...machines];
}

function addNonEmpty(target: Set<string>, value: unknown): void {
  if (typeof value === "string" && value.trim() !== "") target.add(value.trim());
}

export interface RequestOwnerOnlyTargets {
  readonly paneIds: readonly string[];
  readonly tabIds: readonly string[];
  readonly workspaceIds: readonly string[];
  readonly paths: readonly string[];
}

/**
 * Extracts every pane, tab, workspace, and filesystem path target referenced by an HTTP request.
 * Reads ALL repeated query parameters (`getAll`) and parses JSON bodies regardless of `Content-Type`
 * so the guard always inspects the exact same targets as the route handlers.
 */
export async function extractRequestTargets(request: Request, url: URL): Promise<RequestOwnerOnlyTargets> {
  const paneIds = new Set<string>();
  const tabIds = new Set<string>();
  const workspaceIds = new Set<string>();
  const paths = new Set<string>();

  for (const key of ["pane_id", "paneId", "target_pane_id", "other_pane_id", "id"]) {
    for (const val of url.searchParams.getAll(key)) addNonEmpty(paneIds, val);
  }
  for (const key of ["pane_ids", "paneIds"]) {
    for (const csv of url.searchParams.getAll(key)) {
      for (const part of csv.split(",")) addNonEmpty(paneIds, part);
    }
  }
  for (const key of ["tab_id", "tabId"]) {
    for (const val of url.searchParams.getAll(key)) addNonEmpty(tabIds, val);
  }
  for (const key of ["workspace_id", "workspaceId"]) {
    for (const val of url.searchParams.getAll(key)) addNonEmpty(workspaceIds, val);
  }
  for (const key of ["path", "directory", "root", "cwd"]) {
    for (const val of url.searchParams.getAll(key)) addNonEmpty(paths, val);
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    try {
      const text = await request.clone().text();
      if (text.trim() !== "") {
        const body = JSON.parse(text) as unknown;
        if (typeof body === "object" && body !== null && !Array.isArray(body)) {
          const obj = body as Record<string, unknown>;
          for (const key of ["pane_id", "paneId", "target_pane_id", "other_pane_id", "id"]) {
            addNonEmpty(paneIds, obj[key]);
          }
          for (const key of ["pane_ids", "paneIds"]) {
            if (Array.isArray(obj[key])) {
              for (const entry of obj[key] as unknown[]) addNonEmpty(paneIds, entry);
            }
          }
          for (const key of ["tab_id", "tabId"]) {
            addNonEmpty(tabIds, obj[key]);
          }
          for (const key of ["workspace_id", "workspaceId"]) {
            addNonEmpty(workspaceIds, obj[key]);
          }
          for (const key of ["path", "directory", "root", "cwd"]) {
            addNonEmpty(paths, obj[key]);
          }
        }
      }
    } catch {
      // Non-JSON or empty body: route handler will report invalid_json as usual.
    }
  }

  return {
    paneIds: [...paneIds],
    tabIds: [...tabIds],
    workspaceIds: [...workspaceIds],
    paths: [...paths],
  };
}

/** Extracts all pane IDs referenced by an HTTP request (all repeated query params and JSON body regardless of Content-Type). */
export async function extractRequestPaneIds(request: Request, url: URL): Promise<string[]> {
  return [...(await extractRequestTargets(request, url)).paneIds];
}

function normalizePathCandidates(rawPath: string, baseDir?: string, home = userHome()): string[] {
  const trimmed = rawPath.trim();
  if (trimmed === "") return [];
  let expanded = trimmed;
  if (expanded === "~") expanded = home;
  else if (expanded.startsWith("~/")) expanded = resolve(home, expanded.slice(2));
  else if (!isAbsolute(expanded)) {
    if (baseDir === undefined || baseDir.trim() === "") return [];
    expanded = resolve(baseDir, expanded);
  } else {
    expanded = resolve(expanded);
  }
  const results = [expanded];
  try {
    const real = realpathSync(expanded);
    if (real !== expanded) results.push(real);
  } catch {
    // Non-existent path: lexical resolved path is still checked.
  }
  return results;
}

function isWithinDir(candidate: string, dir: string): boolean {
  if (candidate === dir) return true;
  const prefix = dir.endsWith(sep) ? dir : `${dir}${sep}`;
  return candidate.startsWith(prefix);
}

/**
 * True when `targetPath` falls inside any owner-only pane's cwd and is NOT covered by any visible pane's cwd.
 */
export function isPathWithinOwnerOnlyCwd(
  targetPath: string,
  hiddenCwds: readonly string[],
  visibleCwds: readonly string[],
  baseDir?: string,
  home = userHome(),
): boolean {
  if (hiddenCwds.length === 0) return false;
  const targetCandidates = normalizePathCandidates(targetPath, baseDir, home);
  if (targetCandidates.length === 0) return false;

  const hiddenNormalized = hiddenCwds.flatMap((dir) => normalizePathCandidates(dir, undefined, home));
  if (hiddenNormalized.length === 0) return false;

  const matchesHidden = targetCandidates.some((target) => hiddenNormalized.some((dir) => isWithinDir(target, dir)));
  if (!matchesHidden) return false;

  const visibleNormalized = visibleCwds.flatMap((dir) => normalizePathCandidates(dir, undefined, home));
  const matchesVisible = targetCandidates.some((target) => visibleNormalized.some((dir) => isWithinDir(target, dir)));
  return !matchesVisible;
}

interface VisitorSocketState {
  readonly isKnownOwnerOnlyPane?: (paneId: string) => boolean;
}

/**
 * WeakMap keyed by `SocketData` so visitor filtering stays completely outside `connections.ts#lease`
 * (`connectionData` stays byte-identical to `origin/main`).
 */
const visitorSockets = new WeakMap<object, VisitorSocketState>();

export function markFapVisitorSocket<T extends object>(data: T, isKnownOwnerOnlyPane?: (paneId: string) => boolean): T {
  visitorSockets.set(data, isKnownOwnerOnlyPane === undefined ? {} : { isKnownOwnerOnlyPane });
  return data;
}

export function isFapVisitorSocket(data: object): boolean {
  return visitorSockets.has(data);
}

/** Filters or drops outgoing WebSocket frames carrying owner-only pane snapshots or live events for visitor sockets. */
export function projectFapVisitorMessage(data: object, message: ServerMessage): ServerMessage | null {
  const visitor = visitorSockets.get(data);
  if (visitor === undefined) return message;
  if (message.type === "snapshot") {
    const filtered = filterFapOwnerOnlySnapshot(message.snapshot);
    return filtered === message.snapshot ? message : { ...message, snapshot: filtered };
  }
  if (visitor.isKnownOwnerOnlyPane !== undefined) {
    if ((message.type === "error" || message.type === "input-result") && message.code === FAP_OWNER_ONLY_CODE) {
      return message;
    }
    const raw = message as unknown as Record<string, unknown>;
    if (typeof raw["pane_id"] === "string" && visitor.isKnownOwnerOnlyPane(raw["pane_id"])) return null;
    if (message.type === "pane-moved" && (visitor.isKnownOwnerOnlyPane(message.from) || visitor.isKnownOwnerOnlyPane(message.to))) return null;
  }
  return message;
}
