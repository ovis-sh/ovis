import { useSyncExternalStore } from "react";

/** Keep only a revocation handle outside the picker, so sharing is visible while
 * the activity drawer is closed. A changed workspace or lost owner ends it. */
const listeners = new Set<() => void>();
let active: (() => void) | null = null;
const changed = () => { for (const next of listeners) next(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const state = () => !!active;
export function useTabCapture() { return useSyncExternalStore(subscribe, state, state); }
export function stopTabCapture() { active?.(); }
export function holdTabCapture(stop: () => void) {
  if (active) throw new Error("Another tab is being shared");
  active = stop;
  window.addEventListener("pagehide", stop);
  changed();
  return () => {
    window.removeEventListener("pagehide", stop);
    if (active === stop) { active = null; changed(); }
  };
}
