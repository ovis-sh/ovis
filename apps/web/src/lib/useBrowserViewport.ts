import { useEffect, useRef } from "react";
import {
  CONTROL_VIEWPORT, MIN_DISPLAY_VIEWPORT, type ControlFrame, type DisplayViewport,
} from "../../../../packages/protocol/browser-control.ts";

export type ResizeDisplay = (panel: string, view: DisplayViewport, signal: AbortSignal) => Promise<boolean>;

/** Keep CSS pixels near 1:1 and preserve the pane's shape within the browser's pixel budget.
 * At more extreme aspect ratios only the viewer adds margins. */
export function paneViewport(width: number, height: number) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return null;
  const min = MIN_DISPLAY_VIEWPORT;
  const max = CONTROL_VIEWPORT;
  const scale = Math.min(max.width / width, max.height / height, Math.max(1, min.width / width, min.height / height));
  return { width: Math.max(min.width, Math.round(width * scale)), height: Math.max(min.height, Math.round(height * scale)) };
}

/** Observe the space available to the browser, never the scaled image. Only a new pane
 * measurement or a foreground change can request a layout. Frames from another device
 * update the click mapping without two viewers continually resizing each other's page. */
export function useBrowserViewport(panelId: string | undefined, target: string | undefined, frame: ControlFrame | null, resize?: ResizeDisplay) {
  const slot = useRef<HTMLDivElement>(null);
  const latest = useRef(frame);
  latest.current = frame;
  const enabled = !!frame?.viewport_id;
  // A slow relay can deliver the new frame after a second drag has already ended.
  // Measure that final size once the new layout id is known, never replay a stale id.
  const afterPaint = useRef<(() => void) | null>(null);
  useEffect(() => {
    const queued = afterPaint.current;
    afterPaint.current = null;
    queued?.();
  }, [frame?.viewport_id]);
  useEffect(() => {
    const element = slot.current;
    if (!element || !panelId || !target || !enabled || !resize || typeof ResizeObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sentFor: string | undefined;
    const stop = new AbortController();
    const send = () => {
      const current = latest.current;
      if (stop.signal.aborted || !current?.viewport_id || document.visibilityState === "hidden" || !document.hasFocus()
        || !element.isConnected || element.closest("[hidden], .is-hidden")) return;
      if (sentFor === current.viewport_id) { afterPaint.current = schedule; return; }
      const size = paneViewport(element.clientWidth, element.clientHeight);
      if (!size || (size.width === current.width && size.height === current.height)) return;
      // A closed page or a newer claim can refuse this measurement. The existing
      // frame always fits locally, including when the other PC is an older host.
      sentFor = current.viewport_id;
      void resize(panelId, { ...size, viewport_id: current.viewport_id }, stop.signal).catch(() => false).then(applied => {
        if (applied || stop.signal.aborted || sentFor !== current.viewport_id) return;
        sentFor = undefined;
        if (afterPaint.current) { afterPaint.current = null; schedule(); }
      });
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(send, 180);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    window.addEventListener("focus", schedule);
    document.addEventListener("visibilitychange", schedule);
    return () => {
      stop.abort();
      afterPaint.current = null;
      clearTimeout(timer);
      observer.disconnect();
      window.removeEventListener("focus", schedule);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [enabled, panelId, target, resize]);
  return slot;
}
