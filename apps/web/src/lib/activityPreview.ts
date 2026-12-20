import { browserLabel } from "./webPanel.ts";
import { sidebarAgents } from "../../../../packages/protocol/agent-roster.ts";
import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import type { BrowserPanel, BrowserPanelOwner, BrowserShare } from "../../../../packages/protocol/browser-panel.ts";
import type { BrowserControl, ControlAgent, ControlState } from "../../../../packages/protocol/browser-control.ts";
import type { HerdrPane, PaneReadResult, SessionSnapshot, TabInfo } from "../../../../packages/protocol/protocol.ts";

export interface ActivityPane {
  machineId: string;
  pane: HerdrPane;
  kind: string | null;
  name: string | null;
  tab: TabInfo;
  index: number;
  part: number | null;
  key: string;
}

/** A list never looks at the selected terminal's contents to find an agent. */
export function activityPanes(snapshot: SessionSnapshot, workspace: string, machineId: string = LOCAL_MACHINE): ActivityPane[] {
  if (!snapshot.herdr_lifetime || !snapshot.workspaces.some(row => row.workspace_id === workspace)) return [];
  const agents = new Map(sidebarAgents(snapshot).map(row => [row.pane.pane_id, row]));
  const tabs = snapshot.tabs.filter(tab => tab.workspace_id === workspace);
  const seen = new Set<string>();
  return tabs.flatMap((tab, index) => {
    const inTab = snapshot.panes.filter(pane => pane.workspace_id === workspace && pane.tab_id === tab.tab_id
      && pane.terminal_id && !pane.restore_error);
    return inTab.flatMap((pane, part) => {
      if (seen.has(pane.pane_id)) return [];
      seen.add(pane.pane_id);
      const entry = agents.get(pane.pane_id);
      const kind = entry?.canonicalAgent ?? null;
      const key = JSON.stringify([machineId, snapshot.herdr_lifetime, workspace, tab.tab_id, pane.pane_id,
        pane.terminal_id, kind, pane.agent_session?.selection ?? pane.agent_session?.value]);
      return [{ machineId, pane, tab, kind, name: entry?.agentLabel ?? null, index: index + 1,
        part: inTab.length > 1 ? part + 1 : null, key }];
    });
  });
}

export function currentActivityPane(snapshot: SessionSnapshot | null | undefined, initial: SessionSnapshot, row: ActivityPane): boolean {
  if (!snapshot?.herdr_lifetime || snapshot.herdr_lifetime !== initial.herdr_lifetime) return false;
  const { workspace_id, pane_id, tab_id } = row.pane;
  if (!activityPanes(snapshot, workspace_id, row.machineId).some(candidate => candidate.key === row.key)) return false;
  const layout = snapshot.layouts?.find(item => item.tab_id === tab_id);
  return (!layout?.zoomed || layout.focused_pane_id === pane_id)
    && (!layout?.panes.length || layout.panes.some(item => item.pane_id === pane_id));
}

function matches(panes: ActivityPane[], ref: BrowserPanelOwner | ControlAgent): ActivityPane | undefined {
  return panes.find(({ pane }) => pane.pane_id === ref.pane_id && pane.tab_id === ref.tab_id && pane.terminal_id === ref.terminal_id);
}

export function pageOwner(panes: ActivityPane[], panel: BrowserPanel): ActivityPane | undefined {
  if (panel.machine_id !== panes[0]?.machineId || (panel.shared && panel.machine_id !== LOCAL_MACHINE)) return;
  for (const owner of panel.owners) {
    const row = matches(panes, owner);
    if (row) return row;
  }
  return;
}

export interface ActivityPage {
  id: string;
  dedicated?: boolean;
  shared?: BrowserShare;
  source: ActivityPane;
  owner: ActivityPane;
  holder: BrowserControl["holder"];
  target: string;
  started: number;
  site: string;
  frame?: string | undefined;
}

/** Only a current, explicitly shared page may stand beside its source pane. */
export function sharedActivityPage(panes: ActivityPane[], panel: BrowserPanel): ActivityPage | null {
  const ref = panel.shared;
  if (!ref || panel.machine_id !== LOCAL_MACHINE) return null;
  const source = panes.find(row => row.pane.pane_id === ref.paneId && row.pane.terminal_id === ref.terminalId
    && row.pane.workspace_id === ref.workspaceId && row.pane.tab_id === ref.tabId);
  if (!source) return null;
  const dedicated = panel.owners.find(o => o.placement === "tab");
  const tab = dedicated && matches(panes, dedicated);
  const owner = tab && !tab.part && !tab.pane.agent ? tab : panel.owners.some(o => matches(panes, o) === source) ? source : undefined;
  if (!owner) return null;
  return { id: panel.id, source, owner, shared: ref, dedicated: !!tab && owner === tab, holder: "agent",
    site: "", target: panel.id, started: panel.opened_at };
}

/** A browser can stand beside a different pane. Its controller and its destination must both belong here. */
export function activityPage(panes: ActivityPane[], panel: BrowserPanel, state: ControlState): ActivityPage | null {
  const { control, frame } = state;
  if (!control || control.machine_id !== LOCAL_MACHINE || control.panel_id !== panel.id || panel.browser !== control.browser || !control.target_id) return null;
  const source = matches(panes, control.agent);
  if (!source) return null;
  const dedicated = panel.owners.flatMap(item => {
    const row = item.placement === "tab" ? matches(panes, item) : undefined;
    return row && !row.part && !row.pane.agent ? [row] : [];
  })[0];
  const owner = dedicated ?? (panel.owners.some(item => matches(panes, item) === source) ? source : pageOwner(panes, panel));
  if (!owner || panel.machine_id !== source.machineId || owner.machineId !== source.machineId) return null;
  let site = "";
  try {
    const url = new URL(control.url);
    if (url.protocol === "https:" || url.protocol === "http:") site = url.host;
  } catch { /* An about:blank or malformed address is never shown. */ }
  return { id: panel.id, source, owner, dedicated: !!dedicated, holder: control.holder, site: browserLabel(site, panel.browser), target: control.target_id, started: control.started_at,
    frame: frame?.data?.startsWith("data:image/jpeg;base64,") ? frame.data : undefined };
}

export function sameBrowser(page: ActivityPage, state: ControlState): boolean {
  const { control } = state;
  if (!control || control.machine_id !== LOCAL_MACHINE || control.panel_id !== page.id
    || control.target_id !== page.target || control.started_at !== page.started) return false;
  const { agent } = control;
  const { pane } = page.source;
  return pane.tab_id === agent.tab_id && pane.pane_id === agent.pane_id && pane.terminal_id === agent.terminal_id;
}

/** The current screen only. Render inert, bounded text, without trailing TUI padding or separator rows. */
export function visibleExcerpt(pane: HerdrPane, read: PaneReadResult): string | null {
  if (read.pane_id !== pane.pane_id || read.tab_id !== pane.tab_id || read.workspace_id !== pane.workspace_id
    || read.source !== "visible" || read.format !== "text" || typeof read.text !== "string") return null;
  const lines: string[] = [];
  for (const raw of read.text.slice(-16_384).split("\n").reverse()) {
    const line = raw.replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, "").trimEnd();
    if (!line || /^[\s─━═│┼╭╮╯╰┌┐└┘┬┴├┤╔╗╝╚-]+$/u.test(line)) continue;
    lines.unshift(line.slice(0, 256));
    if (lines.length === 6) break;
  }
  return lines.join("\n");
}
