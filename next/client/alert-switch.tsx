import { Bell, BellOff, BellRing } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { alertsNow as pushed, canAlert, clearRefused, FAILED, inTurn, isRefused, kept, subscribe, TURNED, where } from "./alerts.ts";
import { TOOL } from "./parts.tsx";
import { remember } from "./remember.ts";
import { alertsOff, setAlerts } from "./settings.ts";
import { fetch, SERVED } from "./way.ts";
import { t } from "./words.ts";

/** Gives this device's address up, here and at the PC. */
async function leave(): Promise<void> {
  clearRefused();
  const subscription = await (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription();
  if (!subscription) return;
  // a PC that is off finds the address gone when it uses it next
  void fetch(where(subscription.endpoint), { method: "DELETE", keepalive: true }).catch(() => {});
  await subscription.unsubscribe();
}
/** Asks the browser and tells the PC; false where the person or the browser says no. */
export async function turnOn(): Promise<boolean> {
  // before any wait: Safari and Firefox ask only on a press
  if (!canAlert() || await Notification.requestPermission() !== "granted") return false;
  setAlerts(true);
  remember(FAILED, "failed");
  // the address that was refused would be refused again
  return isRefused() ? turnOnAnew() : inTurn(subscribe);
}
export const turnOff = (): Promise<void> => inTurn(async () => {
  setAlerts(false);
  await kept().then((all) => all.delete(where())).catch((error: unknown) => { console.warn(error); });
  await leave();
});
/** For another address, where the push service does not take the one there was. They stay on: with the page closed before it is done, the next start goes on with it. */
export const turnOnAnew = (): Promise<boolean> => { remember(FAILED, "failed"); return inTurn(async () => { await leave(); return subscribe(); }); };

const CAN = SERVED && !("Capacitor" in window);
/** `here`: none reaches this device, but the open page tells of them all the same. */
const stands = (): "on" | "page" | "here" | "off" => { const is = pushed(); return is === "off" && !alertsOff() ? "here" : is; };
/** How it is with the alerts of this device, and what is to be said of that for a moment. To turn them on may take longer than somebody stays on the screen they did it from. */
let now = { is: stands(), said: "" }, silence: ReturnType<typeof setTimeout> | undefined;
const view = () => ({ can: CAN, icon: now.is === "off" ? BellOff : now.is === "on" ? BellRing : Bell, is: now.is, turn: () => void turn(), said: now.said });
let shown = view();
const listeners = new Set<() => void>();
const set = (change: Partial<typeof now>): void => { now = { ...now, ...change }; shown = view(); for (const listener of listeners) listener(); };
export const listen = (listener: () => void): (() => void) => { listeners.add(listener); return () => listeners.delete(listener); };
export const snapshot = () => shown;
// another window turned them on or off, perhaps one of the old client
for (const type of ["storage", TURNED]) window.addEventListener(type, () => set({ is: stands() }));

async function turn(): Promise<void> {
  const { is, said } = now, why = async (): Promise<string> => (await import("./no-alerts.ts")).whyNone();
  try {
    // pressed again while it is said why no more than those of the open page can be had
    if (is === "on" || is === "page" || is === "here" && said) { if (canAlert()) await turnOff(); else setAlerts(false); set({ said: t.alertsOff }); }
    else if (canAlert() && await turnOn()) set({ said: t.alertsOn });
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

export function useAlerts() {
  // an app that shows this page has its own, and nothing of them can be turned here
  return useSyncExternalStore(listen, snapshot);
}

let earlyActed = false;
export function AlertButton({ can, icon: Icon, is, turn, tapped }: ReturnType<typeof useAlerts> & { tapped?: boolean }) {
  useEffect(() => { if (can && tapped && !earlyActed) { earlyActed = true; turn(); } }, [can, tapped, turn]);
  return can && <button type="button" className={TOOL} aria-label={t.alerts} title={`${t.alerts} · ${t.alertsNow(is)}`} aria-pressed={is === "page" || is === "here" ? "mixed" : is === "on"} onClick={turn}><Icon size={16} /></button>;
}
