import { useEffect, useRef, useState } from "react";
import { AppWindow, Copy, Check, Square } from "lucide-react";
import { copyText } from "../lib/clipboard.ts";
import { ExternalLink } from "../lib/externalLink.ts";
import type { BrowserPublisher, BrowserShare } from "../../../../packages/protocol/browser-panel.ts";
import type { ViewCall } from "../lib/fap/live-views.ts";
import { useT } from "../lib/i18n.ts";
import { holdTabCapture, offerLocalScroll, stopTabCapture, useTabCapture, type TabWheel } from "../lib/tabCapture.ts";
import { videoPreview } from "../lib/videoPreview.ts";

type Target = Omit<BrowserShare, "source">;
type Notice = "tab" | "failed" | "unavailable";
const picker = {
  video: { displaySurface: "browser" }, audio: false, selfBrowserSurface: "exclude",
  monitorTypeSurfaces: "exclude", surfaceSwitching: "exclude",
} as const;

/** The browser picker supplies one tab only. Never substitute a window or desktop, even if the
 * browser ignores displaySurface. The sending tab keeps the stop button after its drawer closes. */
export async function publishChosenTab(call: ViewCall, target: Target, notify: (state: Notice) => void, started?: () => void) {
  const header = { scope: "browser-tab", ...target };
  const stop = new AbortController();
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  const canvas = document.createElement("canvas");
  let source: MediaStream | undefined, grant: BrowserPublisher | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const release = () => {
    if (grant) void call({ ...header, ...grant, action: "stop" }).catch(() => undefined);
    grant = undefined;
  };
  const close = () => {
    if (stop.signal.aborted) return;
    stop.abort();
    clearTimeout(timer);
    release();
    source?.getTracks().forEach(track => track.stop());
    video.srcObject = null;
    discard();
  };
  const discard = holdTabCapture(close);
  try {
    const Controller = (window as Window & { CaptureController?: new () => TabWheel }).CaptureController;
    const controller = Controller && typeof Controller.prototype.forwardWheel === "function" ? new Controller() : undefined;
    const constraints = controller ? { ...picker, controller } : picker;
    source = await navigator.mediaDevices.getDisplayMedia(constraints);
    if (stop.signal.aborted) { source.getTracks().forEach(track => track.stop()); return; }
    const track = source.getVideoTracks()[0];
    if (!track || source.getTracks().length !== 1 || track.getSettings().displaySurface !== "browser") {
      close();
      notify("tab");
      return;
    }
    track.addEventListener("ended", close, { once: true });
    video.srcObject = source;
    await video.play();
    if (stop.signal.aborted) return;
    grant = await call<BrowserPublisher>({ ...header, action: "publish" });
    if (stop.signal.aborted) { release(); return; }
    if (controller) offerLocalScroll(grant.id, controller);
    const send = async () => {
      if (stop.signal.aborted) return;
      if (track.readyState !== "live" || track.muted || track.getSettings().displaySurface !== "browser") { close(); return; }
      const frame = videoPreview(video, canvas);
      await call({ ...header, ...grant, action: "picture", frame }, stop.signal);
      if (!stop.signal.aborted) timer = setTimeout(() => { void send().catch(fail); }, 650);
    };
    const fail = () => { if (!stop.signal.aborted) { close(); notify("failed"); } };
    await send();
    if (!stop.signal.aborted) started?.();
  } catch (error) {
    if (stop.signal.aborted) return;
    close();
    if (error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "AbortError")) return;
    notify("failed");
  }
}

/** A private tailnet HTTP window may watch, but the system picker requires a secure context.
 * Show the optional owner-run forward only for a literal device name and validated ports. */
export function localTabForward(host: string, port: number, local: number | undefined) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}\.[a-z0-9][a-z0-9-]{0,62}\.ts\.net$/.test(host) ||
    !Number.isInteger(port) || port < 1024 || port > 65535 || !local || !Number.isInteger(local) || local < 1 || local > 65535) return;
  return { command: `ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:${port}:127.0.0.1:${local} ${host}`, url: `http://127.0.0.1:${port}/` };
}

function SharingHelp({ localPort }: { localPort: number | undefined }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const code = useRef<HTMLElement>(null);
  const link = !window.isSecureContext && localTabForward(location.hostname, Number(location.port), localPort);
  if (!link) return <span className="activity-warning" role="status">{t("To share, open Ovis on localhost or HTTPS in a browser with a tab picker.")}</span>;
  return <div className="activity-share-help">
    <span>{t("HTTP allows viewing only. If you have SSH access, run this on the sharing computer.")}</span>
    <div><code ref={code}>{link.command}</code>
      <button type="button" className="icon-button" title={t("Copy")} aria-label={copied ? t("Copied") : t("Copy")}
        onClick={() => { void copyText(link.command, code.current).then(setCopied); }}>
        {copied ? <Check size={14} /> : <Copy size={14} />}
      </button>
    </div>
    <span>{t("Open this address after SSH connects and choose the tab. Press Ctrl+C in the terminal when done.")}</span>
    <ExternalLink kind="link" href={link.url} className="text-accent">{link.url}</ExternalLink>
  </div>;
}

export function ShareBrowserTab({ call, target, localPort, started }: { call: ViewCall; target: Target; localPort?: number | undefined; started?: () => void }) {
  const t = useT();
  const sending = useTabCapture();
  const [notice, setNotice] = useState<Notice>();
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const share = () => {
    setNotice(undefined);
    if (sending) { stopTabCapture(); return; }
    if (!navigator.mediaDevices?.getDisplayMedia || !window.isSecureContext) { setNotice("unavailable"); return; }
    void publishChosenTab(call, target, state => { if (active.current) setNotice(state); }, () => { if (active.current) started?.(); });
  };
  return <div className="activity-tab-share">
    <button type="button" className="btn" onClick={share}>
      {sending ? <Square size={14} /> : <AppWindow size={15} />}
      {sending ? t("Stop sharing tab") : t("Share a browser tab")}
    </button>
    {notice === "unavailable" ? <SharingHelp localPort={localPort} /> : notice && <span className="activity-warning" role="status">{notice === "tab"
      ? t("Select one browser tab. For a window, use Shared screens.")
      : t("Could not share or connect to this screen")}</span>}
    {!notice && <span>{t("This host sends the selected tab to owner devices for viewing only.")}</span>}
  </div>;
}
