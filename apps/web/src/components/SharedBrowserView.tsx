import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { Expand, Eye, Mouse, Square } from "lucide-react";
import { host } from "../lib/host.ts";
import type { BrowserPanelSlotProps } from "./BrowserPanelSlot.tsx";
import { WebPanel } from "./WebPanel.tsx";
import { browserPanels } from "../lib/browserPanels.ts";
import { OpenAsTab } from "./BrowserControlView.tsx";
import { previewQueue, useActivityRead } from "../lib/activityReads.ts";
import { useT } from "../lib/i18n.ts";
import { readSharedPage } from "../lib/sharedBrowser.ts";
import { usePageVisible } from "../lib/visibility.ts";
import { stopTabCapture, useLocalScroll } from "../lib/tabCapture.ts";

/** The browser receives a trusted wheel event directly on the selected image, after a
 * source-side gesture and its own permission prompt. Never synthesize or relay an event. */
function LocalScroll({ id, image }: { id: string; image: RefObject<HTMLImageElement | null> }) {
  const t = useT();
  const local = useLocalScroll(id);
  const [mode, setMode] = useState<"off" | "requesting" | "on" | "failed">("off");
  const key = useRef(Symbol());
  useEffect(() => {
    if (!local) return;
    const token = key.current;
    return () => {
      if (local.owner !== token) return;
      delete local.owner;
      void local.handle.forwardWheel(null).catch(() => undefined);
    };
  }, [local]);
  if (!local) return <span title={t("View only")} className="inline-flex items-center text-text-dim"><Eye size={15} aria-hidden="true" /><span className="sr-only">{t("View only")}</span></span>;
  const active = mode === "on" && local.owner === key.current;
  const label = active ? t("Stop scrolling the original tab") : t("Scroll the original tab");
  const change = async () => {
    if (!image.current || mode === "requesting") return;
    setMode("requesting");
    local.owner = key.current;
    try {
      await local.handle.forwardWheel(active ? null : image.current);
      if (local.owner !== key.current) {
        if (!local.owner) void local.handle.forwardWheel(null).catch(() => undefined);
        return;
      }
      if (active) delete local.owner;
      setMode(active ? "off" : "on");
    } catch {
      if (local.owner === key.current) {
        delete local.owner;
        if (active) stopTabCapture();
        setMode("failed");
      }
    }
  };
  return <>
    <button type="button" className="icon-button aria-pressed:text-accent" title={label} aria-label={label}
      disabled={mode === "requesting"} aria-pressed={active} onClick={() => { void change(); }}><Mouse size={15} aria-hidden="true" /></button>
    {mode === "failed" && <span role="alert" className="text-text-dim">{t("Scroll permission unavailable")}</span>}
  </>;
}

/** Published tabs cannot be navigated or driven by the viewer. A stale document key alone
 * never draws a frame, and closing this view never closes the page the publisher owns. */
export function SharedBrowserView({ panelId, page, hidden, watching, live, inView = true, pane, machines,
  machineId, close, docked, covered, panelStart }: BrowserPanelSlotProps) {
  const t = useT();
  const visible = usePageVisible();
  const [queue] = useState(() => previewQueue(1));
  const frame = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const [ending, setEnding] = useState<"ready" | "busy" | "error">("ready");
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
  const revoke = async () => {
    if (!panel || !read || !ref || ending === "busy") return;
    setEnding("busy");
    try {
      await host.browser.close(panel.id);
      await browserPanels.readAgain();
    } catch { setEnding("error"); }
  };
  const tools = <div className="inline-flex items-center gap-[var(--space-1)]" data-browser-share={ref?.source}>
    {read && panel && image && <LocalScroll key={panel.id} id={panel.id} image={imageRef} />}
    {image && read && document.fullscreenEnabled && <button type="button" className="icon-button" aria-label={t("Expand screen")} title={t("Expand screen")}
      onClick={() => { void frame.current?.requestFullscreen().catch(() => {}); }}><Expand size={15} aria-hidden="true" /></button>}
    {panel && read && owner?.placement !== "tab" && <OpenAsTab panelId={panel.id} compact />}
    {read && <button type="button" className="icon-button" title={t("Stop sharing on all devices")} aria-label={t("Stop sharing on all devices")}
      disabled={ending === "busy"} onClick={() => { void revoke(); }}><Square size={13} aria-hidden="true" /></button>}
    {ending === "error" && <span role="alert">{t("Could not stop sharing")}</span>}
  </div>;
  return <WebPanel url={page} docked={docked} covered={covered} onClose={() => close()} panelStart={panelStart}
    controls={tools} frame={null} notice={image && read
      ? <div ref={frame} className="h-full w-full min-h-0 overflow-hidden bg-surface-canvas">
        <img ref={imageRef} className="browser-shared-frame block h-full w-full min-h-0 select-none object-contain"
          alt={ref?.source === "computer" ? t("Computer view") : t("Shared tab")} draggable={false} src={image} />
      </div>
      : <p className="m-auto text-sm text-text-dim">{image === undefined && read ? t("Loading…") : t("Preview unavailable")}</p>} />;
}
