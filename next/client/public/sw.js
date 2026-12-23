/** Opens the new Ovis while its PC is off or far: keeps the newest page and the page's own files, and nothing of /v1. */
const PAGE = "/next/";
/** So long the PC may take before the kept page is shown instead. */
const PATIENCE_MS = 1_500;
const cache = caches.open("ovis-next");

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
  // its pictures came before this was there to keep them; only its code names them
  const code = await Promise.all(files.map(async (path) => (await all.match(path)).text()));
  const pictures = [...new Set(code.join().match(/\/next\/assets\/[\w.-]+\.png/g))];
  await all.addAll(pictures);
  await all.put(PAGE, answer);
  for (const { url } of await all.keys()) if (![PAGE, ...files, ...pictures].includes(new URL(url).pathname)) await all.delete(url);
}
