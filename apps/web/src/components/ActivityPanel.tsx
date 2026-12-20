import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowUpRight, Globe, LayoutGrid, MonitorPlay, PanelRight, PanelsTopLeft, SquareTerminal, X } from "lucide-react";
import type { OpenBrowserTab } from "../lib/browserTabs.ts";
import { ShareBrowserTab } from "./ShareBrowserTab.tsx";
import { ActivityScreens, useScreenAccess } from "./ActivityScreens.tsx";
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

type Filter = "agents" | "browser" | "all" | "screens";
export interface ActivityPanelProps {
  bootId?: string | undefined;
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
  row: ActivityPane;
  page?: ActivityPage | undefined;
  current: string | null;
  queue: PreviewQueue;
  peek: boolean;
  open: (row: ActivityPane, page?: ActivityPage) => void;
}

/** The preview is one navigation target. No input or control key ever reaches a thumbnail. */
function Tile({ row, page, queue, current, open, peek }: TileProps) {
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
  const title = chosen ? t("Shared tab") : kind ? agentDisplayName(kind) : row.name ?? t("Terminal");
  const tab = tabLabel(row.tab, t, row.index);
  const location = [title === tab ? "" : tab, row.part && t("Pane {number}", { number: row.part })].filter(Boolean).join(" · ");
  const state = published ? t("View only") : page ? (live?.holder ?? page.holder) === "person" ? t("You have control") : t("Browsing") : stateName(row, t);
  const address = chosen ? "" : published ? t("Agent browser") : live?.site ?? page?.site;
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
      <span className="activity-title">
        {chosen ? <Globe size={16} aria-hidden="true" /> : kind ? <AgentMark agent={kind} size={16} /> : <SquareTerminal size={16} aria-hidden="true" />}
        <strong>{title}</strong>
        {location && <span className="activity-location" title={location}>{location}</span>}
        <span className="activity-state"><span />{state}</span>
      </span>
      <span className={cn("activity-sample", page && "is-page")} aria-hidden="true">
        {sample}
        {address && <span className="activity-site"><Globe size={12} />{address}</span>}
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

function Contents({ snapshot, workspace, current, onSelect, onClose, wide, grid, toggleGrid, filter, setFilter, modal, bootId, openTab }: ActivityPanelProps & {
  grid: boolean; toggleGrid: () => void; filter: Filter; setFilter: (value: Filter) => void; modal: boolean;
}) {
  const t = useT();
  const visible = usePageVisible();
  const fine = useMediaQuery("(hover: hover) and (pointer: fine)");
  const store = useRosterStore();
  const live = useRosterSnapshot(LOCAL_MACHINE, snapshot, visible);
  const [queue] = useState(() => previewQueue());
  const access = useScreenAccess(bootId);
  const screenCall = access?.call;
  const screens = filter === "screens";
  const [stale, setStale] = useState(false);
  const checking = useRef<AbortController | null>(null);
  useEffect(() => () => { checking.current?.abort(); }, [filter, visible]);
  const panes = (visible || screens) && live.herdr_lifetime === snapshot.herdr_lifetime ? activityPanes(live, workspace) : [];
  useSyncExternalStore(browserPanels.subscribe, browserPanels.snapshot, browserPanels.snapshot);
  const panels = screens ? [] : browserPanels.list().filter(panel => pageOwner(panes, panel) && (!panel.shared
    || (panel.shared.bootId === bootId && panel.shared.lifetime === live.herdr_lifetime)));
  const pages = useActivityPages(queue, panes, panels);
  const selected = panes.find(row => row.pane.pane_id === current)?.pane;
  const tiles: { row: ActivityPane; page?: ActivityPage }[] = [];
  for (const row of panes) {
    const served = pages.filter(page => page.source.key === row.key && (filter !== "agents" || page.shared?.source !== "user"));
    if (served.length) {
      for (const page of served) tiles.push({ row, page });
    } else if ((filter === "all" && !pages.some(page => page.dedicated && page.owner.key === row.key)) || (filter === "agents" && (row.kind || row.name))) {
      tiles.push({ row });
    }
  }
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
    const latest = store.snapshot(LOCAL_MACHINE) ?? live;
    const target = page?.owner ?? row;
    if (!currentActivityPane(latest, snapshot, target) || (page && (!currentActivityPane(latest, snapshot, row)
      || !browserPanels.list().some(p => p.id === page.id && p.machine_id === LOCAL_MACHINE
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
  const label = t("Workspace activity");
  const expand = grid ? t("Show as sidebar") : t("Show as grid");
  const workspaceName = live.workspaces.find(w => w.workspace_id === workspace)?.label;
  const options = [["agents", t("Agents")], ["browser", t("Browser")], ["all", t("All panes")]] as const;
  return (
    <>
      <div className="activity-bar">
        <h2>{label}</h2>
        <span className="activity-workspace" title={workspaceName}>{workspaceName}</span>
        {wide && <button type="button" className="icon-button" aria-label={expand} title={expand} onClick={toggleGrid}>
          {grid ? <PanelRight size={16} aria-hidden="true" /> : <LayoutGrid size={16} aria-hidden="true" />}
        </button>}
        <button type="button" className="icon-button" aria-label={t("Close")} title={t("Close")} onClick={onClose}><X size={16} aria-hidden="true" /></button>
      </div>
      <div className="activity-filters" role="group" aria-label={t("Preview source")}>
        {options.map(([key, name]) => <button key={key} type="button" aria-pressed={key === filter} data-preview-filter={key}
          onClick={() => { setStale(false); setFilter(key); }}>{name}</button>)}
        {screenCall && <button type="button" className="activity-screen-filter" data-preview-filter="screens"
          aria-label={t("Shared screens")} title={t("Shared screens")} aria-pressed={filter === "screens"}
          onClick={() => { setStale(false); setFilter("screens"); }}><MonitorPlay size={15} aria-hidden="true" /></button>}
      </div>
      {filter === "browser" && access?.browserTabs && bootId && live.herdr_lifetime && selected?.terminal_id &&
        <ShareBrowserTab call={access.call} localPort={access.localPort} target={{ bootId, lifetime: live.herdr_lifetime, workspaceId: workspace,
          paneId: selected.pane_id, tabId: selected.tab_id, terminalId: selected.terminal_id }} />}
      {stale && <p className="activity-warning" role="alert">{t("This pane moved or closed. Check the workspace.")}</p>}
      {screens && screenCall && bootId && live.herdr_lifetime ? <ActivityScreens call={screenCall} bootId={bootId}
        lifetime={live.herdr_lifetime} workspace={workspace} panes={panes} current={current} queue={queue} /> :
      <div className="activity-tiles" key={filter}>
        {tiles.map(item => {
          const key = JSON.stringify([item.row.key, item.page?.id, item.page?.target, item.page?.started]);
          const tile = <Tile key={key} {...item} current={current} queue={queue} peek={fine && wide && !grid}
            open={(row, page) => void open(row, page)} />;
          if (!openTab || !item.page || item.page.dedicated || filter !== "browser") return tile;
          return <div className="activity-tab-card" key={key}>
            {tile}
            <button type="button" className="icon-button" aria-label={t("View in separate tab")} title={t("View in separate tab")}
              onClick={() => void open(item.row, item.page, true)}><PanelsTopLeft size={15} aria-hidden="true" /></button>
          </div>;
        })}
        {visible && !tiles.length && <div role="status" className="activity-empty">
          {filter === "browser" ? <Globe size={22} aria-hidden="true" /> : <SquareTerminal size={22} aria-hidden="true" />}
          <span>{filter === "browser" ? t("No agent is browsing here.") : filter === "agents" ? t("No agents in this workspace.") : t("No panes to preview.")}</span>
        </div>}
      </div>}
    </>
  );
}

export function ActivityPanel(props: ActivityPanelProps) {
  const t = useT();
  const [grid, setGrid] = useState(false);
  const [filter, setFilter] = useState<Filter>("agents");
  const expanded = props.wide && grid;
  const modal = !props.dock || expanded;
  const content = <Contents {...props} grid={expanded} toggleGrid={() => setGrid(!grid)} filter={filter} setFilter={setFilter} modal={modal} />;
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
