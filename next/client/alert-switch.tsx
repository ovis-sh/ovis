import { Bell, BellRing } from "lucide-react";
import { useSyncExternalStore } from "react";
import { alertsOn, canAlert, TURNED, turnOff, turnOn } from "./alerts.ts";
import { TOOL } from "./parts.tsx";
import { t } from "./words.ts";

/** Whether the alerts of this device are on, and what is to be said of that for a moment. To turn them on may take longer than somebody stays on the screen they did it from. */
let now = { on: alertsOn(), said: "" }, silence: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const set = (change: Partial<typeof now>): void => { now = { ...now, ...change }; for (const listener of listeners) listener(); };
const listen = (listener: () => void): (() => void) => { listeners.add(listener); return () => listeners.delete(listener); };
// another window turned them on or off, perhaps one of the old client
for (const type of ["storage", TURNED]) window.addEventListener(type, () => set({ on: alertsOn() }));

async function turn(): Promise<void> {
  const { on } = now;
  try {
    const is = on ? (await turnOff(), false) : await turnOn();
    set({ on: is, said: is ? t.alertsOn : on ? t.alertsOff : t.alertsBlocked });
  } catch (error) { console.warn(error); set({ said: t.alertsFailed }); }
  clearTimeout(silence);
  silence = setTimeout(() => set({ said: "" }), 4_000);
}

export function useAlerts() {
  const { on, said } = useSyncExternalStore(listen, () => now);
  return { can: canAlert(), icon: on ? BellRing : Bell, on, turn: () => void turn(), said };
}

export const AlertButton = ({ can, icon: Icon, on, turn }: ReturnType<typeof useAlerts>) => can && <button type="button" className={TOOL} aria-label={t.alerts} title={`${t.alerts} · ${t.alertsNow(on)}`} aria-pressed={on} onClick={turn}><Icon size={16} /></button>;
