/** Opens the new Ovis while its PC is off or far: keeps the newest page and the page's own files, and nothing of /v1. */
const PAGE = "/next/";
/** So long the PC may take before the kept page is shown instead. */
const PATIENCE_MS = 1_500;
const cache = caches.open("ovis-next");
/** Under this name it has what the PC was told of this device for its alerts (next/client/alerts.ts). */
const DEVICE = "/v1/alerts";

// the page that installs this one came past it, so it is read once more: here, for while it activates every page waits
self.addEventListener("install", (event) => { event.waitUntil(fetch(PAGE).then(keep).catch(() => {}).then(() => self.skipWaiting())); });
self.addEventListener("activate", (event) => { event.waitUntil(self.clients.claim()); });

self.addEventListener("fetch", (event) => {
  const { request } = event, { origin, pathname } = new URL(request.url);
  if (request.method !== "GET" || origin !== location.origin) return;
  if (request.mode === "navigate") event.respondWith(page(event));
  else if (pathname.startsWith("/next/assets/")) event.respondWith(file(request));
});

async function page(event) {
  const kept = await (await cache).match(PAGE);
  const fresh = fetch(event.request);
  event.waitUntil(fresh.then((answer) => keep(answer.clone())).catch(() => {}));
  if (!kept) return fresh;
  return Promise.race([
    // what stands between here and the PC says 502 and the like when the PC is off
    fresh.then((answer) => answer.status >= 500 ? kept : answer, () => kept),
    new Promise((resolve) => { setTimeout(() => resolve(kept), PATIENCE_MS); }),
  ]);
}

/** A file's name changes with what is in it, so a kept one is always right. */
async function file(request) {
  const all = await cache, kept = await all.match(request);
  if (kept) return kept;
  const answer = await fetch(request);
  // a full disk takes nothing, and the page needs its file all the same
  if (answer.ok) await all.put(request, answer.clone()).catch(() => {});
  return answer;
}

/** One page after the other: each lets go of the files that are not its own. */
let keeping = Promise.resolve();
const keep = (answer) => keeping = keeping.then(() => keepPage(answer)).catch(() => {});

/** Keeps a page once its files are here too, and lets go of those of the page before it. */
async function keepPage(answer) {
  if (!answer.ok || answer.redirected || !answer.headers.get("content-type")?.includes("text/html")) return;
  const all = await cache, before = await (await all.match(PAGE))?.text(), html = await answer.clone().text();
  const files = [...html.matchAll(/"(\/next\/assets\/[^"]+)"/g)].map(([, path]) => path);
  // another page than ours, as one to sign in, or the one that is kept
  if (files.length === 0 || html === before) return;
  await all.addAll(files);
  // its pictures and the parts it fetches later came before this was there to keep them; only its code names them
  const code = await Promise.all(files.map(async (path) => (await all.match(path)).text()));
  const named = new Set([...code.join().matchAll(/(?:assets|[`"']\.)\/([\w.-]+\.(?:png|js|css))/g)].map(([, name]) => `/next/assets/${name}`));
  // one that is not to be had takes no other with it: it is asked for again when it is needed
  await Promise.all([...named].map((path) => all.add(path).catch(() => {})));
  await all.put(PAGE, answer);
  // letters stay: they are many files, and the same in the next page
  for (const { url } of await all.keys()) if (!url.endsWith(".woff2") && ![PAGE, DEVICE, ...files, ...named].includes(new URL(url).pathname)) await all.delete(url);
}

// ── Alerts (next/server/alerts.ts sends them, `Alert` in next/protocol/v1.ts says what is in one) ─────────────────────

const ALERT_WORDS = {
  en: { elsewhere: "Answered elsewhere.", gone: "The question changed or was answered already. Tap to see it.", unsure: "The answer may not have arrived. Tap to see the question." },
  ko: { elsewhere: "다른 곳에서 답했어요.", gone: "질문이 바뀌었거나 이미 답했어요. 눌러서 확인하세요.", unsure: "답이 전달되지 않았을 수 있어요. 눌러서 질문을 확인하세요." },
};
/** So long the words that stand in for a call that is over stay. */
const OVER_MS = 8_000;
const LOOKS = { icon: "/icons/icon-192.png?v=sheep2", badge: "/icons/badge-96.png?v=sheep2" };
const quiet = (alert, body) => self.registration.showNotification(alert.title ?? "Ovis", { ...LOOKS, body, tag: alert.tag, silent: true, renotify: false, data: { ...alert, buttons: [] } });

self.addEventListener("push", (event) => { event.waitUntil(event.data.json().kind === "over" ? takeBack(event.data.json()) : call(event.data.json())); });
self.addEventListener("notificationclick", (event) => {
  const { data } = event.notification, option = event.action;
  event.notification.close();
  event.waitUntil(option ? answer(data, option) : open(data));
});

/** The browser gave this device a new address, perhaps while no page is open: the PC is told as the page told it (next/client/alerts.ts). */
self.addEventListener("pushsubscriptionchange", (event) => { event.waitUntil(moved(event)); });
async function moved({ newSubscription }) {
  const told = await (await cache).match(DEVICE);
  if (!told) return;
  const { key } = await (await fetch("/v1/alerts")).json();
  const { endpoint, keys } = (newSubscription ?? await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })).toJSON();
  // somebody turned them off meanwhile
  if (!await (await cache).match(DEVICE)) return void await (await self.registration.pushManager.getSubscription())?.unsubscribe();
  // where it does not get there, the next page that opens tells it
  await reach("/v1/alerts", "PUT", { ...await told.json(), endpoint, keys });
}

/** What the PC answers, asked again where it does not, for a phone that was asleep has no network yet; null where it never did. */
async function reach(path, method, wanted) {
  const body = JSON.stringify(wanted);
  for (const wait of [0, 2_000, 5_000]) {
    await new Promise((resolve) => { setTimeout(resolve, wait); });
    try {
      const said = await fetch(path, { method, headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(10_000) });
      if (said.status < 500) return { ok: said.ok, text: await said.text() };
    } catch { /* once more */ }
  }
  return null;
}

const windows = async () => (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).filter(({ url }) => `${new URL(url).pathname}/`.startsWith(PAGE));
const watched = async () => (await windows()).some(({ visibilityState }) => visibilityState === "visible");

async function call(alert) {
  const before = await self.registration.getNotifications({ tag: alert.tag }), silent = await watched();
  await self.registration.showNotification(alert.title, {
    ...LOOKS, body: alert.text, tag: alert.tag, data: alert, silent, renotify: !silent,
    actions: (alert.buttons ?? []).map(({ option, label }) => ({ action: option, title: label })),
  });
  // an iPhone keeps the one before beside the new one, whatever its tag
  for (const old of before) if (old.data?.mark !== alert.mark) old.close();
}

/** Takes back the call that is over, and no other: a newer one of the same pane stays. */
async function takeBack(alert) {
  const shown = await self.registration.getNotifications(), mine = shown.filter(({ data }) => data?.tag === alert.tag && data.mark === alert.mark);
  // a browser shows words of its own when a push leaves nothing to see
  if (await watched() || shown.length > mine.length) return mine.forEach((old) => old.close());
  await quiet({ ...alert, ...mine[0]?.data }, ALERT_WORDS[alert.language].elsewhere);
  await new Promise((resolve) => { setTimeout(resolve, OVER_MS); });
  for (const old of await self.registration.getNotifications({ tag: alert.tag })) if (old.data?.mark === alert.mark) old.close();
}

/** Answers from the alert. Whoever does not hear that it arrived is told so. */
async function answer(alert, option) {
  // the PC knows a request that it had before
  const said = await reach(`/v1/panes/${encodeURIComponent(alert.pane)}/answer`, "POST", { request: crypto.randomUUID(), question: alert.question, options: [option], text: null });
  const result = said?.ok ? JSON.parse(said.text).result : "unclear", words = ALERT_WORDS[alert.language];
  if (result !== "delivered") await unanswered(alert, result === "gone" ? words.gone : words.unsure);
}
async function unanswered(alert, body) {
  // what the pane calls for now says more
  if ((await self.registration.getNotifications({ tag: alert.tag })).length === 0) await quiet(alert, body);
}

async function open({ pane }) {
  const there = pane ? `/next/pane/${encodeURIComponent(pane)}` : PAGE, all = await windows();
  const window = all.find(({ focused }) => focused) ?? all[0];
  if (!window) return self.clients.openWindow(there);
  // before it is in front, for a phone may refuse that; and after, for a page that slept did not hear it
  window.postMessage({ open: there });
  await window.focus().then(() => window.postMessage({ open: there }), () => self.clients.openWindow(there));
}
