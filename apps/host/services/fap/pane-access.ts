import { realpathSync } from "node:fs";
import { isAbsolute, resolve, sep } from "node:path";
import { rollUp } from "../../../../packages/hc/snapshot.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, ServerMessage, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { userHome } from "../../../../packages/protocol/user-home.ts";
import { sessionSnapshot } from "../../herdr/client.ts";
import { jsonResponse, setRequestRoute } from "../../platform/http.ts";
import type { Access } from "../access/access.ts";
import { isFapTarget } from "./ops.ts";

export const FAP_OWNER_ONLY_CODE = "owner_only";
export const FAP_OWNER_ONLY_MESSAGE = "Only this PC's owner can access a FAP handed-off terminal pane";

/** Outbound header stamped on peer-bridge HTTP and WebSocket connections between Ovis servers. */
export const PEER_BRIDGE_HEADER = "x-ovis-peer-bridge";

/** Closed private pane classifications outlive close for exit alerts, push, webhooks, WS, and seen expiry. */
export const CLOSED_PRIVATE_RETENTION_MS = 24 * 60 * 60 * 1000;
const MAX_RETAINED_CLOSED = 4096;

export interface PaneAccessCaller {
  readonly access: Access;
  readonly bridgeAuthorized?: boolean;
  readonly headers?: Headers | Readonly<Record<string, string | null | undefined>>;
  /** True when the caller is a vouched peer PC over the relay (even an older PC without PEER_BRIDGE_HEADER). */
  readonly vouchedPeerPc?: boolean;
}

export interface PrivatePaneMeta {
  readonly cwd?: string;
  readonly tabId?: string;
  readonly workspaceId?: string;
}

export type ObservedPaneLike = Pick<HerdrPane, "pane_id" | "fap_owner_only"> &
  Partial<Pick<HerdrPane, "cwd" | "foreground_cwd" | "tab_id" | "workspace_id">>;

export type ObservedSnapshotLike = Pick<SessionSnapshot, "panes"> &
  Partial<Pick<SessionSnapshot, "workspaces" | "tabs" | "layouts">>;

export interface PaneAccess {
  /** True for any caller who is not an unrestricted direct owner (visitors, unauthenticated callers, and peer bridges). */
  isRestricted(caller: PaneAccessCaller): boolean;
  /** Observes a live snapshot already read by Ovis (zero extra RPCs). Retains disappeared private panes as closed. */
  observeSnapshot(snapshot: ObservedSnapshotLike): void;
  /** Observes live panes from a baseline or resync sweep. Retains disappeared private panes as closed. */
  observePanes(panes: readonly ObservedPaneLike[]): void;
  /** Immediately marks a freshly launched handed-off pane private before the next snapshot arrives. */
  markPrivatePane(paneId: string, meta?: PrivatePaneMeta): void;
  /** Marks a pane closed/exited while RETAINING its private classification for exit alerts, push, webhooks, WS, and seen. */
  markPaneClosed(paneId: string): void;
  /** Carries privacy across a pane ID move while also retaining the old ID in closed-private retention. */
  paneMoved(from: string, to: string): void;
  /** Resets live pane observations on herdr replacement while preserving closed-private retention. */
  resetForHerdrReplace(): void;
  /** Synchronous check: true if `paneId` is known private (live, marked, closed-retained, extraPrivatePanes, or `fap:*`). */
  isKnownPrivatePane(paneId: string): boolean;
  /** Fail-closed privacy check for push, webhooks, seen GET, and alerts (retains closed-private & closed-public distinctions). */
  isPrivatePane(paneId: string): Promise<boolean>;
  /** All currently known private pane IDs (live + marked + closed-retained + extraPrivatePanes). */
  knownPrivatePaneIds(): ReadonlySet<string>;
  /** Redacts a snapshot for a restricted viewer: removes private panes, strips hidden `parent_pane_id`, recomputes `rollUp`. */
  redactSnapshot<S extends SessionSnapshot>(snapshot: S, extraHidden?: ReadonlySet<string>): S;
  /** Redacts a machine roster for a restricted viewer. */
  redactMachines(machines: readonly Machine[]): Machine[];
  /** Redacts or drops an outgoing WebSocket ServerMessage for a restricted viewer. */
  redactMessage(message: ServerMessage): ServerMessage | null;
  /** Authorizes a single pane ID for a restricted caller (fail-closed if unknown or snapshot lookup fails). */
  authorizePaneId(paneId: string): Promise<boolean>;
  /** Authorizes resolved pane IDs inside a route handler; returns `null` if allowed or a `403 owner_only` Response. */
  authorizePanes(caller: PaneAccessCaller, paneIds: readonly string[]): Promise<Response | null>;
  /** Authorizes a resolved tab ID inside a route handler; returns `null` if allowed or a `403 owner_only` Response. */
  authorizeTab(caller: PaneAccessCaller, tabId: string): Promise<Response | null>;
  /** Authorizes one or more resolved workspace IDs (e.g. expanded sibling group); returns `null` if allowed or `403`. */
  authorizeWorkspaces(
    caller: PaneAccessCaller,
    workspaceIds: readonly string[],
    options?: { readonly destructive?: boolean; readonly checkFolder?: boolean },
  ): Promise<Response | null>;
  /** Authorizes a final resolved filesystem path (and optional originating pane/workspace); returns `null` if allowed or `403`. */
  authorizeFilePath(
    caller: PaneAccessCaller,
    finalPath: string,
    context?: { readonly paneId?: string | null; readonly workspaceId?: string | null },
  ): Promise<Response | null>;
  /** Reads and observes an authoritative live snapshot (throws if runtime snapshot fails). */
  readAuthoritativeSnapshot(): Promise<SessionSnapshot>;
}

interface ObservedPaneInfo {
  readonly paneId: string;
  readonly ownerOnly: boolean;
  readonly cwd?: string;
  readonly tabId?: string;
  readonly workspaceId?: string;
}

interface PrivatePaneRecord {
  readonly paneId: string;
  readonly cwd?: string;
  readonly tabId?: string;
  readonly workspaceId?: string;
  seenInLive: boolean;
  closedAt: number | null;
}

function readHeader(
  headers: Headers | Readonly<Record<string, string | null | undefined>> | undefined,
  name: string,
): string | null {
  if (headers === undefined) return null;
  if (headers instanceof Headers) return headers.get(name);
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value ?? null;
  }
  return null;
}

/**
 * True for callers who must NOT see or operate on `fap_owner_only` panes:
 * - Peer bridges (`bridgeAuthorized`, `x-ovis-peer-bridge: 1`, or vouched peer PCs over relay),
 *   because a bridge cannot carry the end viewer's rights (including older 0.5.16 PC A bridges).
 * - Unauthenticated callers (`access.level !== "full"`).
 * - `open` LAN and `portal` visitors (even when granted `drive` for ordinary panes).
 */
export function isRestrictedViewer(caller: PaneAccessCaller): boolean {
  if (caller.bridgeAuthorized === true) return true;
  if (caller.vouchedPeerPc === true) return true;
  if (readHeader(caller.headers, PEER_BRIDGE_HEADER) === "1") return true;
  if (caller.access.level !== "full") return true;
  return caller.access.via === "open" || caller.access.via === "portal";
}

export function ownerOnlyRefusalResponse(): Response {
  setRequestRoute("owner-refusal");
  return jsonResponse({ error: { code: FAP_OWNER_ONLY_CODE, message: FAP_OWNER_ONLY_MESSAGE } }, 403);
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

function stripFapAndHiddenParent(
  pane: HerdrPane,
  hidden: ReadonlySet<string>,
  stripFapFields: boolean,
): HerdrPane {
  const dropParent = pane.parent_pane_id !== undefined && hidden.has(pane.parent_pane_id);
  const dropFap = stripFapFields && (
    pane.fap_owner_only !== undefined
    || pane.fap_thread !== undefined
    || pane.fap_handoff_mode !== undefined
  );
  if (!dropParent && !dropFap) return pane;
  const next = { ...pane };
  if (dropParent) delete next.parent_pane_id;
  if (dropFap) {
    delete next.fap_owner_only;
    delete next.fap_thread;
    delete next.fap_handoff_mode;
  }
  return next;
}

/**
 * Removes `fap_owner_only` panes (and tabs/workspaces left empty solely by removing them) from a session snapshot,
 * strips `parent_pane_id` whenever it names a hidden pane ID, and recomputes tab and workspace `agent_status`
 * roll-ups solely from the remaining visible panes so mixed tabs never leak hidden pane status into the sidebar.
 */
export function redactOwnerOnlySnapshot<S extends SessionSnapshot>(
  snapshot: S,
  extraHidden?: ReadonlySet<string>,
  options?: { readonly stripFapFields?: boolean },
): S {
  const stripFapFields = options?.stripFapFields === true;
  const hidden = ownerOnlyPaneIds(snapshot);
  if (extraHidden !== undefined) {
    for (const id of extraHidden) hidden.add(id);
  }
  if (hidden.size === 0 && !stripFapFields) return snapshot;

  let panesChanged = false;
  const panes: HerdrPane[] = [];
  for (const pane of snapshot.panes) {
    if (hidden.has(pane.pane_id)) {
      panesChanged = true;
      continue;
    }
    const cleaned = stripFapAndHiddenParent(pane, hidden, stripFapFields);
    if (cleaned !== pane) panesChanged = true;
    panes.push(cleaned);
  }

  const agents = snapshot.agents.filter((agent) => !hidden.has(agent.pane_id));
  const agentsChanged = agents.length !== snapshot.agents.length;
  const focusChanged =
    typeof snapshot.focused_pane_id === "string" && hidden.has(snapshot.focused_pane_id);

  if (!panesChanged && !agentsChanged && !focusChanged) return snapshot;

  const panesByTab = new Map<string, HerdrPane[]>();
  const panesByWorkspace = new Map<string, HerdrPane[]>();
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

/** Projects a machine roster for a restricted viewer, removing `fap_owner_only` panes from every snapshot. */
export function redactOwnerOnlyMachines(machines: readonly Machine[], extraLocalHidden?: ReadonlySet<string>): Machine[] {
  let changed = false;
  const next = machines.map((machine) => {
    if (!machine.snapshot) return machine;
    const extra = machine.id === "local" ? extraLocalHidden : undefined;
    const snapshot = redactOwnerOnlySnapshot(machine.snapshot, extra);
    if (snapshot === machine.snapshot) return machine;
    changed = true;
    return { ...machine, snapshot };
  });
  return changed ? next : [...machines];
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
 * True when `targetPath` falls inside any private pane's cwd and is NOT covered by any visible non-private pane's cwd.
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

  const visibleNormalized = visibleCwds.flatMap((dir) => normalizePathCandidates(dir, undefined, home));
  return targetCandidates.some(
    (target) => hiddenNormalized.some((dir) => isWithinDir(target, dir)) && !visibleNormalized.some((dir) => isWithinDir(target, dir)),
  );
}

/**
 * Resolves the directional neighbor of `paneId` from a live `SessionSnapshot`'s layout rectangles,
 * matching `packages/hc/layout-doc.ts#neighbour` (touching edge with maximum perpendicular overlap).
 */
export function findLayoutNeighbor(
  snapshot: Pick<SessionSnapshot, "layouts">,
  paneId: string,
  direction: "left" | "right" | "up" | "down",
): string | null {
  for (const layout of snapshot.layouts) {
    const from = layout.panes.find((entry) => entry.pane_id === paneId)?.rect;
    if (!from) continue;
    const horizontal = direction === "left" || direction === "right";
    let best: { id: string; overlap: number } | null = null;
    for (const { pane_id, rect } of layout.panes) {
      if (pane_id === paneId) continue;
      const touches =
        direction === "right" ? rect.x === from.x + from.width
        : direction === "left" ? rect.x + rect.width === from.x
        : direction === "down" ? rect.y === from.y + from.height
        : rect.y + rect.height === from.y;
      if (!touches) continue;
      const overlap = horizontal
        ? Math.min(rect.y + rect.height, from.y + from.height) - Math.max(rect.y, from.y)
        : Math.min(rect.x + rect.width, from.x + from.width) - Math.max(rect.x, from.x);
      if (overlap > 0 && (!best || overlap > best.overlap)) best = { id: pane_id, overlap };
    }
    return best?.id ?? null;
  }
  return null;
}

/**
 * Expands a workspace close target to the exact list of workspace IDs affected when `closeGroup === true`,
 * mirroring `packages/hc/layout-ops.ts#closeTargets`.
 */
export function expandWorkspaceCloseGroup(
  snapshot: Pick<SessionSnapshot, "workspaces">,
  workspaceId: string,
  closeGroup: boolean,
): string[] {
  const result = [workspaceId];
  if (!closeGroup) return result;
  const facts = snapshot.workspaces.find((candidate) => candidate.workspace_id === workspaceId)?.worktree;
  if (facts && !facts.is_linked_worktree) {
    for (const candidate of snapshot.workspaces) {
      if (candidate.workspace_id !== workspaceId && candidate.worktree?.repo_key === facts.repo_key) {
        result.push(candidate.workspace_id);
      }
    }
  }
  return result;
}

export interface CreatePaneAccessOptions {
  /** Authoritative live snapshot reader (defaults to `sessionSnapshot`). */
  readonly readSnapshot?: () => Promise<SessionSnapshot>;
  /** Optional extra set of freshly launched private panes from an active `ThreadHub` / handoff launcher. */
  readonly extraPrivatePanes?: () => ReadonlySet<string>;
  /** Monotonic / wall clock for closed-pane retention expiry (defaults to `Date.now`). */
  readonly now?: () => number;
  /** Retention window for closed private pane classifications (defaults to 24h). */
  readonly closedRetentionMs?: number;
}

/**
 * Single server-wide pane privacy authority owned by `ServerCore` / `StatusHub`.
 * Active unconditionally regardless of whether `experimentalFapHandoff` is ON or OFF:
 * - Reads live `fap_owner_only` labels directly from herdr snapshots Ovis already reads (zero extra processes or disk I/O).
 * - Fails CLOSED (`403 owner_only`) for restricted viewers whenever classification is unknown or snapshot lookup fails.
 * - Retains private classification across pane close/exit so exit alerts, push, webhooks, WS `pane-exited`, and `seen`
 *   never leak closed private panes.
 */
export function createPaneAccess(options: CreatePaneAccessOptions = {}): PaneAccess {
  const now = options.now ?? Date.now;
  const closedRetentionMs = options.closedRetentionMs ?? CLOSED_PRIVATE_RETENTION_MS;
  const livePanes = new Map<string, ObservedPaneInfo>();
  const liveWorkspaceCheckouts = new Map<string, string>();
  const markedPrivatePanes = new Map<string, PrivatePaneRecord>();
  const closedPrivatePanes = new Map<string, PrivatePaneRecord>();
  const closedPublicPanes = new Map<string, number>();
  let snapshotSynced = false;

  const pruneClosed = (): void => {
    const cutoff = now() - closedRetentionMs;
    for (const [paneId, rec] of closedPrivatePanes) {
      if (rec.closedAt !== null && rec.closedAt < cutoff) closedPrivatePanes.delete(paneId);
    }
    while (closedPrivatePanes.size > MAX_RETAINED_CLOSED) {
      const oldest = closedPrivatePanes.keys().next().value;
      if (oldest === undefined) break;
      closedPrivatePanes.delete(oldest);
    }
    for (const [paneId, closedAt] of closedPublicPanes) {
      if (closedAt < cutoff) closedPublicPanes.delete(paneId);
    }
    while (closedPublicPanes.size > MAX_RETAINED_CLOSED) {
      const oldest = closedPublicPanes.keys().next().value;
      if (oldest === undefined) break;
      closedPublicPanes.delete(oldest);
    }
  };

  const retainClosedPrivate = (paneId: string, meta?: PrivatePaneMeta): void => {
    const live = livePanes.get(paneId);
    const marked = markedPrivatePanes.get(paneId);
    const existing = closedPrivatePanes.get(paneId);
    const cwd = meta?.cwd ?? live?.cwd ?? marked?.cwd ?? existing?.cwd;
    const tabId = meta?.tabId ?? live?.tabId ?? marked?.tabId ?? existing?.tabId;
    const workspaceId = meta?.workspaceId ?? live?.workspaceId ?? marked?.workspaceId ?? existing?.workspaceId;
    closedPrivatePanes.delete(paneId);
    closedPrivatePanes.set(paneId, {
      paneId,
      ...(cwd !== undefined ? { cwd } : {}),
      ...(tabId !== undefined ? { tabId } : {}),
      ...(workspaceId !== undefined ? { workspaceId } : {}),
      seenInLive: true,
      closedAt: now(),
    });
    closedPublicPanes.delete(paneId);
    pruneClosed();
  };

  const isKnownPrivatePane = (paneId: string): boolean => {
    if (isFapTarget(paneId)) return true;
    if (livePanes.get(paneId)?.ownerOnly === true) return true;
    if (markedPrivatePanes.has(paneId)) return true;
    if (closedPrivatePanes.has(paneId)) return true;
    if (options.extraPrivatePanes?.().has(paneId) === true) return true;
    return false;
  };

  const knownPrivatePaneIds = (): ReadonlySet<string> => {
    const ids = new Set<string>();
    for (const [paneId, info] of livePanes) {
      if (info.ownerOnly) ids.add(paneId);
    }
    for (const paneId of markedPrivatePanes.keys()) ids.add(paneId);
    for (const paneId of closedPrivatePanes.keys()) ids.add(paneId);
    const extra = options.extraPrivatePanes?.();
    if (extra !== undefined) {
      for (const paneId of extra) ids.add(paneId);
    }
    return ids;
  };

  const observePanes = (panes: readonly ObservedPaneLike[]): void => {
    const present = new Set<string>();
    for (const pane of panes) present.add(pane.pane_id);

    // Move disappeared live panes into closed retention (private stays private; public stays known-public for exit alerts).
    for (const [paneId, prev] of livePanes) {
      if (present.has(paneId)) continue;
      if (prev.ownerOnly || markedPrivatePanes.has(paneId) || options.extraPrivatePanes?.().has(paneId) === true) {
        retainClosedPrivate(paneId, {
          ...(prev.cwd !== undefined ? { cwd: prev.cwd } : {}),
          ...(prev.tabId !== undefined ? { tabId: prev.tabId } : {}),
          ...(prev.workspaceId !== undefined ? { workspaceId: prev.workspaceId } : {}),
        });
        markedPrivatePanes.delete(paneId);
      } else if (!closedPrivatePanes.has(paneId)) {
        closedPublicPanes.delete(paneId);
        closedPublicPanes.set(paneId, now());
      }
    }

    // Move marked panes that were already seen in a live snapshot and have now disappeared into closed-private retention.
    for (const [paneId, rec] of [...markedPrivatePanes]) {
      if (rec.seenInLive && !present.has(paneId)) {
        retainClosedPrivate(paneId, rec);
        markedPrivatePanes.delete(paneId);
      }
    }

    livePanes.clear();
    for (const pane of panes) {
      const marked = markedPrivatePanes.get(pane.pane_id);
      const closed = closedPrivatePanes.get(pane.pane_id);
      const extraPrivate = options.extraPrivatePanes?.().has(pane.pane_id) === true;
      const ownerOnly = pane.fap_owner_only === true || marked !== undefined || closed !== undefined || extraPrivate;
      const cwd = pane.foreground_cwd || pane.cwd || marked?.cwd || closed?.cwd;
      const tabId = pane.tab_id ?? marked?.tabId ?? closed?.tabId;
      const workspaceId = pane.workspace_id ?? marked?.workspaceId ?? closed?.workspaceId;
      if (marked !== undefined) marked.seenInLive = true;
      if (ownerOnly) closedPublicPanes.delete(pane.pane_id);
      livePanes.set(pane.pane_id, {
        paneId: pane.pane_id,
        ownerOnly,
        ...(cwd ? { cwd } : {}),
        ...(tabId ? { tabId } : {}),
        ...(workspaceId ? { workspaceId } : {}),
      });
    }
    snapshotSynced = true;
    pruneClosed();
  };

  const observeSnapshot = (snapshot: ObservedSnapshotLike): void => {
    if (snapshot.workspaces !== undefined) {
      liveWorkspaceCheckouts.clear();
      for (const ws of snapshot.workspaces) {
        if (ws.worktree?.checkout_path) {
          liveWorkspaceCheckouts.set(ws.workspace_id, ws.worktree.checkout_path);
        }
      }
    }
    observePanes(snapshot.panes);
  };

  const readAuthoritativeSnapshot = async (): Promise<SessionSnapshot> => {
    const snap = await (options.readSnapshot ?? sessionSnapshot)();
    observeSnapshot(snap);
    return snap;
  };

  const tryRefresh = async (): Promise<boolean> => {
    try {
      await readAuthoritativeSnapshot();
      return true;
    } catch {
      return false;
    }
  };

  const collectPrivateCwds = (): string[] => {
    const cwds = new Set<string>();
    for (const info of livePanes.values()) {
      if (info.ownerOnly && info.cwd) cwds.add(info.cwd);
    }
    for (const rec of markedPrivatePanes.values()) {
      if (rec.cwd) cwds.add(rec.cwd);
    }
    for (const rec of closedPrivatePanes.values()) {
      if (rec.cwd) cwds.add(rec.cwd);
    }
    return [...cwds];
  };

  const collectVisibleCwds = (): string[] => {
    const cwds = new Set<string>();
    for (const info of livePanes.values()) {
      if (!info.ownerOnly && info.cwd) cwds.add(info.cwd);
    }
    return [...cwds];
  };

  const authorizePaneId = async (paneId: string): Promise<boolean> => {
    if (isKnownPrivatePane(paneId)) return false;
    const known = livePanes.get(paneId);
    if (snapshotSynced && known !== undefined && !known.ownerOnly) return true;
    // Unknown pane or unsynced state: refresh authoritative live snapshot and fail CLOSED on any failure or absence.
    const refreshed = await tryRefresh();
    if (!refreshed) return false;
    if (isKnownPrivatePane(paneId)) return false;
    const after = livePanes.get(paneId);
    return after !== undefined && !after.ownerOnly;
  };

  const isPrivatePane = async (paneId: string): Promise<boolean> => {
    if (isKnownPrivatePane(paneId)) return true;
    if (snapshotSynced && livePanes.get(paneId)?.ownerOnly === false) return false;
    if (closedPublicPanes.has(paneId)) return false;
    const refreshed = await tryRefresh();
    if (!refreshed) return true; // Fail closed on lookup failure!
    if (isKnownPrivatePane(paneId)) return true;
    if (livePanes.get(paneId)?.ownerOnly === false) return false;
    if (closedPublicPanes.has(paneId)) return false;
    return true; // Fail closed on unknown pane!
  };

  const redactSnapshot = <S extends SessionSnapshot>(snapshot: S, extraHidden?: ReadonlySet<string>): S => {
    observeSnapshot(snapshot);
    const hidden = new Set(knownPrivatePaneIds());
    if (extraHidden !== undefined) {
      for (const id of extraHidden) hidden.add(id);
    }
    return redactOwnerOnlySnapshot(snapshot, hidden);
  };

  const redactMachines = (machines: readonly Machine[]): Machine[] => {
    for (const machine of machines) {
      if (machine.id === "local" && machine.snapshot) observeSnapshot(machine.snapshot);
    }
    return redactOwnerOnlyMachines(machines, knownPrivatePaneIds());
  };

  const redactMessage = (message: ServerMessage): ServerMessage | null => {
    if (message.type === "snapshot") {
      const filtered = redactSnapshot(message.snapshot);
      return filtered === message.snapshot ? message : { ...message, snapshot: filtered };
    }
    if ((message.type === "error" || message.type === "input-result") && message.code === FAP_OWNER_ONLY_CODE) {
      return message;
    }
    const raw = message as unknown as Record<string, unknown>;
    if (typeof raw["pane_id"] === "string" && isKnownPrivatePane(raw["pane_id"])) return null;
    if (message.type === "pane-moved" && (isKnownPrivatePane(message.from) || isKnownPrivatePane(message.to))) return null;
    return message;
  };

  const authorizePanes = async (caller: PaneAccessCaller, paneIds: readonly string[]): Promise<Response | null> => {
    if (!isRestrictedViewer(caller)) return null;
    for (const paneId of paneIds) {
      if (!(await authorizePaneId(paneId))) return ownerOnlyRefusalResponse();
    }
    return null;
  };

  const authorizeTab = async (caller: PaneAccessCaller, tabId: string): Promise<Response | null> => {
    if (!isRestrictedViewer(caller)) return null;
    const hasTab = () => {
      for (const info of livePanes.values()) {
        if (info.tabId === tabId) return true;
      }
      return false;
    };
    if (!snapshotSynced || !hasTab()) {
      if (!(await tryRefresh())) return ownerOnlyRefusalResponse();
    }
    let hasVisible = false;
    for (const info of livePanes.values()) {
      if (info.tabId !== tabId) continue;
      if (info.ownerOnly) return ownerOnlyRefusalResponse();
      hasVisible = true;
    }
    for (const rec of markedPrivatePanes.values()) {
      if (rec.tabId === tabId) return ownerOnlyRefusalResponse();
    }
    // Fail closed if the tab cannot be affirmatively verified as holding visible non-private panes.
    if (!hasVisible) return ownerOnlyRefusalResponse();
    return null;
  };

  const authorizeWorkspaces = async (
    caller: PaneAccessCaller,
    workspaceIds: readonly string[],
    wsOptions?: { readonly destructive?: boolean; readonly checkFolder?: boolean },
  ): Promise<Response | null> => {
    if (!isRestrictedViewer(caller)) return null;
    const needsRefresh = !snapshotSynced || workspaceIds.some((wsId) => {
      for (const info of livePanes.values()) {
        if (info.workspaceId === wsId) return false;
      }
      return true;
    });
    if (needsRefresh) {
      if (!(await tryRefresh())) return ownerOnlyRefusalResponse();
    }

    const privateCwds = collectPrivateCwds();
    const visibleCwds = collectVisibleCwds();

    for (const workspaceId of workspaceIds) {
      let liveVisibleCount = 0;
      let livePrivateCount = 0;
      const wsVisibleCwds: string[] = [];
      const wsPrivateCwds: string[] = [];
      for (const info of livePanes.values()) {
        if (info.workspaceId !== workspaceId) continue;
        if (info.ownerOnly) {
          livePrivateCount += 1;
          if (info.cwd) wsPrivateCwds.push(info.cwd);
        } else {
          liveVisibleCount += 1;
          if (info.cwd) wsVisibleCwds.push(info.cwd);
        }
      }
      for (const rec of markedPrivatePanes.values()) {
        if (rec.workspaceId === workspaceId) {
          livePrivateCount += 1;
          if (rec.cwd) wsPrivateCwds.push(rec.cwd);
        }
      }
      if (wsOptions?.destructive === true) {
        if (livePrivateCount > 0) return ownerOnlyRefusalResponse();
        if (liveVisibleCount === 0) return ownerOnlyRefusalResponse();
        continue;
      }
      if (liveVisibleCount === 0) return ownerOnlyRefusalResponse();
      if (wsOptions?.checkFolder === true) {
        const checkout = liveWorkspaceCheckouts.get(workspaceId);
        if (checkout !== undefined && isPathWithinOwnerOnlyCwd(checkout, privateCwds, visibleCwds)) {
          return ownerOnlyRefusalResponse();
        }
        if (livePrivateCount > 0 && wsVisibleCwds.length === 0 && wsPrivateCwds.some((cwd) => isPathWithinOwnerOnlyCwd(cwd, privateCwds, visibleCwds))) {
          return ownerOnlyRefusalResponse();
        }
      }
    }
    return null;
  };

  const authorizeFilePath = async (
    caller: PaneAccessCaller,
    finalPath: string,
    context?: { readonly paneId?: string | null; readonly workspaceId?: string | null },
  ): Promise<Response | null> => {
    if (!isRestrictedViewer(caller)) return null;
    if (context?.paneId) {
      const denied = await authorizePanes(caller, [context.paneId]);
      if (denied !== null) return denied;
    }
    if (context?.workspaceId) {
      const denied = await authorizeWorkspaces(caller, [context.workspaceId], { destructive: false, checkFolder: true });
      if (denied !== null) return denied;
    }
    if (!snapshotSynced) {
      if (!(await tryRefresh())) return ownerOnlyRefusalResponse();
    }
    const privateCwds = collectPrivateCwds();
    if (privateCwds.length === 0) return null;
    const visibleCwds = collectVisibleCwds();
    if (isPathWithinOwnerOnlyCwd(finalPath, privateCwds, visibleCwds)) {
      return ownerOnlyRefusalResponse();
    }
    return null;
  };

  return {
    isRestricted: isRestrictedViewer,
    observeSnapshot,
    observePanes,
    markPrivatePane(paneId, meta = {}) {
      closedPublicPanes.delete(paneId);
      const existing = livePanes.get(paneId);
      const cwd = meta.cwd ?? existing?.cwd;
      const tabId = meta.tabId ?? existing?.tabId;
      const workspaceId = meta.workspaceId ?? existing?.workspaceId;
      markedPrivatePanes.set(paneId, {
        paneId,
        ...(cwd !== undefined ? { cwd } : {}),
        ...(tabId !== undefined ? { tabId } : {}),
        ...(workspaceId !== undefined ? { workspaceId } : {}),
        seenInLive: existing !== undefined,
        closedAt: null,
      });
      if (existing !== undefined) {
        livePanes.set(paneId, {
          paneId,
          ownerOnly: true,
          ...(cwd !== undefined ? { cwd } : {}),
          ...(tabId !== undefined ? { tabId } : {}),
          ...(workspaceId !== undefined ? { workspaceId } : {}),
        });
      }
    },
    markPaneClosed(paneId) {
      const live = livePanes.get(paneId);
      const marked = markedPrivatePanes.get(paneId);
      const extraPrivate = options.extraPrivatePanes?.().has(paneId) === true;
      if (live?.ownerOnly === true || marked !== undefined || closedPrivatePanes.has(paneId) || extraPrivate) {
        const cwd = live?.cwd ?? marked?.cwd;
        const tabId = live?.tabId ?? marked?.tabId;
        const workspaceId = live?.workspaceId ?? marked?.workspaceId;
        retainClosedPrivate(paneId, {
          ...(cwd !== undefined ? { cwd } : {}),
          ...(tabId !== undefined ? { tabId } : {}),
          ...(workspaceId !== undefined ? { workspaceId } : {}),
        });
        livePanes.delete(paneId);
        markedPrivatePanes.delete(paneId);
        return;
      }
      if (live !== undefined) {
        closedPublicPanes.delete(paneId);
        closedPublicPanes.set(paneId, now());
        livePanes.delete(paneId);
        pruneClosed();
      }
    },
    paneMoved(from, to) {
      const live = livePanes.get(from);
      const marked = markedPrivatePanes.get(from);
      const closed = closedPrivatePanes.get(from);
      const extraPrivate = options.extraPrivatePanes?.().has(from) === true;
      if (live?.ownerOnly === true || marked !== undefined || closed !== undefined || extraPrivate) {
        const cwd = live?.cwd ?? marked?.cwd ?? closed?.cwd;
        const tabId = live?.tabId ?? marked?.tabId ?? closed?.tabId;
        const workspaceId = live?.workspaceId ?? marked?.workspaceId ?? closed?.workspaceId;
        const meta: PrivatePaneMeta = {
          ...(cwd !== undefined ? { cwd } : {}),
          ...(tabId !== undefined ? { tabId } : {}),
          ...(workspaceId !== undefined ? { workspaceId } : {}),
        };
        retainClosedPrivate(from, meta);
        livePanes.delete(from);
        markedPrivatePanes.delete(from);
        closedPublicPanes.delete(to);
        markedPrivatePanes.set(to, { paneId: to, ...meta, seenInLive: false, closedAt: null });
        return;
      }
      if (live !== undefined) {
        closedPublicPanes.set(from, now());
        livePanes.delete(from);
        livePanes.set(to, { ...live, paneId: to });
        pruneClosed();
      }
    },
    resetForHerdrReplace() {
      livePanes.clear();
      liveWorkspaceCheckouts.clear();
      markedPrivatePanes.clear();
      closedPublicPanes.clear();
      snapshotSynced = false;
    },
    isKnownPrivatePane,
    isPrivatePane,
    knownPrivatePaneIds,
    redactSnapshot,
    redactMachines,
    redactMessage,
    authorizePaneId,
    authorizePanes,
    authorizeTab,
    authorizeWorkspaces,
    authorizeFilePath,
    readAuthoritativeSnapshot,
  };
}

/**
 * WeakMap keyed by `SocketData` so restricted-viewer socket filtering stays completely outside
 * `apps/host/core/connections.ts#lease` (keeping `connections.ts#lease` byte-identical to `origin/main`).
 */
const restrictedSockets = new WeakMap<object, PaneAccess>();

export function markRestrictedSocket<T extends object>(data: T, paneAccess: PaneAccess): T {
  restrictedSockets.set(data, paneAccess);
  return data;
}

export function isRestrictedSocket(data: object): boolean {
  return restrictedSockets.has(data);
}

export function restrictedSocketAccess(data: object): PaneAccess | undefined {
  return restrictedSockets.get(data);
}

/** Filters or drops outgoing WebSocket frames carrying private pane snapshots or live events for restricted sockets. */
export function projectRestrictedMessage(data: object, message: ServerMessage): ServerMessage | null {
  const paneAccess = restrictedSockets.get(data);
  if (paneAccess === undefined) return message;
  return paneAccess.redactMessage(message);
}
