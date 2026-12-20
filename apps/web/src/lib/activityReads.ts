import { useEffect, useRef, useState } from "react";
import type { PaneReadResult } from "../../../../packages/protocol/protocol.ts";
import type { BrowserPanel } from "../../../../packages/protocol/browser-panel.ts";
import { LOCAL_MACHINE, machinePath } from "../../../../packages/protocol/machines.ts";
import { activityPage, sameBrowser, sharedActivityPage, visibleExcerpt, type ActivityPage, type ActivityPane } from "./activityPreview.ts";
import { host } from "./host.ts";
import { browserPanels } from "./browserPanels.ts";
import { readSharedPage } from "./sharedBrowser.ts";

/** Keep slots available to the actual terminal even when many previews are visible. */
export function previewQueue(limit = 3) {
  let inFlight = 0;
  const pending = new Set<() => void>();
  return (signal: AbortSignal, work: () => Promise<void>) => {
    if (signal.aborted) return;
    const drop = () => { pending.delete(run); };
    const run = () => {
      signal.removeEventListener("abort", drop);
      drop();
      inFlight++;
      void work().finally(() => {
        inFlight--;
        pending.values().next().value?.();
      });
    };
    if (inFlight < limit) run();
    else {
      pending.add(run);
      signal.addEventListener("abort", drop, { once: true });
    }
  };
}
export type PreviewQueue = ReturnType<typeof previewQueue>;

/** A slow screen never queues a second read. Disposal removes both waiting and running work. */
export function watchPreview<T>(queue: PreviewQueue, delay: number, read: (signal: AbortSignal) => Promise<T>,
  receive: (reply: T | null) => void): () => void {
  const life = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = () => queue(life.signal, async () => {
    let result: T | null = null;
    const stop = new AbortController();
    const deadline = setTimeout(() => stop.abort(), 6500);
    const abort = () => stop.abort();
    life.signal.addEventListener("abort", abort, { once: true });
    try { result = await read(stop.signal); }
    catch { /* A failed read drops the last picture, including when access changed. */ }
    finally {
      clearTimeout(deadline);
      life.signal.removeEventListener("abort", abort);
    }
    if (life.signal.aborted) return;
    receive(stop.signal.aborted ? null : result);
    timer = setTimeout(tick, result === null ? Math.max(3500, delay) : delay);
  });
  tick();
  return () => { clearTimeout(timer); life.abort(); };
}

/** Ask for the currently visible text only. No transcript discovery, scrollback, input or viewer attach. */
export async function readVisiblePane(row: ActivityPane, signal: AbortSignal): Promise<string | null> {
  const query = new URLSearchParams({ pane_id: row.pane.pane_id, source: "visible", format: "text" });
  const { read } = await host.http.getJson<{ read: PaneReadResult }>(machinePath(row.machineId, "pane/read?" + query),
    { method: "GET", cache: "no-store", signal });
  return visibleExcerpt(row.pane, read);
}

/** Never substitute a same-numbered local panel if a paired PC disconnects. */
function requestsFor(id: string) {
  return id === LOCAL_MACHINE ? host.browser : browserPanels.pcRequestsOf(id);
}

/** Panel IDs and terminal identities travel together. Never infer an agent from a shared URL. */
export async function readActivityPage(page: ActivityPage, signal: AbortSignal, frame = true): Promise<ActivityPage | null> {
  if (page.shared) {
    if (page.source.machineId !== LOCAL_MACHINE) return null;
    const image = await readSharedPage(page.shared.bootId, page.id, signal);
    return { ...page, frame: frame ? image ?? undefined : undefined };
  }
  const requests = requestsFor(page.source.machineId);
  if (!requests || page.owner.machineId !== page.source.machineId) return null;
  const data = await requests.controlState(page.id, undefined, signal, frame);
  if (requestsFor(page.source.machineId) !== requests) return null;
  if (!data.control || !sameBrowser(page, data)) return null;
  return { ...page, holder: data.control.holder,
    frame: data.frame?.data?.startsWith("data:image/jpeg;base64,") ? data.frame.data : undefined };
}

/** A tile is its own subscription. No previews survive hiding or changing target. */
export function useActivityRead<T>(queue: PreviewQueue, identity: string, enabled: boolean, delay: number,
  read: (signal: AbortSignal) => Promise<T>) {
  const latest = useRef(read);
  latest.current = read;
  const [value, setValue] = useState<{ identity: string; data: T | null }>();
  useEffect(() => {
    if (!enabled) { setValue(undefined); return; }
    return watchPreview(queue, delay, signal => latest.current(signal), data => {
      setValue(previous => previous?.identity === identity && previous.data === data ? previous : { identity, data });
    });
  }, [queue, enabled, identity, delay]);
  return enabled && value?.identity === identity ? value.data : undefined;
}

/** Read the small control record separately. A frame is requested only by a visible tile. */
export function useActivityPages(queue: PreviewQueue, panes: ActivityPane[], panels: readonly BrowserPanel[]) {
  const [byId, setById] = useState<ReadonlyMap<string, ActivityPage>>(new Map());
  const signature = JSON.stringify(panels.map(p => [p.machine_id, p.id, p.opened_at, p.owners]));
  const targets = useRef({ panes, panels });
  targets.current = { panes, panels };
  useEffect(() => {
    setById(new Map());
    const stops = targets.current.panels.filter(panel => !panel.shared).map(panel => watchPreview(queue, 3000, async signal => {
      const requests = requestsFor(panel.machine_id);
      if (!requests) return null;
      const data = await requests.controlState(panel.id, undefined, signal, false);
      if (requestsFor(panel.machine_id) !== requests) return null;
      return activityPage(targets.current.panes, panel, data);
    }, page => {
      setById(known => {
        const previous = known.get(panel.id);
        if (!previous && !page) return known;
        if (previous && page && previous.target === page.target && previous.started === page.started && previous.owner.key === page.owner.key
          && previous.source.key === page.source.key && previous.site === page.site && previous.holder === page.holder) return known;
        const changed = new Map(known);
        if (page) changed.set(panel.id, page);
        else changed.delete(panel.id);
        return changed;
      });
    }));
    return () => { for (const stop of stops) stop(); };
  }, [queue, signature]);
  return panels.flatMap(panel => {
    if (panel.shared) {
      const shared = sharedActivityPage(panes, panel);
      return shared ? [shared] : [];
    }
    const entry = byId.get(panel.id);
    if (!entry) return [];
    const source = panes.find(row => row.key === entry.source.key);
    const owner = panes.find(row => row.key === entry.owner.key);
    if (!source || !owner || !panel.owners.some(ref => ref.tab_id === owner.pane.tab_id
      && ref.pane_id === owner.pane.pane_id && ref.terminal_id === owner.pane.terminal_id)) return [];
    return [{ ...entry, owner, source }];
  });
}
