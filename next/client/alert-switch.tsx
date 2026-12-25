import { Bell, BellOff, BellRing } from "lucide-react";
import { useSyncExternalStore } from "react";
import { alertsNow as pushedNow, canAlert, TURNED, turnOff, turnOn } from "./alerts.ts";
import { TOOL } from "./parts.tsx";
import { alertsOff } from "./settings.ts";
import { SERVED } from "./way.ts";
import { t } from "./words.ts";

/** `here`: none reaches this device, but the open page tells of them all the same. */
const alertsNow = (): "on" | "page" | "here" | "off" => { const is = pushedNow(); return is === "off" && !alertsOff() ? "here" : is; };
/** How it is with the alerts of this device, and what is to be said of that for a moment. To turn them on may take longer than somebody stays on the screen they did it from. */
let now = { is: alertsNow(), said: "" }, silence: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const set = (change: Partial<typeof now>): void => { now = { ...now, ...change }; for (const listener of listeners) listener(); };
const listen = (listener: () => void): (() => void) => { listeners.add(listener); return () => listeners.delete(listener); };
// another window turned them on or off, perhaps one of the old client
for (const type of ["storage", TURNED]) window.addEventListener(type, () => set({ is: alertsNow() }));

async function turn(): Promise<void> {
  const { is } = now, why = async (): Promise<string> => (await import("./no-alerts.ts")).whyNone();
  try {
    if (!canAlert()) set({ said: await why() });
    else if (is === "off" || is === "here") set({ said: await turnOn() ? t.alertsOn : t.alertsBlocked });
    else { await turnOff(); set({ said: t.alertsOff }); }
  } catch (error) { console.warn(error); set({ said: alertsNow() === "page" ? await why().catch(() => t.alertsFailed) : t.alertsFailed }); }
  clearTimeout(silence);
  // as long as it takes to read it
  silence = setTimeout(() => set({ said: "" }), 3_000 + now.said.length * 60);
}

export function useAlerts() {
  const { is, said } = useSyncExternalStore(listen, () => now);
  // an app that shows this page has its own, and nothing of them can be turned here
  return { can: SERVED && !("Capacitor" in window), icon: !canAlert() ? BellOff : is === "on" ? BellRing : Bell, is, turn: () => void turn(), said };
}

export const AlertButton = ({ can, icon: Icon, is, turn }: ReturnType<typeof useAlerts>) => can && <button type="button" className={TOOL} aria-label={t.alerts} title={`${t.alerts} · ${t.alertsNow(is)}`} aria-pressed={is === "page" || is === "here" ? "mixed" : is === "on"} onClick={turn}><Icon size={16} /></button>;
