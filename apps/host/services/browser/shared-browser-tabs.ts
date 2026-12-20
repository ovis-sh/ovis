import { randomUUID } from "node:crypto";
import {
  MAX_SHARED_JPEG, sharedTabAddress, type BrowserPanel, type BrowserPanelOwner, type BrowserPublisher, type BrowserShare,
} from "../../../../packages/protocol/browser-panel.ts";
import { VIEW_LEASE_MS, VIEW_LIMIT } from "../../../../packages/protocol/fap-views.ts";
import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";

interface Entry {
  panel: BrowserPanel & { shared: BrowserShare };
  generation: string;
  publisher: string;
  seen: number;
  frame: string | null;
  active?: (() => boolean) | undefined;
}

function sourcePane(ref: BrowserShare, roster: SessionSnapshot) {
  if (!ref.lifetime || !ref.terminalId || roster.herdr_lifetime !== ref.lifetime ||
    !roster.workspaces.some(w => w.workspace_id === ref.workspaceId)) return;
  const found = roster.panes.filter(p => p.workspace_id === ref.workspaceId && p.pane_id === ref.paneId
    && p.tab_id === ref.tabId && p.terminal_id === ref.terminalId && !p.restore_error);
  if (found.length !== 1 || (ref.source !== "user" && !found[0]?.agent)) return;
  return found[0];
}

const generation = (pane: HerdrPane) => JSON.stringify([pane.agent, pane.agent_session?.selection ?? pane.agent_session?.value]);

/** A share belongs to one source and one HC generation. It never enters browser-panels.json,
 * the agent control registry, any profile or a port forward. Last view gone means stop publishing. */
export class SharedBrowserTabs {
  private readonly entries = new Map<string, Entry>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly changed: () => void, private readonly now: () => number = Date.now) {}

  private expire() {
    const cutoff = this.now() - VIEW_LEASE_MS;
    for (const [id, entry] of this.entries) if (entry.seen <= cutoff || entry.active?.() === false) this.close(id);
  }

  private remove(id: string) {
    const visible = this.entries.get(id)?.frame;
    this.entries.delete(id);
    if (!this.entries.size) { clearInterval(this.timer); this.timer = undefined; }
    if (visible) this.changed();
  }

  private current(id: string, roster: SessionSnapshot) {
    this.expire();
    const entry = this.entries.get(id);
    if (!entry) return;
    const pane = sourcePane(entry.panel.shared, roster);
    if (!pane || generation(pane) !== entry.generation) { this.remove(id); return; }
    return entry;
  }

  list(): BrowserPanel[] {
    this.expire();
    // Registering a publisher may precede its first capture by several seconds. A blank
    // document must never replace an open page or trigger a failed preview retry.
    return [...this.entries.values()].flatMap(e => e.frame ? [e.panel] : []);
  }

  begin(ref: BrowserShare, roster: SessionSnapshot, active?: () => boolean): BrowserPublisher | null {
    this.expire();
    const pane = sourcePane(ref, roster);
    if (!pane || this.entries.size >= VIEW_LIMIT) return null;
    const id = "bs_" + randomUUID(), publisher = randomUUID();
    const owner: BrowserPanelOwner = { tab_id: pane.tab_id, pane_id: pane.pane_id, terminal_id: pane.terminal_id, placement: "pane" };
    const panel: Entry["panel"] = { id, url: sharedTabAddress(ref.source, id), shared: ref, machine_id: LOCAL_MACHINE, owners: [owner],
      profile: "publisher", runs_in: "source", opened_at: this.now() };
    this.entries.set(id, { panel, publisher, seen: this.now(), generation: generation(pane), frame: null, active });
    this.timer ??= setInterval(() => this.expire(), 1000);
    this.timer.unref?.();
    return { id, publisher };
  }

  /** The publisher grant never travels with a panel or a preview. */
  send(id: string, publisher: unknown, source: BrowserShare["source"], roster: SessionSnapshot, frame: unknown): boolean {
    const entry = this.current(id, roster);
    if (!entry || entry.publisher !== publisher || entry.panel.shared.source !== source) return false;
    if (frame === null) { this.remove(id); return true; }
    if (typeof frame !== "string" || frame.length > MAX_SHARED_JPEG || !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(frame)) return false;
    const first = !entry.frame;
    entry.seen = this.now();
    entry.frame = frame;
    if (first) this.changed();
    return true;
  }

  preview(id: string, roster: SessionSnapshot) {
    const entry = this.current(id, roster);
    return entry && { frame: entry.frame };
  }

  place(id: string, roster: SessionSnapshot, paneId: unknown) {
    const entry = this.current(id, roster);
    if (!entry?.frame) return;
    const { panel } = entry;
    const tabId = roster.panes.find(p => p.pane_id === paneId)?.tab_id;
    const tabs = roster.panes.filter(p => p.tab_id === tabId);
    const pane = tabs[0];
    if (!pane || tabs.length !== 1 || pane.workspace_id !== panel.shared.workspaceId || pane.pane_id !== paneId ||
      !pane.terminal_id || pane.restore_error || pane.agent || tabId === panel.shared.tabId) return;
    if (panel.owners.some(o => o.placement === "tab") || this.list().some(row => row.owners.some(o => o.tab_id === tabId))) return;
    panel.owners = [...panel.owners, { tab_id: pane.tab_id, pane_id: pane.pane_id, terminal_id: pane.terminal_id, placement: "tab" }];
    this.changed();
    return panel;
  }

  close(id: string, tabId?: string): BrowserPanel | null | undefined {
    const panel = this.entries.get(id)?.panel;
    if (!panel) return;
    const left = tabId === undefined ? [] : panel.owners.filter(owner => owner.tab_id !== tabId);
    if (left.length === 0) { this.remove(id); return null; }
    if (left.length !== panel.owners.length) { panel.owners = left; this.changed(); }
    return panel;
  }

  observe(roster: SessionSnapshot | null) {
    for (const [id, entry] of this.entries) {
      if (!roster) { this.remove(id); continue; }
      if (!this.current(id, roster)) continue;
      for (const owner of entry.panel.owners) {
        if (owner.placement !== "tab") continue;
        const panes = roster.panes.filter(p => p.tab_id === owner.tab_id);
        const pane = panes[0];
        if (panes.length !== 1 || !pane || pane.workspace_id !== entry.panel.shared.workspaceId || pane.pane_id !== owner.pane_id
          || pane.terminal_id !== owner.terminal_id || pane.agent || pane.restore_error) this.close(id, owner.tab_id);
      }
    }
  }

  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.entries.clear();
  }
}
