import { Expand, MonitorPlay, ScreenShare, Square } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ScreenIdentity, ScreenList, ScreenScope, SharedScreen } from "../../../../packages/protocol/fap-views.ts";
import { agentDisplayName } from "../../../../packages/protocol/agent-names.ts";
import type { ActivityPane } from "../lib/activityPreview.ts";
import { useActivityRead, type PreviewQueue } from "../lib/activityReads.ts";
import { createWebOvisTransport } from "../lib/api-request-id.ts";
import { displayPeer, viewClient, type Display, type ViewCall } from "../lib/fap/live-views.ts";
import { useT } from "../lib/i18n.ts";
import { tabLabel } from "../lib/tabName.ts";
import { usePageVisible } from "../lib/visibility.ts";
import { AgentMark } from "./AgentMark.tsx";

export function useScreenAccess(bootId: string | undefined) {
  const call = useMemo(() => viewClient(createWebOvisTransport()), []);
  const [allowed, setAllowed] = useState<{ bootId: string; browserTabs: boolean; localPort?: number | undefined }>();
  useEffect(() => {
    if (!bootId) return;
    const stop = new AbortController();
    void call<{ enabled: boolean; browserTabs?: boolean; localPort?: number }>({ bootId, action: "available" }, stop.signal).then(result => {
      if (result.enabled && !stop.signal.aborted) setAllowed({ bootId, browserTabs: result.browserTabs === true, localPort: result.localPort });
    }, () => {});
    return () => stop.abort();
  }, [bootId, call]);
  return bootId && bootId === allowed?.bootId ? { ...allowed, call } : null;
}

type Source = { call: ViewCall; scope: ScreenScope; row: ActivityPane; shared: SharedScreen | undefined };

/** A browser picker is the only source of pixels. This component has no input
 * channel to the selected window. Leaving the monitor releases both roles. */
function Screen({ call, scope, row, shared }: Source) {
  const t = useT();
  const video = useRef<HTMLVideoElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const connection = useRef<Display | null>(null);
  const generation = useRef(0);
  const [mode, setMode] = useState<"idle" | "picking" | "publishing" | "watching" | "failed">("idle");
  const [useHost, setUseHost] = useState(false);
  const [image, setImage] = useState<string | null>(null);
  const watching = useRef<string | undefined>(undefined);
  const visible = usePageVisible();
  const live = mode === "publishing" || mode === "watching";
  const viaHost = shared ? shared.preview : useHost;
  const pane = row.pane;
  const agent = row.kind ? agentDisplayName(row.kind) : row.name ?? t("Terminal");
  const title = tabLabel(row.tab, t, row.index);
  useEffect(() => () => { generation.current++; connection.current?.close(); }, []);
  useEffect(() => {
    if (mode === "watching" && (!visible || watching.current !== shared?.shareId)) connection.current?.close();
  }, [mode, shared?.shareId, visible]);
  const start = async () => {
    const stamp = ++generation.current;
    const identity: ScreenIdentity = { ...scope, paneId: pane.pane_id, tabId: pane.tab_id, terminalId: pane.terminal_id };
    setMode("picking");
    try {
      const source = shared?.shareId ?? await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      if (stamp !== generation.current || !video.current) {
        if (typeof source !== "string") source.getTracks().forEach(track => track.stop());
        return;
      }
      setMode(shared ? "watching" : "publishing");
      watching.current = shared?.shareId;
      connection.current = displayPeer(call, identity, video.current, source, failed => {
        if (generation.current !== stamp) return;
        setImage(null);
        setMode(failed ? "failed" : "idle");
      }, viaHost ? frame => { if (generation.current === stamp) setImage(frame); } : undefined);
    } catch { if (generation.current === stamp) setMode("failed"); }
  };
  return <section className="activity-screen" data-screen-owner={pane.pane_id}>
    <div className="activity-title">
      {row.kind ? <AgentMark agent={row.kind} size={16} /> : <MonitorPlay size={16} aria-hidden="true" />}
      <strong>{agent}</strong><span className="activity-location">{title}</span>
      {live && document.fullscreenEnabled && <button type="button" className="icon-button" title={t("Expand screen")} aria-label={t("Expand screen")}
        onClick={() => void holder.current?.requestFullscreen().catch(() => {})}><Expand size={15} /></button>}
    </div>
    <div ref={holder} className="activity-display" hidden={!live}>
      <video hidden={mode === "watching" && viaHost} muted playsInline autoPlay ref={video} />
      {mode === "watching" && image && <img src={image} draggable={false} alt={t("Preview via host")} />}
    </div>
    {live ? <button type="button" className="btn" onClick={() => connection.current?.close()}>
      <Square size={13} />{mode === "publishing" ? t("Stop sharing") : t("Stop watching")}
    </button> : <>
      <button type="button" className="btn" disabled={mode === "picking" || (!shared && !navigator.mediaDevices?.getDisplayMedia)
        || (!viaHost && typeof RTCPeerConnection === "undefined")} onClick={() => void start()}>
        {shared ? <MonitorPlay size={15} /> : <ScreenShare size={15} />}
        {shared ? t("Watch shared screen") : t("Share a window or screen")}
      </button>
      {!shared && <label><input type="checkbox" checked={useHost} disabled={mode === "picking"}
        onChange={event => setUseHost(event.target.checked)} /> {t("Send preview frames through this Ovis host instead of direct video")}</label>}
    </>}
    {mode === "failed" && <span className="activity-warning" role="alert">{t("Could not share or connect to this screen")}</span>}
  </section>;
}

export function ActivityScreens({ call, bootId, workspace, lifetime, panes, current, queue }: {
  call: ViewCall; bootId: string; workspace: string; lifetime: string; panes: ActivityPane[]; current: string | null; queue: PreviewQueue;
}) {
  const t = useT();
  const scope: ScreenScope = { scope: "workspace-screen", bootId, workspaceId: workspace, lifetime };
  const list = useActivityRead(queue, JSON.stringify(scope), true, 2000,
    signal => call<ScreenList>({ ...scope, action: "screens" }, signal));
  const entries = panes.flatMap(row => {
    const shared = list?.screens.find(item => item.paneId === row.pane.pane_id && item.tabId === row.pane.tab_id
      && item.terminalId === row.pane.terminal_id && item.workspaceId === workspace && item.lifetime === lifetime && item.bootId === bootId);
    return shared || (list?.local && row.pane.pane_id === current) ? [{ row, shared }] : [];
  });
  return <div className="activity-tiles" data-screen-list="">
    {entries.map(entry => <Screen key={entry.row.key} {...entry} call={call} scope={scope} />)}
    {!entries.length && <div role="status" className="activity-empty">
      <MonitorPlay size={22} aria-hidden="true" />
      {list === undefined ? t("Loading…") : !list ? t("Preview unavailable") : t("Share a window from Ovis on the source PC to watch it here.")}
    </div>}
    {entries.length > 0 && <p className="activity-display-note">{t("View only · Direct owner connections")}</p>}
  </div>;
}
