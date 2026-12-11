import { describe, expect, it } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import type { Access } from "../access/access.ts";
import {
  createPaneAccess,
  expandWorkspaceCloseGroup,
  findLayoutNeighbor,
  isRestrictedViewer,
  PEER_BRIDGE_HEADER,
  redactOwnerOnlySnapshot,
} from "./pane-access.ts";

function makeSnapshot(overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    version: "0.1.23",
    protocol: 22,
    workspaces: [
      {
        workspace_id: "ws-1",
        label: "Main",
        number: 1,
        active_tab_id: "tab-1",
        agent_status: "blocked",
        focused: false,
        pane_count: 2,
        tab_count: 1,
      },
    ],
    tabs: [
      {
        tab_id: "tab-1",
        workspace_id: "ws-1",
        label: "Tab 1",
        number: 1,
        agent_status: "blocked",
        focused: false,
        pane_count: 2,
      },
    ],
    panes: [
      {
        pane_id: "pane-pub",
        terminal_id: "pane-pub",
        workspace_id: "ws-1",
        tab_id: "tab-1",
        agent: "claude",
        agent_status: "idle",
        cwd: "/tmp/public",
        foreground_cwd: "/tmp/public",
        title: "public",
        terminal_title: "public",
        label: null,
        focused: false,
        revision: 1,
        parent_pane_id: "pane-priv",
      },
      {
        pane_id: "pane-priv",
        terminal_id: "pane-priv",
        workspace_id: "ws-1",
        tab_id: "tab-1",
        agent: "claude",
        agent_status: "blocked",
        cwd: "/tmp/secret",
        foreground_cwd: "/tmp/secret",
        title: "secret",
        terminal_title: "secret",
        label: null,
        focused: true,
        revision: 1,
        fap_owner_only: true,
        fap_thread: "thr-1",
        fap_handoff_mode: "takeover",
      },
    ],
    layouts: [
      {
        workspace_id: "ws-1",
        tab_id: "tab-1",
        area: { x: 0, y: 0, width: 100, height: 100 },
        focused_pane_id: "pane-priv",
        panes: [
          { pane_id: "pane-pub", focused: false, rect: { x: 0, y: 0, width: 50, height: 100 } },
          { pane_id: "pane-priv", focused: true, rect: { x: 50, y: 0, width: 50, height: 100 } },
        ],
        splits: [],
        zoomed: false,
      },
    ],
    agents: [
      { pane_id: "pane-pub", terminal_id: "pane-pub", workspace_id: "ws-1", tab_id: "tab-1", agent: "claude", agent_status: "idle", focused: false, revision: 1 },
      { pane_id: "pane-priv", terminal_id: "pane-priv", workspace_id: "ws-1", tab_id: "tab-1", agent: "claude", agent_status: "blocked", focused: true, revision: 1 },
    ],
    focused_workspace_id: "ws-1",
    focused_tab_id: "tab-1",
    focused_pane_id: "pane-priv",
    ...overrides,
  } as SessionSnapshot;
}

const OWNER_LOCAL: Access = { level: "full", via: "local", role: "drive" };
const OWNER_TOKEN: Access = { level: "full", via: "token", role: "drive" };
const OPEN_VISITOR: Access = { level: "full", via: "open", role: "drive" };
const PORTAL_VISITOR: Access = { level: "full", via: "portal", role: "drive" };
const UNAUTH: Access = { level: "none", reason: "token_required" };

describe("PaneAccess single authority", () => {
  it("classifies restricted viewers including peer bridges while allowing direct owners (Item 3)", () => {
    // Direct owners (including browser requests carrying the x-herdr-machine CSRF header) are unrestricted.
    expect(isRestrictedViewer({ access: OWNER_LOCAL })).toBe(false);
    expect(isRestrictedViewer({ access: OWNER_TOKEN, headers: { "x-herdr-machine": "1" } })).toBe(false);

    // Open LAN, Portal (even with drive), unauthenticated, SSH/local bridges, peer-bridge header, and vouched peer PCs are restricted.
    expect(isRestrictedViewer({ access: OPEN_VISITOR })).toBe(true);
    expect(isRestrictedViewer({ access: PORTAL_VISITOR })).toBe(true);
    expect(isRestrictedViewer({ access: UNAUTH })).toBe(true);
    expect(isRestrictedViewer({ access: OWNER_TOKEN, bridgeAuthorized: true })).toBe(true);
    expect(isRestrictedViewer({ access: UNAUTH, bridgeAuthorized: true })).toBe(true);
    expect(isRestrictedViewer({ access: OWNER_TOKEN, headers: { [PEER_BRIDGE_HEADER]: "1" } })).toBe(true);
    expect(isRestrictedViewer({ access: OWNER_TOKEN, vouchedPeerPc: true })).toBe(true);
  });

  it("fails closed when snapshot lookup fails or pane ID cannot be affirmatively classified as non-private (Item 1)", async () => {
    const failingAccess = createPaneAccess({
      readSnapshot: async () => { throw new Error("herdr unavailable"); },
    });
    expect(await failingAccess.isPrivatePane("pane-unknown")).toBe(true);
    expect(await failingAccess.authorizePaneId("pane-unknown")).toBe(false);
    const denied = await failingAccess.authorizePanes({ access: PORTAL_VISITOR }, ["pane-unknown"]);
    expect(denied?.status).toBe(403);
    // Unrestricted owner is immediately allowed without needing snapshot classification.
    expect(await failingAccess.authorizePanes({ access: OWNER_LOCAL }, ["pane-unknown"])).toBeNull();

    const liveAccess = createPaneAccess({
      readSnapshot: async () => makeSnapshot(),
    });
    // Affirmatively classified live public pane is allowed.
    expect(await liveAccess.authorizePanes({ access: PORTAL_VISITOR }, ["pane-pub"])).toBeNull();
    // Private pane is denied.
    expect((await liveAccess.authorizePanes({ access: PORTAL_VISITOR }, ["pane-priv"]))?.status).toBe(403);
    // Unknown pane ID not in authoritative live snapshot is denied fail-closed.
    expect((await liveAccess.authorizePanes({ access: PORTAL_VISITOR }, ["pane-does-not-exist"]))?.status).toBe(403);
  });

  it("retains private pane classification across close for exit alerts, push, webhook, WS, and seen (Item 4)", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "ovis-pane-access-close-"));
    const secretDir = join(tmp, "secret");
    const publicDir = join(tmp, "public");
    mkdirSync(secretDir, { recursive: true });
    mkdirSync(publicDir, { recursive: true });
    const secretFile = join(secretDir, "creds.txt");
    writeFileSync(secretFile, "top-secret", "utf8");
    const linkInPublic = join(publicDir, "leak-link.txt");
    symlinkSync(secretFile, linkInPublic);

    try {
      let currentSnap = makeSnapshot({
        panes: makeSnapshot().panes.map((p) =>
          p.pane_id === "pane-priv"
            ? { ...p, cwd: secretDir, foreground_cwd: secretDir }
            : { ...p, cwd: publicDir, foreground_cwd: publicDir },
        ),
      });
      const access = createPaneAccess({ readSnapshot: async () => currentSnap });
      access.observeSnapshot(currentSnap);

      // Symlink in public dir pointing into private cwd resolves realpath and is refused!
      expect((await access.authorizeFilePath({ access: PORTAL_VISITOR }, linkInPublic))?.status).toBe(403);

      // Now close BOTH panes (private and public) and remove them from subsequent snapshots.
      access.markPaneClosed("pane-priv");
      access.markPaneClosed("pane-pub");
      currentSnap = makeSnapshot({ panes: [], agents: [], tabs: [], workspaces: [], layouts: [] });
      access.observeSnapshot(currentSnap);

      // Private pane STAYS private after close: push/webhook/seen/WS pane-exited and closed cwd stay protected!
      expect(access.isKnownPrivatePane("pane-priv")).toBe(true);
      expect(await access.isPrivatePane("pane-priv")).toBe(true);
      expect(access.redactMessage({ type: "pane-exited", pane_id: "pane-priv" })).toBeNull();
      expect((await access.authorizeFilePath({ access: PORTAL_VISITOR }, secretFile))?.status).toBe(403);

      // Ordinary pane that was affirmatively observed non-private before close still allows exit alerts!
      expect(access.isKnownPrivatePane("pane-pub")).toBe(false);
      expect(await access.isPrivatePane("pane-pub")).toBe(false);
      expect(access.redactMessage({ type: "pane-exited", pane_id: "pane-pub" })).toEqual({ type: "pane-exited", pane_id: "pane-pub" });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("strips hidden parent_pane_id and recomputes mixed-tab and workspace rollUp status (Small #4)", () => {
    const snap = makeSnapshot();
    const redacted = redactOwnerOnlySnapshot(snap);
    expect(redacted.panes.map((p) => p.pane_id)).toEqual(["pane-pub"]);
    expect("parent_pane_id" in redacted.panes[0]!).toBe(false);
    expect(redacted.tabs[0]).toMatchObject({ tab_id: "tab-1", pane_count: 1, agent_status: "idle" });
    expect(redacted.workspaces[0]).toMatchObject({ workspace_id: "ws-1", pane_count: 1, agent_status: "idle" });
    expect(redacted.focused_pane_id).toBeNull();
  });

  it("resolves directional layout neighbors and sibling close groups accurately (Item 2)", () => {
    const snap = makeSnapshot();
    expect(findLayoutNeighbor(snap, "pane-pub", "right")).toBe("pane-priv");
    expect(findLayoutNeighbor(snap, "pane-pub", "left")).toBeNull();

    const groupSnap = makeSnapshot({
      workspaces: [
        { workspace_id: "ws-main", label: "Repo", number: 1, active_tab_id: "t1", agent_status: "idle", focused: false, pane_count: 1, tab_count: 1, worktree: { repo_key: "repo-a", is_linked_worktree: false, checkout_path: "/tmp/repo", branch: "main", label: "main" } },
        { workspace_id: "ws-wt-secret", label: "WT", number: 2, active_tab_id: "t2", agent_status: "working", focused: false, pane_count: 1, tab_count: 1, worktree: { repo_key: "repo-a", is_linked_worktree: true, checkout_path: "/tmp/repo-wt", branch: "feat", label: "feat" } },
        { workspace_id: "ws-other", label: "Other", number: 3, active_tab_id: "t3", agent_status: "idle", focused: false, pane_count: 1, tab_count: 1 },
      ] as SessionSnapshot["workspaces"],
    });
    expect(expandWorkspaceCloseGroup(groupSnap, "ws-main", false)).toEqual(["ws-main"]);
    expect(expandWorkspaceCloseGroup(groupSnap, "ws-main", true)).toEqual(["ws-main", "ws-wt-secret"]);
  });
});
