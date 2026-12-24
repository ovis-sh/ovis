import type { AlertDevice, AlertKey } from "../protocol/v1.ts";
import { within } from "./outbox.ts";
import { recall, remember } from "./remember.ts";
import { alertsOf, alertsOff, setAlerts, settings } from "./settings.ts";
import { fetch, SERVED, troubled } from "./way.ts";
import { language } from "./words.ts";
import { worker } from "./worker.ts";

/** They could not be turned on when somebody last wanted that. */
const FAILED = "ovis:next-alerts";
/** On is what this browser allows and nobody turned off, here or in the old client: the two have one switch and one address at the push service, and the PC alerts for the one that was opened last. */
const wanted = (): boolean => canAlert() && Notification.permission === "granted" && !alertsOff();
export const alertsOn = (): boolean => wanted() && !broken();
/** Somebody wants them and the push brings none. */
export const alertsMissed = (): boolean => wanted() && broken();
/** The push service did not take the last one, as far as the PC was asked for that. */
let refused = false;
const broken = (): boolean => refused || recall(FAILED) === "failed";
/** An iPhone can only as an app on the home screen, and a page without https nowhere. */
export const canAlert = (): boolean => SERVED && "Notification" in window && "PushManager" in window && "serviceWorker" in navigator && "locks" in navigator;
/** Why this page can have none, on a page that a PC has served: an app looks after them itself. */
export const whyNone = (): "https" | "home" | "browser" | null => {
  if (!SERVED || canAlert()) return null;
  if (!isSecureContext) return "https";
  const { userAgent, maxTouchPoints } = navigator;
  return (/iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)) && !matchMedia("(display-mode: standalone)").matches ? "home" : "browser";
};

/** Only Chrome and what is built from it, on Android and on a PC, may show less after a push than before. */
const TAKES_BACK = "userAgentData" in navigator;

const WISHES: AlertDevice["wishes"] = { off: settings.silentPcs, questions: alertsOf.question, permissions: alertsOf.permission, finished: alertsOf.done, failed: alertsOf.error, workers: alertsOf.workers };

/** What the PC was told, for the worker, in the cache it has: a browser may give the device a new address while no page is open. */
const kept = (): Promise<Cache> => caches.open("ovis-next");
const READY_MS = 10_000;

const where = (endpoint = ""): string => `/v1/alerts${endpoint && `?endpoint=${encodeURIComponent(endpoint)}`}`;

/** One after the other, over all windows and the worker: one that still subscribes would undo what another turned off. */
const inTurn = async <T>(turn: () => Promise<T>) => { try { return await navigator.locks.request("ovis-next-alerts", turn); } finally { window.dispatchEvent(new Event(TURNED)); } };
/** Whether they are on may be otherwise now. */
export const TURNED = "ovis-alerts";

/** At each start, as the browser and the PC may both have forgotten this device. */
export const stayOn = async (): Promise<void> => { if (wanted()) await inTurn(async () => wanted() && subscribe()); };

/** Asks the browser and tells the PC; false where the person or the browser says no. */
export async function turnOn(): Promise<boolean> {
  // before any wait: Safari and Firefox ask only on a press
  if (!canAlert() || await Notification.requestPermission() !== "granted") return false;
  setAlerts(true);
  remember(FAILED, "failed");
  // the address that was refused would be refused again
  return refused ? turnOnAnew() : inTurn(subscribe);
}

async function subscribe(): Promise<boolean> {
  // one that is not allowed or never gets ready would leave the button without a word
  const late = new Promise<never>((_, reject) => { setTimeout(() => reject(new Error("The service worker is not ready")), READY_MS); });
  const [{ pushManager }, answer] = await Promise.all([Promise.race([worker(), late]), fetch(where(), { signal: within(READY_MS) })]);
  if (!answer.ok) throw new Error(`The PC has no alerts: ${answer.status}`);
  const { key } = await answer.json() as AlertKey;
  let subscription = await pushManager.getSubscription();
  for (let tries = 0; tries < 2; tries++) {
    // made for another PC's key, or for one this PC does not have any more
    if (subscription && text(subscription.options.applicationServerKey) !== key) { await subscription.unsubscribe(); subscription = null; }
    // what the browser or the PC refuses is known from now on, also where somebody turned them on long ago
    subscription ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }).catch((error: unknown) => { remember(FAILED, "failed"); throw error; });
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
  if (recall(FAILED) === "failed") return "unmade";
  const subscription = await (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription();
  if (!subscription) return null;
  const answer = await fetch(where(subscription.endpoint), { signal: within(READY_MS) });
  if (!answer.ok) return undefined;
  const is = (await answer.json() as AlertKey).refused === true;
  if (is !== refused) { refused = is; window.dispatchEvent(new Event(TURNED)); }
  return is ? "refused" : null;
}

/** Gives this device's address up, here and at the PC. */
async function leave(): Promise<void> {
  refused = false;
  const subscription = await (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription();
  if (!subscription) return;
  // a PC that is off finds the address gone when it uses it next
  void fetch(where(subscription.endpoint), { method: "DELETE", keepalive: true }).catch(() => {});
  await subscription.unsubscribe();
}
export const turnOff = (): Promise<void> => inTurn(async () => {
  setAlerts(false);
  await kept().then((all) => all.delete(where())).catch((error: unknown) => { console.warn(error); });
  await leave();
});
/** For another address, where the push service does not take the one there was. They stay on: with the page closed before it is done, the next start goes on with it. */
export const turnOnAnew = (): Promise<boolean> => inTurn(async () => { await leave(); return subscribe(); });

const text = (key: ArrayBuffer | null): string => btoa(String.fromCharCode(...new Uint8Array(key ?? new ArrayBuffer(0)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** So long after the last touch or key somebody still counts as here, as in the old client; the PC is told again so often. */
const USED_MS = 2 * 60_000, HERE_MS = 30_000;
/** Tells the PC while somebody uses this page: alerts wait meanwhile, on every device. */
export function tellHere(): void {
  let used = Date.now(), told = -Infinity, timer: ReturnType<typeof setTimeout> | undefined;
  const tell = (): void => {
    timer = undefined;
    if (document.hidden || !document.hasFocus() || Date.now() - used > USED_MS) return;
    const wait = told + HERE_MS - Date.now();
    if (wait <= 0) {
      told = Date.now();
      void fetch("/v1/here", { method: "POST" }).catch(() => {});
    }
    timer = setTimeout(tell, wait > 0 ? wait : HERE_MS);
  };
  const use = (event: Event): void => {
    // a page that moves under a pointer that lies still says so too
    if (event instanceof PointerEvent && event.type === "pointermove" && !event.movementX && !event.movementY) return;
    used = Date.now();
    if (timer === undefined) tell();
  };
  // who comes back within the time is here still, before any touch
  const back = (): void => { if (timer === undefined) tell(); };
  window.addEventListener("focus", back);
  document.addEventListener("visibilitychange", back);
  for (const kind of ["keydown", "pointerdown", "pointermove", "wheel"]) window.addEventListener(kind, use, { capture: true, passive: true });
  tell();
}
