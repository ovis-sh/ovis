import type { AlertDevice, AlertKey } from "../protocol/v1.ts";
import { later } from "./later.ts";
import { within } from "./outbox.ts";
import { recall, remember } from "./remember.ts";
import { alertsOf, alertsOff, settings } from "./settings.ts";
import { fetch, SERVED, troubled } from "./way.ts";
import { language } from "./words.ts";

export const useWorker = later(() => import("./worker.ts"));

/** They could not be turned on when somebody last wanted that: "failed", or "push" where the browser made no address for them. */
export const FAILED = "ovis:next-alerts";
/** On is what this browser allows and nobody turned off, here or in the old client: the two have one switch and one address at the push service, and the PC alerts for the one that was opened last. */
const wanted = (): boolean => canAlert() && Notification.permission === "granted" && !alertsOff();
/** `page`: no push can bring them, and only an open page shows them itself (alone.ts). */
export const alertsNow = (): "on" | "page" | "off" => { const failed = recall(FAILED); return !wanted() || refused || failed === "failed" ? "off" : failed === "push" ? "page" : "on"; };
/** The push service did not take the last one, as far as the PC was asked for that. */
let refused = false;
export const isRefused = (): boolean => refused;
export const clearRefused = (): void => { refused = false; };
// another window has got a new address, or tries to
window.addEventListener("storage", ({ key }) => { if (key === FAILED) refused = false; });
/** An iPhone can only as an app on the home screen, and a page without https nowhere. */
export const canAlert = (): boolean => SERVED && "Notification" in window && "PushManager" in window && "serviceWorker" in navigator && "locks" in navigator;

/** Only Chrome and what is built from it, on Android and on a PC, may show less after a push than before. */
const TAKES_BACK = "userAgentData" in navigator;

const WISHES: AlertDevice["wishes"] = { off: settings.silentPcs, questions: alertsOf.question, permissions: alertsOf.permission, finished: alertsOf.done, failed: alertsOf.error, workers: alertsOf.workers };

/** What the PC was told, for the worker, in the cache it has: a browser may give the device a new address while no page is open. */
export const kept = (): Promise<Cache> => caches.open("ovis-next");
const READY_MS = 10_000;

export const where = (endpoint = ""): string => `/v1/alerts${endpoint && `?endpoint=${encodeURIComponent(endpoint)}`}`;

/** One after the other, over all windows and the worker: one that still subscribes would undo what another turned off. */
export const inTurn = async <T>(turn: () => Promise<T>) => { try { return await navigator.locks.request("ovis-next-alerts", turn); } finally { window.dispatchEvent(new Event(TURNED)); } };
/** Whether they are on may be otherwise now. */
export const TURNED = "ovis-alerts";

/** At each start, as the browser and the PC may both have forgotten this device. */
export const stayOn = async (): Promise<void> => { if (wanted()) await inTurn(async () => wanted() && subscribe()); };

export async function subscribe(): Promise<boolean> {
  // one that is not allowed or never gets ready would leave the button without a word
  const late = new Promise<never>((_, reject) => { setTimeout(() => reject(new Error("The service worker is not ready")), READY_MS); });
  const [{ pushManager }, answer] = await Promise.all([Promise.race([useWorker.get().then(({ worker }) => worker()), late]), fetch(where(), { signal: within(READY_MS) })]);
  if (!answer.ok) throw new Error(`The PC has no alerts: ${answer.status}`);
  const { key } = await answer.json() as AlertKey;
  let subscription = await pushManager.getSubscription();
  for (let tries = 0; tries < 2; tries++) {
    // made for another PC's key, or for one this PC does not have any more
    if (subscription && text(subscription.options.applicationServerKey) !== key) { await subscription.unsubscribe(); subscription = null; }
    // what the browser or the PC refuses is known from now on, also where somebody turned them on long ago
    subscription ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }).catch((error: unknown) => { remember(FAILED, "push"); throw error; });
    const { endpoint, keys } = subscription.toJSON();
    const device = { endpoint: endpoint!, keys: { p256dh: keys!["p256dh"]!, auth: keys!["auth"]! }, language, wishes: WISHES, ...TAKES_BACK ? { over: true } : {} } satisfies AlertDevice;
    const { ok, status } = await fetch(where(), { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(device), signal: within(READY_MS) });
    if (ok) {
      remember(FAILED, null);
      // without it only a new address waits for the next page
      await kept().then((all) => all.put(where(), new Response(JSON.stringify(device)))).catch((error: unknown) => { console.warn(error); });
      return true;
    }
    remember(FAILED, "failed");
    if (status !== 410) throw new Error(`The PC did not take this device: ${status}`);
    await subscription.unsubscribe();
    subscription = null;
  }
  return false;
}

/** Why the alerts somebody wants do not reach this device, as far as anybody knows: it has no address for them, or its push service did not take the last one. undefined: that is not known yet. */
export async function alertTrouble(): Promise<"unmade" | "refused" | null | undefined> {
  if (troubled) return troubled();
  if (!wanted()) return null;
  if (recall(FAILED) !== null) return "unmade";
  const subscription = await (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription();
  if (!subscription) return null;
  const answer = await fetch(where(subscription.endpoint), { signal: within(READY_MS) });
  if (!answer.ok) return undefined;
  const is = (await answer.json() as AlertKey).refused === true;
  if (is !== refused) { refused = is; window.dispatchEvent(new Event(TURNED)); }
  return is ? "refused" : null;
}

const text = (key: ArrayBuffer | null): string => btoa(String.fromCharCode(...new Uint8Array(key ?? new ArrayBuffer(0)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
