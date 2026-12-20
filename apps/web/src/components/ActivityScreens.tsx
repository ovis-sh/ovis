import { Expand, MonitorPlay, ScreenShare, Square } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ScreenIdentity, ScreenList, ScreenScope, SharedScreen } from "../../../../packages/protocol/fap-views.ts";
import { createPortal } from "react-dom";
import type { ActivityPane } from "../lib/activityPreview.ts";
import { useActivityRead, type PreviewQueue } from "../lib/activityReads.ts";
import { createWebOvisTransport } from "../lib/api-request-id.ts";
import { displayPeer, viewClient, type Display, type ViewCall } from "../lib/fap/live-views.ts";
import { useT } from "../lib/i18n.ts";
import { usePageVisible } from "../lib/visibility.ts";
import { machinePath, LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";

export function useScreenAccess(machineId: string, bootId: string | undefined) {
  const transport = useMemo(() => {
    const local = createWebOvisTransport();
    if (machineId === LOCAL_MACHINE) return local;
    // The selected PC owns the FAP view broker. Route only this narrow view
    // API through the machine proxy, while all local browser and terminal
    // transports remain attached to the current Ovis window.
    return { ...local, fetch: (path: string, init?: RequestInit) => local.fetch(machinePath(machineId, path), init) };
  }, [machineId]);
  const call = useMemo(() => viewClient(transport), [transport]);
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

type Source = {
  call: ViewCall; scope: ScreenScope; row: ActivityPane; shared: SharedScreen | undefined;
  actions: HTMLElement | null; started: () => void;
};

/** A browser picker is the only source of pixels. This component has no input
 * channel to the selected window. Leaving the monitor releases both roles. */
export function PaneScreen({ call, scope, row, shared, actions, started }: Source) {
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
      if (!shared) started();
      watching.current = shared?.shareId;
      connection.current = displayPeer(call, identity, video.current, source, failed => {
        if (generation.current !== stamp) return;
        setImage(null);
        setMode(failed ? "failed" : "idle");
      }, viaHost ? frame => { if (generation.current === stamp) setImage(frame); } : undefined);
    } catch (error) {
      if (generation.current === stamp) setMode(error instanceof DOMException && (error.name === "AbortError" || error.name === "NotAllowedError") ? "idle" : "failed");
    }
  };
  if (!shared && !actions && !live && mode === "idle") return null;
  const controls = <>
    <button type="button" className="btn" disabled={mode === "picking" || (!shared && !navigator.mediaDevices?.getDisplayMedia)
      || (!viaHost && typeof RTCPeerConnection === "undefined")} onClick={() => void start()}>
      {shared ? <MonitorPlay size={15} /> : <ScreenShare size={15} />}
      {shared ? t("Watch shared screen") : t("Share a window or screen")}
    </button>
    {!shared && <label><input type="checkbox" checked={useHost} disabled={mode === "picking"}
      onChange={event => setUseHost(event.target.checked)} /> {t("Send preview frames through this Ovis host instead of direct video")}</label>}
  </>;
  return <>
    {!live && !shared && actions && createPortal(<div className="activity-screen">{controls}</div>, actions)}
    <section className="activity-screen" data-screen-owner={pane.pane_id} hidden={!live && !shared && mode !== "failed"}>
      <div ref={holder} className="activity-display" hidden={!live}>
        <video hidden={mode === "watching" && viaHost} muted playsInline autoPlay ref={video} />
        {mode === "watching" && image && <img src={image} draggable={false} alt={t("Preview via host")} />}
        {live && document.fullscreenEnabled && <button type="button" className="icon-button" title={t("Expand screen")} aria-label={t("Expand screen")}
          onClick={() => void holder.current?.requestFullscreen().catch(() => {})}><Expand size={15} /></button>}
      </div>
      {live ? <button type="button" className="btn" onClick={() => connection.current?.close()}>
        <Square size={13} />{mode === "publishing" ? t("Stop sharing") : t("Stop watching")}
      </button> : shared ? controls : null}
      {mode === "failed" && <span className="activity-warning" role="alert">{t("Could not share or connect to this screen")}</span>}
    </section>
  </>;
}

export function useSharedScreens(call: ViewCall | undefined, bootId: string | undefined, workspace: string,
  lifetime: string | undefined, queue: PreviewQueue) {
  const visible = usePageVisible();
  const scope: ScreenScope | null = call && bootId && lifetime ? { scope: "workspace-screen", bootId, workspaceId: workspace, lifetime } : null;
  const list = useActivityRead(queue, JSON.stringify(scope), !!scope && visible, 2500,
    signal => call && scope ? call<ScreenList>({ ...scope, action: "screens" }, signal) : Promise.resolve(null));
  const screenFor = (row: ActivityPane) => list?.screens.find(item => item.paneId === row.pane.pane_id && item.tabId === row.pane.tab_id
    && item.terminalId === row.pane.terminal_id && item.workspaceId === workspace && item.lifetime === lifetime && item.bootId === bootId);
  return { scope, screenFor, mayShare: !!(list?.local || list?.mayShare) };
}
