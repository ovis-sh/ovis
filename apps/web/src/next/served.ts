import type { Handed, Way } from "../../../../next/client/way.ts";
import type { Pc } from "../../../../next/protocol/v1.ts";
import type { PhonePcs } from "./pcs.ts";
import { ITSELF, ready, Shown, until } from "./shown.ts";
import type { reach } from "./way.ts";

/**
 * On a page that a PC has served, before the new client starts. Beside that PC and those it passes on to there may be some
 * that this browser reaches by itself: by the account somebody is signed in to here, or by a pairing it keeps. Where there
 * is neither, nothing of what it takes to reach one is loaded.
 */
const shown = new Shown(null);
const warn = (error: unknown): void => { console.warn("Ovis: the PCs of this browser were not looked for", error); };

/** The page's PC and those it passes on to, their server ids by what it calls them; `known` once it has said it, now or on the last visit, or is silent. */
let passedOn: ReadonlyMap<string, string> = new Map(), said!: () => void;
const known = new Promise<void>((resolve) => { said = resolve; setTimeout(resolve, 5_000); });
const shows: Way["shows"] = (now) => {
  const own = now.find(({ address }) => address === "")?.entities.get("pc") as Pc | undefined;
  if (!own) return;
  const before = passedOn;
  // once it was started anew it knows an id only when that PC has answered it
  passedOn = new Map([{ ...own, id: "" }, ...own.others ?? []].flatMap(({ id, server = before.get(id) }) => server ? [[id, server]] : []));
  said();
  if ([...passedOn.values()].join() !== [...before.values()].join()) loading?.then((pcs) => pcs.look()).catch(warn);
};

let loading: Promise<PhonePcs> | undefined;
/** Once for the page; where it fails, whoever needs it next tries anew. */
const load = (): Promise<PhonePcs> => loading ??= Promise.all([import("./pcs.ts"), known, bring()]).then(
  ([{ PhonePcs: Pcs }]) => new Pcs(shown, () => { /* the list says why it is not there */ }, undefined, () => new Set(passedOn.values())),
  (error: unknown) => { loading = undefined; throw error; },
);
/** What asks such a PC. It is there before one comes into the list, and on its way from the start where one of last time stands in it. */
let far: ReturnType<typeof reach> | undefined;
const bring = async (): Promise<ReturnType<typeof reach>> => far ??= (await import("./way.ts")).reach(load);
if (shown.list().length > 1) bring().catch(warn);

const isItself = (url: string): boolean => ITSELF.test(url);
/** As one that is refused: whoever opened it tries again. */
function none(): WebSocket {
  const socket = { readyState: WebSocket.CLOSED, onclose: null as (() => void) | null, send: () => {}, close: () => {} };
  queueMicrotask(() => { socket.onclose?.(); });
  return socket as unknown as WebSocket;
}

async function seek(): Promise<void> {
  if (loading || document.hidden) return;
  if (shown.list().length > 1 || await (await import("./reaches.ts")).reachesAny()) await load();
}
// one of last time is asked for at once, and brings it; to look for others comes after what somebody came to see
setTimeout(() => { seek().catch(warn); }, 1_000);
// somebody signs in on today's page, and comes back
document.addEventListener("visibilitychange", () => { seek().catch(warn); });

// a way that somebody handed in before goes first
(globalThis as { ovisWay?: Handed }).ovisWay ??= (near) => ({
  ...near,
  pcs: shown,
  shows,
  fetch: async (url, init = {}) => {
    if (!isItself(url)) return await near.fetch(url, init);
    const there = await ready(bring(), init);
    return there instanceof Response ? there : await there.fetch(url, init);
  },
  openSocket: (url) => isItself(url) ? far?.openSocket(url) ?? none() : near.openSocket(url),
  openAlone: (url) => { (isItself(url) ? far : near)?.openAlone?.(url); },
  address: async (url, signal) => isItself(url) ? await (await until(bring(), signal)).address(url, signal) : url,
  download: async (url) => {
    if (isItself(url)) return await bring().then((there) => there.download(url), () => "failed");
    Object.assign(document.createElement("a"), { href: url, download: "" }).click();
    return null;
  },
  // today's Ovis keeps such a PC under a name of its own (shown.ts)
  today: (pc = "", ...pane) => near.today(isItself(`${pc}/`) ? pc.replace("/pc/", "/pc/shell-pc-") : pc, ...pane),
});
