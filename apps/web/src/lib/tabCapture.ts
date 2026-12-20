import { useSyncExternalStore } from "react";

/** Source-window state only. No capture handle or input channel goes over the wire. */
export interface TabWheel {
  forwardWheel(element: HTMLElement | null): Promise<void>;
}
interface LocalWheel { id: string; handle: TabWheel; owner?: symbol }
let wheel: LocalWheel | null = null;
const listeners = new Set<() => void>();
let active: (() => void) | null = null;
const changed = () => { for (const next of listeners) next(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const state = () => !!active;
export function useTabCapture() { return useSyncExternalStore(subscribe, state, state); }
export function stopTabCapture() { active?.(); }

/** Called only after the system picker returned a confirmed browser tab and the host named it. */
export function offerLocalScroll(id: string, handle: TabWheel) {
  if (!active) return;
  wheel = { id, handle };
  changed();
}

export function useLocalScroll(id: string | undefined) {
  const read = () => id && wheel?.id === id ? wheel : null;
  return useSyncExternalStore(subscribe, read, read);
}
export function holdTabCapture(stop: () => void) {
  if (active) throw new Error("Another tab is being shared");
  active = stop;
  window.addEventListener("pagehide", stop);
  changed();
  return () => {
    window.removeEventListener("pagehide", stop);
    if (active === stop) { active = null; wheel = null; changed(); }
  };
}
