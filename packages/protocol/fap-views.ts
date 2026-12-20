import type { ControlState } from "./browser-control.ts";
import type { FapTerminalTarget } from "./fap-terminal.ts";
import type { HerdrPane } from "./protocol.ts";

/** A display belongs to one running host, terminal and conversation. */
export const displayIdentity = (boot: string, lifetime: string, pane: HerdrPane) =>
  JSON.stringify([boot, lifetime, pane.workspace_id, pane.tab_id, pane.pane_id, pane.terminal_id, pane.agent,
    pane.agent_session?.selection ?? pane.agent_session?.value]);

export const FAP_VIEWS_PATH = "/api/fap/views";
export const VIEW_LIMIT = 4;
export const VIEW_LEASE_MS = 15_000;

/** Only references cross FAP. Display media and the publisher's grant stay outside the thread. */
export interface WorkerViews {
  browser_ref?: { provider: "ovis"; instance_id: string; panel_id: string; control_id: string };
  desktop_ref?: { provider: "ovis"; share_id: string };
  artifact_ref?: { provider: "ovis"; task_id: string };
}

export interface ViewIdentity {
  bootId: string;
  hostId: string;
  thread: string;
}

export interface ViewSnapshot extends WorkerViews {
  name?: string;
  terminal: FapTerminalTarget | null;
  report?: { summary: string; artifacts: readonly string[] };
  preview?: boolean;
  local: boolean;
}

export interface BrowserSnapshot {
  state: ControlState;
}

export interface DisplayMessage {
  peer: string;
  sdp: string;
}

/** A screen belongs to an explicit, local terminal selection without requiring a FAP thread. */
export interface ScreenScope {
  scope: "workspace-screen";
  bootId: string;
  workspaceId: string;
  lifetime: string;
}

export interface ScreenIdentity extends ScreenScope {
  paneId: string;
  tabId: string;
  terminalId: string;
}

export interface SharedScreen extends ScreenIdentity {
  shareId: string;
  preview: boolean;
}

export interface ScreenList { local: boolean; mayShare?: boolean; screens: SharedScreen[] }
