import { createContext, useCallback, useRef } from "react";
import type { BrowserPanel } from "../../../../packages/protocol/browser-panel.ts";
import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { browserPanels } from "./browserPanels.ts";
import { host } from "./host.ts";
import { placeSharedPage } from "./sharedBrowser.ts";

/** A browser tab is a normal HC tab with a single dedicated owner. Splitting it,
 * replacing its terminal or launching an agent must reveal the terminal again. */
export function browserTab(panels: readonly BrowserPanel[], panes: readonly HerdrPane[], machineId: string) {
  const pane = panes[0];
  if (panes.length !== 1 || !pane?.terminal_id || pane.agent || pane.restore_error) return;
  return panels.find(p => p.machine_id === machineId && (machineId === LOCAL_MACHINE || !p.shared) && p.owners.some(owner => owner.placement === "tab"
    && owner.tab_id === pane.tab_id && owner.pane_id === pane.pane_id && owner.terminal_id === pane.terminal_id));
}

/** Each relay/address PC has its own browser registry. Never look for a remote page in the local registry. */
export function displayedBrowserTab(panes: readonly HerdrPane[], machineId: string) {
  if (machineId !== LOCAL_MACHINE && !browserPanels.keptByPc(machineId)) return;
  return browserTab(browserPanels.list(machineId), panes, machineId);
}

export type OpenBrowserTab = (id: string) => Promise<void>;
export const BrowserTabContext = createContext<OpenBrowserTab | null>(null);

/** Add another view of the existing page. Never start a second control, send a key,
 * detach the original page or close a terminal in response to a lost receipt. */
export function useOpenBrowserTab(scope: string | null, workspace: string | undefined, snapshot: SessionSnapshot | null,
  refresh: () => Promise<unknown>, select: (machine: string, pane: string, focus: boolean) => void): OpenBrowserTab | null {
  const seen = useRef({ scope, snapshot });
  seen.current = { scope, snapshot };
  const pending = useRef(false);
  const open = useCallback(async (id: string) => {
    if (pending.current || !workspace || !scope || scope !== seen.current.scope) return;
    pending.current = true;
    try {
      const original = await host.browser.get(id);
      const valid = () => {
        const current = seen.current.snapshot;
        if (seen.current.scope !== scope || !current || original.machine_id !== LOCAL_MACHINE) return false;
        return original.owners.some(owner => current.panes.some(p => p.workspace_id === workspace && !!p.terminal_id
          && p.tab_id === owner.tab_id && p.pane_id === owner.pane_id && p.terminal_id === owner.terminal_id));
      };
      if (!valid()) throw new Error("Browser owner changed");
      const existing = original.owners.find(owner => owner.placement === "tab" && browserTab([original],
        seen.current.snapshot!.panes.filter(p => p.workspace_id === workspace && p.tab_id === owner.tab_id), LOCAL_MACHINE));
      let paneId = existing?.pane_id;
      if (!paneId) {
        const made = await host.workspaces.createTab({ workspace_id: workspace });
        if (!valid() || made.workspace_id !== workspace || !made.pane_id || made.agent_started) throw new Error("Tab changed");
        paneId = made.pane_id;
        const placed = original.shared ? await placeSharedPage(original.shared.bootId, id, paneId)
          : await host.browser.open({ machine_id: LOCAL_MACHINE, pane_id: paneId, url: original.url, placement: "tab", existing_panel_id: id,
            ...(original.browser && { browser: original.browser }) });
        if (placed.id !== id || !placed.owners.some(owner => owner.pane_id === paneId && owner.placement === "tab")) throw new Error("Page changed");
      }
      await Promise.all([browserPanels.readAgain(), refresh()]);
      if (!valid()) return;
      const target = seen.current.snapshot?.panes.find(p => p.pane_id === paneId && p.workspace_id === workspace);
      if (!target || browserTab(browserPanels.list(), seen.current.snapshot!.panes.filter(p => p.tab_id === target.tab_id), LOCAL_MACHINE)?.id !== id) {
        throw new Error("Browser tab is unavailable");
      }
      select(LOCAL_MACHINE, paneId, false);
    } finally { pending.current = false; }
  }, [workspace, scope, refresh, select]);
  return scope ? open : null;
}
