import type { AlertDevice, AlertKey } from "../protocol/v1.ts";
import { recall, remember, settings } from "./settings.ts";
import { language } from "./words.ts";

/** Whether somebody turned the alerts on, on this device. */
const ON = "ovis:next-alerts";
export const alertsOn = (): boolean => recall(ON) === "on" && canAlert() && Notification.permission === "granted";
/** An iPhone can only as an app on the home screen, and a page without https nowhere. */
export const canAlert = (): boolean => "Notification" in window && "PushManager" in window && "serviceWorker" in navigator;

/** Only Chrome and what is built from it, on Android and on a PC, may show less after a push than before. */
const TAKES_BACK = "userAgentData" in navigator;

const where = (endpoint = ""): string => `/v1/alerts${endpoint && `?endpoint=${encodeURIComponent(endpoint)}`}`;

/** Asks the browser and tells the PC; false where the person or the browser says no. Also at each start, as both may have forgotten it. */
export async function turnOn(): Promise<boolean> {
  if (!canAlert() || await Notification.requestPermission() !== "granted") return false;
  const [{ pushManager }, answer] = await Promise.all([navigator.serviceWorker.ready, fetch(where())]);
  if (!answer.ok) throw new Error(`The PC has no alerts: ${answer.status}`);
  const { key } = await answer.json() as AlertKey;
  let subscription = await pushManager.getSubscription();
  for (let tries = 0; tries < 2; tries++) {
    // made for another PC's key, or for one this PC does not have any more
    if (subscription && text(subscription.options.applicationServerKey) !== key) { await subscription.unsubscribe(); subscription = null; }
    subscription ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const { endpoint, keys } = subscription.toJSON();
    const device = { endpoint: endpoint!, keys: { p256dh: keys!["p256dh"]!, auth: keys!["auth"]! }, language, wishes: settings.alerts, ...TAKES_BACK ? { over: true } : {} } satisfies AlertDevice;
    const { ok, status } = await fetch(where(), { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(device) });
    if (ok) { remember(ON, "on"); return true; }
    if (status !== 410) throw new Error(`The PC did not take this device: ${status}`);
    await subscription.unsubscribe();
    subscription = null;
  }
  return false;
}

export async function turnOff(): Promise<void> {
  remember(ON, "off");
  const subscription = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
  if (!subscription) return;
  // a PC that is off finds the address gone when it uses it next
  await Promise.all([subscription.unsubscribe(), fetch(where(subscription.endpoint), { method: "DELETE" }).catch(() => {})]);
}

const text = (key: ArrayBuffer | null): string => btoa(String.fromCharCode(...new Uint8Array(key ?? new ArrayBuffer(0)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const HERE_MS = 30_000;
/** Tells the PC while somebody uses this page: alerts wait meanwhile, on every device. */
export function tellHere(): void {
  let told = 0;
  const used = (): void => {
    if (document.hidden || !document.hasFocus() || Date.now() - told < HERE_MS) return;
    told = Date.now();
    void fetch("/v1/here", { method: "POST" }).catch(() => { told = 0; });
  };
  for (const use of ["keydown", "pointerdown", "wheel"]) window.addEventListener(use, used, { capture: true, passive: true });
  used();
}
