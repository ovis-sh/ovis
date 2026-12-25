import { Bell, BellOff, BellRing, type LucideIcon } from "lucide-react";
import { alertsOff, setAlerts } from "./alert-settings.ts";
import { alertsNow as pushed, alertTrouble, canAlert, stayOn, TURNED, turnOff, turnOn } from "./alerts.ts";
import type { Later } from "./later.ts";
import type { News } from "./news.ts";
import type { Pcs } from "./pcs.ts";
import { SERVED } from "./way.ts";
import { t } from "./words.ts";

export type AlertState = "on" | "page" | "here" | "off";
/** `here`: none reaches this device, but the open page tells of them all the same. */
const stands = (): AlertState => { const is = pushed(); return is === "off" && !alertsOff() ? "here" : is; };
/** How it is with the alerts of this device, and what is to be said of that for a moment. To turn them on may take longer than somebody stays on the screen they did it from. */
let now: { is: AlertState; said: string } = { is: stands(), said: "" }, silence: ReturnType<typeof setTimeout> | undefined, watching = false;
const listeners = new Set<() => void>();
const set = (change: Partial<typeof now>): void => { now = { ...now, ...change }; for (const listener of listeners) listener(); };
export const listen = (listener: () => void): (() => void) => { listeners.add(listener); return () => listeners.delete(listener); };
export const state = () => now;
// another window turned them on or off, perhaps one of the old client
for (const type of ["storage", TURNED]) window.addEventListener(type, () => set({ is: stands() }));

export const iconOf = (is: AlertState): LucideIcon => is === "off" ? BellOff : is === "on" ? BellRing : Bell;

/** Keeps this device's push subscription up to date and shows open-page alerts where no push can bring them. */
export function watch(all: Pcs, useNews: Later<News>): void {
  if (watching) return;
  watching = true;
  const warn = (error: unknown): void => { console.warn(error); };
  const look = (): void => { if (pushed() === "page") Promise.all([import("./alone.ts"), useNews.get()]).then(([{ begin }, news]) => { begin(news, all); }).catch(warn); };
  for (const type of ["storage", TURNED]) window.addEventListener(type, look);
  look();
  // the bell is not to say that they come where the last one was refused
  const ask = (): void => { if (SERVED && !document.hidden) alertTrouble().catch(warn); };
  void stayOn().catch(warn).then(ask);
  document.addEventListener("visibilitychange", ask);
}

export async function turn(asked?: Promise<NotificationPermission>): Promise<void> {
  const { is, said } = now, why = async (): Promise<string> => (await import("./no-alerts.ts")).whyNone();
  try {
    // pressed again while it is said why no more than those of the open page can be had
    if (is === "on" || is === "page" || is === "here" && said) { if (canAlert()) await turnOff(); else setAlerts(false); set({ said: t.alertsOff }); }
    else if (canAlert() && await turnOn(asked)) set({ said: t.alertsOn });
    else {
      const words = canAlert() ? t.alertsBlocked : await why();
      // the open page needs nobody's leave
      setAlerts(true);
      set({ said: `${words} ${t.alertsAgain}` });
    }
  } catch (error) { console.warn(error); const words = stands() === "page" ? await why().catch(() => t.alertsFailed) : t.alertsFailed; set({ said: stands() === "here" ? `${words} ${t.alertsAgain}` : words }); }
  set({ is: stands() });
  clearTimeout(silence);
  // as long as it takes to read it
  silence = setTimeout(() => set({ said: "" }), 3_000 + now.said.length * 60);
}
