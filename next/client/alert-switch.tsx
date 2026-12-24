import { Bell, BellOff, BellRing } from "lucide-react";
import { useSyncExternalStore } from "react";
import { alertsMissed, alertsOn, canAlert, TURNED, turnOff, turnOn } from "./alerts.ts";
import { TOOL } from "./parts.tsx";
import { SERVED } from "./way.ts";
import { t } from "./words.ts";

/** Whether the alerts of this device are on, and what is to be said of that for a moment. To turn them on may take longer than somebody stays on the screen they did it from. */
let now = { on: alertsOn(), said: "" }, silence: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const set = (change: Partial<typeof now>): void => { now = { ...now, ...change }; for (const listener of listeners) listener(); };
const listen = (listener: () => void): (() => void) => { listeners.add(listener); return () => listeners.delete(listener); };
// another window turned them on or off, perhaps one of the old client
for (const type of ["storage", TURNED]) window.addEventListener(type, () => set({ on: alertsOn() }));

async function turn(): Promise<void> {
  const { on } = now, why = async (): Promise<string> => (await import("./no-alerts.ts")).whyNone();
  try {
    if (!canAlert()) set({ said: await why() });
    else {
      const is = on ? (await turnOff(), false) : await turnOn();
      set({ on: is, said: is ? t.alertsOn : on ? t.alertsOff : t.alertsBlocked });
    }
  } catch (error) { console.warn(error); set({ said: alertsMissed() ? await why().catch(() => t.alertsFailed) : t.alertsFailed }); }
  clearTimeout(silence);
  // as long as it takes to read it
  silence = setTimeout(() => set({ said: "" }), 3_000 + now.said.length * 60);
}

export function useAlerts() {
  const { on, said } = useSyncExternalStore(listen, () => now);
  // an app looks after them itself
  return { can: SERVED, icon: !canAlert() ? BellOff : on ? BellRing : Bell, on, turn: () => void turn(), said };
}

export const AlertButton = ({ can, icon: Icon, on, turn }: ReturnType<typeof useAlerts>) => can && <button type="button" className={TOOL} aria-label={t.alerts} title={`${t.alerts} · ${t.alertsNow(on)}`} aria-pressed={on} onClick={turn}><Icon size={16} /></button>;
