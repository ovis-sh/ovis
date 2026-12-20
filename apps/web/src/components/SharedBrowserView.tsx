import { useState, useSyncExternalStore } from "react";
import { Eye } from "lucide-react";
import type { BrowserPanelSlotProps } from "./BrowserPanelSlot.tsx";
import { WebPanel } from "./WebPanel.tsx";
import { browserPanels } from "../lib/browserPanels.ts";
import { OpenAsTab } from "./BrowserControlView.tsx";
import { previewQueue, useActivityRead } from "../lib/activityReads.ts";
import { useT } from "../lib/i18n.ts";
import { readSharedPage } from "../lib/sharedBrowser.ts";
import { usePageVisible } from "../lib/visibility.ts";

/** Published tabs cannot be navigated or driven by the viewer. A stale document key alone
 * never draws a frame, and closing this view never closes the page the publisher owns. */
export function SharedBrowserView({ panelId, page, hidden, watching, live, inView = true, pane, machines,
  machineId, close, docked, covered, panelStart }: BrowserPanelSlotProps) {
  const t = useT();
  const visible = usePageVisible();
  const [queue] = useState(() => previewQueue(1));
  useSyncExternalStore(browserPanels.subscribe, browserPanels.snapshot, browserPanels.snapshot);
  const panel = browserPanels.list().find(p => p.id === panelId && p.machine_id === machineId && p.url === page);
  const ref = panel?.shared;
  const roster = machines.find(pc => pc.id === machineId)?.snapshot;
  const owner = panel?.owners.find(o => o.pane_id === pane?.pane_id && o.tab_id === pane?.tab_id && o.terminal_id
    && roster?.panes.some(p => p.workspace_id === ref?.workspaceId && p.tab_id === o.tab_id && p.pane_id === o.pane_id && p.terminal_id === o.terminal_id));
  const current = ref && roster?.herdr_lifetime === ref.lifetime && owner && roster.panes.some(p => p.workspace_id === ref.workspaceId
    && p.tab_id === ref.tabId && p.terminal_id === ref.terminalId && p.pane_id === ref.paneId && !p.restore_error);
  const read = !!current && live && !watching && visible && inView && !hidden;
  const image = useActivityRead(queue, JSON.stringify([ref?.bootId, panelId]), read, 550,
    signal => ref && panelId ? readSharedPage(ref.bootId, panelId, signal) : Promise.resolve(null));
  if (!page || hidden) return null;
  const tools = <div className="inline-flex items-center gap-[var(--space-1)]" data-browser-share={ref?.source}>
    <span title={t("View only")} className="inline-flex items-center text-text-dim"><Eye size={15} aria-hidden="true" /><span className="sr-only">{t("View only")}</span></span>
    {panel && read && owner?.placement !== "tab" && <OpenAsTab panelId={panel.id} compact />}
  </div>;
  return <WebPanel url={page} docked={docked} covered={covered} onClose={() => close()} panelStart={panelStart}
    controls={tools} frame={null} notice={image && read
      ? <img className="browser-shared-frame block h-full w-full min-h-0 select-none object-contain" alt={t("Shared tab")} draggable={false} src={image} />
      : <p className="m-auto text-sm text-text-dim">{image === undefined && read ? t("Loading…") : t("Preview unavailable")}</p>} />;
}
