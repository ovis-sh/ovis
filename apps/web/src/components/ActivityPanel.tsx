import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowUpRight, Globe, LayoutGrid, MonitorPlay, PanelRight, PanelsTopLeft, ScreenShare, SquareTerminal, X } from "lucide-react";
import type { OpenBrowserTab } from "../lib/browserTabs.ts";
import { ShareBrowserTab } from "./ShareBrowserTab.tsx";
import { PaneScreen, useScreenAccess, useSharedScreens } from "./ActivityScreens.tsx";
import { agentDisplayName } from "../../../../packages/protocol/agent-names.ts";
import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { activityPanes, currentActivityPane, pageOwner, type ActivityPage, type ActivityPane } from "../lib/activityPreview.ts";
import { previewQueue, readActivityPage, readVisiblePane, useActivityPages, useActivityRead, type PreviewQueue } from "../lib/activityReads.ts";
import { browserPanels } from "../lib/browserPanels.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { useRosterSnapshot, useRosterStore } from "../lib/rosterStore.ts";
import { agyFolderTrust } from "../lib/sidebarAgents.ts";
import { paneStatus, STATUS_WORD } from "../lib/status.ts";
import { tabLabel } from "../lib/tabName.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { usePageVisible } from "../lib/visibility.ts";
import { AgentMark } from "./AgentMark.tsx";
import { UiDialog } from "./ui/Dialog.tsx";
import { UiTooltip, UiTooltipContent, UiTooltipTrigger } from "./ui/Tooltip.tsx";
import { cn } from "./ui/cn.ts";
import "./ActivityPanel.css";

export interface ActivityPanelProps {
  bootId?: string | undefined;
  machineId?: string;
  machineName?: string | undefined;
  snapshot: SessionSnapshot;
  workspace: string;
  current: string | null;
  dock: boolean;
  wide: boolean;
  onClose: () => void;
  onSelect: (paneId: string, page?: ActivityPage) => void;
  openTab?: OpenBrowserTab | null;
}

function stateName(row: ActivityPane, t: Translate) {
  const pane = row.pane;
  if (pane.agent_status === "blocked") {
    if (agyFolderTrust(pane)) return t("Folder trust");
    if (pane.agent_kind === "permission") return t("Needs permission");
    if (pane.agent_kind === "auth") return t("Needs sign-in");
    if (pane.agent_kind === "question") return t("Has a question");
  }
  return t(STATUS_WORD[paneStatus(pane)]);
}

function useInView() {
  const ref = useRef<HTMLButtonElement>(null);
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([change]) => setSeen(change?.isIntersecting === true));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return { ref, seen };
}

interface TileProps {
  heading?: ReactNode;
  row: ActivityPane;
  page?: ActivityPage | undefined;
  current: string | null;
  queue: PreviewQueue;
  peek: boolean;
  open: (row: ActivityPane, page?: ActivityPage) => void;
}

/** The preview is one navigation target. No input or control key ever reaches a thumbnail. */
function Tile({ row, page, queue, current, open, peek, heading }: TileProps) {
  const t = useT();
  const { ref, seen } = useInView();
  const { pane, kind } = row;
  const status = paneStatus(pane);
  const text = useActivityRead(queue, row.key, seen && !page, status === "working" ? 2200 : 6500,
    signal => readVisiblePane(row, signal));
  const live = useActivityRead(queue, JSON.stringify([page?.id, page?.target, page?.started, page?.source.key, page?.owner.key]),
    seen && !!page, 1000, signal => page ? readActivityPage(page, signal) : Promise.resolve(null));
  const published = page?.shared?.source;
  const chosen = published === "user";
  const title = kind ? agentDisplayName(kind) : row.name ?? t("Terminal");
  const tab = tabLabel(row.tab, t, row.index);
  const location = [title === tab ? "" : tab, row.part && t("Pane {number}", { number: row.part })].filter(Boolean).join(" · ");
  const state = published ? t("View only") : page ? (live?.holder ?? page.holder) === "person" ? t("You have control") : t("Browsing") : stateName(row, t);
  const address = chosen ? t("Shared tab") : published === "computer" ? t("Computer view") : published ? t("Agent browser") : live?.site ?? page?.site;
  const description = [title, location, state, address].filter(Boolean).join(", ");
  const waiting = text === undefined && live === undefined;
  const active = pane.pane_id === current || page?.owner.pane.pane_id === current;
  const sample = page && live?.frame ? <img src={live.frame} draggable={false} alt="" />
    : text ? <span className="activity-lines">{text.split("\n").map((line, index) => <span key={index}>{line}</span>)}</span>
    : <span className="activity-placeholder">{waiting ? t("Loading…") : text === "" ? t("Empty terminal") : t("Preview unavailable")}</span>;
  const card = (
    <button ref={ref} type="button" className={cn("activity-tile", active && "is-current")}
      aria-label={t("Go to {name}", { name: description })} aria-current={active ? "true" : undefined}
      data-browser-source={published} data-state={published ? "idle" : page ? "working" : status} data-pane-preview={pane.pane_id} onClick={() => open(row, page)}>
      {heading && <span className="activity-title">{heading}</span>}
      <span className={cn("activity-sample", page && "is-page")} aria-hidden="true">
        {sample}
        {address && <span className="activity-site">{published === "computer" ? <MonitorPlay size={12} /> : <Globe size={12} />}{address}</span>}
        <span className="activity-jump"><ArrowUpRight size={14} /></span>
      </span>
    </button>
  );
  if (!peek) return card;
  // Enlarge the same sample. Hovering must never attach a viewer or initiate a second read.
  return (
    <UiTooltip>
      <UiTooltipTrigger render={card} delay={480} />
      {seen && (text || live?.frame) && (
        <UiTooltipContent className="activity-zoom" side="left" sideOffset={14}>
          <div className="activity-zoom-title">{title}<span>{address || location}</span></div>
          <div className={cn("activity-sample", page && "is-page")} aria-hidden="true">{sample}</div>
        </UiTooltipContent>
      )}
    </UiTooltip>
  );
}

function Contents({ snapshot, workspace, current, onSelect, onClose, wide, grid, toggleGrid, modal, bootId, openTab, machineId = LOCAL_MACHINE, machineName }: ActivityPanelProps & {
  grid: boolean; toggleGrid: () => void; modal: boolean;
}) {
  const t = useT();
  const visible = usePageVisible();
  const fine = useMediaQuery("(hover: hover) and (pointer: fine)");
  const store = useRosterStore();
  const live = useRosterSnapshot(machineId, snapshot, visible);
  const [queue] = useState(() => previewQueue());
  const access = useScreenAccess(machineId, machineId === LOCAL_MACHINE ? bootId : undefined);
  const screenCall = access?.call;
  const { scope, screenFor, mayShare } = useSharedScreens(screenCall, bootId, workspace, live.herdr_lifetime, queue);
  const [sharing, setSharing] = useState(false);
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  const [stale, setStale] = useState(false);
  const checking = useRef<AbortController | null>(null);
  useEffect(() => () => { checking.current?.abort(); }, [machineId, workspace, visible]);
  const panes = live.herdr_lifetime === snapshot.herdr_lifetime ? activityPanes(live, workspace, machineId) : [];
  useSyncExternalStore(browserPanels.subscribe, browserPanels.snapshot, browserPanels.snapshot);
  const panels = !visible ? [] : browserPanels.list(machineId).filter(panel => {
    if (!pageOwner(panes, panel)) return false;
    const ref = panel.shared;
    if (ref && (ref.bootId !== bootId || ref.lifetime !== live.herdr_lifetime)) return false;
    return !ref || machineId === LOCAL_MACHINE;
  });
  const pages = useActivityPages(queue, panes, panels);
  const selected = panes.find(row => row.pane.pane_id === current)?.pane;
  const rows = panes.filter(row => !pages.some(page => page.dedicated && page.owner.key === row.key && page.source.key !== row.key));
  const open = async (row: ActivityPane, page?: ActivityPage, separate = false) => {
    checking.current?.abort();
    if (page) {
      // A click on a still frame may arrive after a page changed hands or was replaced.
      const check = new AbortController();
      checking.current = check;
      const expiry = setTimeout(() => { if (!check.signal.aborted) { check.abort(); setStale(true); } }, 5000);
      const found = await readActivityPage(page, check.signal, false).catch(() => null);
      clearTimeout(expiry);
      if (check.signal.aborted) return;
      if (!found) { setStale(true); return; }
    }
    const latest = store.snapshot(machineId) ?? live;
    const target = page?.owner ?? row;
    if (!currentActivityPane(latest, snapshot, target) || (page && (!currentActivityPane(latest, snapshot, row)
      || !browserPanels.list(machineId).some(p => p.id === page.id && p.machine_id === machineId
        && p.owners.some(ref => ref.tab_id === target.tab.tab_id && ref.pane_id === target.pane.pane_id
          && ref.terminal_id === target.pane.terminal_id))))) {
      setStale(true); return;
    }
    setStale(false);
    if (separate && page && openTab) {
      try { await openTab(page.id); onClose(); }
      catch { setStale(true); }
      return;
    }
    if (modal || page) onClose();
    onSelect(target.pane.pane_id, page);
  };
  const cards = rows.map(row => {
    const { pane, kind } = row;
    const title = kind ? agentDisplayName(kind) : row.name ?? t("Terminal");
    const name = tabLabel(row.tab, t, row.index);
    const where = [name === title ? "" : name, row.part && t("Pane {number}", { number: row.part })].filter(Boolean).join(" · ");
    const served = pages.filter(page => page.source.key === row.key);
    const shared = screenFor(row);
    const itemStatus = paneStatus(pane);
    const state = pane.agent_status === "blocked" ? stateName(row, t) :
      served.some(page => !page.shared && page.holder === "person") ? t("You have control") :
        served.some(page => !page.shared) ? t("Browsing") : served.length || shared ? t("View only") : stateName(row, t);
    const heading = <>
      {kind ? <AgentMark agent={kind} size={16} /> : <SquareTerminal size={16} aria-hidden="true" />}
      <strong>{title}</strong>
      {where && <span className="activity-location" title={where}>{where}</span>}
      <span className="activity-state"><span />{state}</span>
    </>;
    const preview = (page?: ActivityPage) => {
      const key = page ? JSON.stringify([page.id, page.target, page.started]) : row.key;
      const tile = <Tile key={key} row={row} page={page} heading={page ? null : heading} current={current} queue={queue} peek={fine && wide && !grid}
        open={(entry, view) => void open(entry, view)} />;
      if (!openTab || !page || page.dedicated || machineId !== LOCAL_MACHINE) return tile;
      return <div className="activity-tab-card" key={key}>
        {tile}
        <button type="button" className="icon-button" aria-label={t("View in separate tab")} title={t("View in separate tab")}
          onClick={() => void open(row, page, true)}><PanelsTopLeft size={15} aria-hidden="true" /></button>
      </div>;
    };
    return <section className="activity-pane" key={row.key} data-activity-pane={pane.pane_id} hidden={!visible}
      data-state={pane.agent_status === "blocked" ? "blocked" : served.length ? "working" : itemStatus}>
      {visible && <>
        {(served.length > 0 || !!shared) && <button type="button" className="activity-title" onClick={() => void open(row)}
          aria-label={t("Go to {name}", { name: [title, where, state].filter(Boolean).join(", ") })}>
          {heading}
        </button>}
        {served.length ? served.map(preview) : shared ? null : preview()}
      </>}
      {scope && screenCall && <PaneScreen call={screenCall} scope={scope} row={row} shared={shared}
        actions={mayShare && pane.pane_id === current && sharing ? actions : null} started={() => setSharing(false)} />}
    </section>;
  });
  const label = t("Workspace activity");
  const expand = grid ? t("Show as sidebar") : t("Show as grid");
  const workspaceName = [machineId === LOCAL_MACHINE ? "" : machineName, live.workspaces.find(w => w.workspace_id === workspace)?.label].filter(Boolean).join(" · ");
  return (
    <>
      <div className="activity-bar">
        <h2>{label}</h2>
        <span className="activity-workspace" title={workspaceName}>{workspaceName}</span>
        {access?.browserTabs && selected && <button type="button" className="icon-button" data-activity-share=""
          title={t("Share a tab or window")} aria-label={t("Share a tab or window")} aria-expanded={sharing}
          onClick={() => setSharing(!sharing)}><ScreenShare size={16} aria-hidden="true" /></button>}
        {wide && <button type="button" className="icon-button" aria-label={expand} title={expand} onClick={toggleGrid}>
          {grid ? <PanelRight size={16} aria-hidden="true" /> : <LayoutGrid size={16} aria-hidden="true" />}
        </button>}
        <button type="button" className="icon-button" aria-label={t("Close")} title={t("Close")} onClick={onClose}><X size={16} aria-hidden="true" /></button>
      </div>
      {sharing && access?.browserTabs && bootId && live.herdr_lifetime && selected?.terminal_id &&
        <div className="activity-share-actions" role="group" aria-label={t("Share a tab or window")}>
          <ShareBrowserTab call={access.call} localPort={access.localPort} started={() => setSharing(false)} target={{ bootId, lifetime: live.herdr_lifetime, workspaceId: workspace,
            paneId: selected.pane_id, tabId: selected.tab_id, terminalId: selected.terminal_id }} />
          <div ref={setActions} />
        </div>}
      {stale && <p className="activity-warning" role="alert">{t("This pane moved or closed. Check the workspace.")}</p>}
      <div className="activity-tiles" data-activity-list="" data-screen-list="">
        {cards}
        {visible && !rows.length && <div role="status" className="activity-empty">
          <SquareTerminal size={22} aria-hidden="true" /><span>{t("No panes to preview.")}</span>
        </div>}
      </div>
    </>
  );
}

export function ActivityPanel(props: ActivityPanelProps) {
  const t = useT();
  const [grid, setGrid] = useState(false);
  const expanded = props.wide && grid;
  const modal = !props.dock || expanded;
  const content = <Contents {...props} grid={expanded} toggleGrid={() => setGrid(!grid)} modal={modal} />;
  const common = { id: "activity-panel", "aria-label": t("Workspace activity"), className: cn("activity-panel", expanded && "is-grid") };
  if (modal) return (
    <UiDialog {...common} onClose={props.onClose} scrimClassName={expanded ? undefined : "activity-side-scrim"}>
      {content}
    </UiDialog>
  );
  return <aside {...common} onKeyDown={event => {
    if (event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.preventDefault(); event.stopPropagation(); props.onClose();
    }
  }}>{content}</aside>;
}
