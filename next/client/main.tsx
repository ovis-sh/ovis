import { type ComponentType, StrictMode, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import type { Pane } from "../protocol/v1.ts";
import { Drafts } from "./drafts.ts";
import { keptUnder } from "./kept.ts";
import { Outbox } from "./outbox.ts";
import { useNarrow } from "./parts.tsx";
import type { PcKept, PcView } from "./pc.ts";
import { Pcs } from "./pcs.ts";
import { ReadMarks } from "./read.ts";
import { List } from "./screens/list.tsx";
import { followTheme } from "./settings.ts";
import { language, t } from "./words.ts";
import "./style.css";

/** What every screen is given: the PCs as they are known now, what its path names (`/pane/:pane` gives `pane`), and what this device keeps. */
export interface ScreenProps { pcs: readonly PcView[]; at: Record<string, string>; outbox: Outbox; drafts: Drafts; read: ReadMarks }

/** Every screen beside the list and the path it stands at, after /next. A new one is its file and its line; any other path is the list alone. */
const SCREENS: readonly (readonly [path: string, screen: ComponentType<ScreenProps>])[] = [];

/** What `path` names in `pattern`, or null when it is another path. */
function match(pattern: string, path: string): Record<string, string> | null {
  const [wanted, given] = [pattern, path].map((text) => text.split("/").filter(Boolean));
  if (wanted!.length !== given!.length || !wanted!.every((part, i) => part.startsWith(":") || part === given![i])) return null;
  try { return Object.fromEntries(wanted!.flatMap((part, i) => part.startsWith(":") ? [[part.slice(1), decodeURIComponent(given![i]!)]] : [])); } catch { return null; }
}

/** Whether the page before this one is the list, so that the arrow back goes there and leaves no second list behind. */
let fromList = false;

/** A link to a screen is a plain `<a href="/next/…">`: it changes the address and not the page. With `data-replace` it is another face of the same place. */
function onNavigate(changed: () => void): () => void {
  const follow = (event: MouseEvent): void => {
    const link = (event.target as Element).closest?.<HTMLAnchorElement>("a[href^='/next/']");
    if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (link.pathname === location.pathname) return;
    if (link.pathname === "/next/" && fromList) return history.back();
    if (link.dataset["replace"] === undefined) { fromList = /^\/next\/?$/.test(location.pathname); history.pushState(null, "", link.href); }
    else history.replaceState(null, "", link.href);
    changed();
  };
  const moved = (): void => { fromList = false; changed(); };
  document.addEventListener("click", follow);
  window.addEventListener("popstate", moved);
  return () => { document.removeEventListener("click", follow); window.removeEventListener("popstate", moved); };
}

function App({ all, outbox, drafts, read }: { all: Pcs } & Pick<ScreenProps, "outbox" | "drafts" | "read">) {
  const pcs = useSyncExternalStore(all.subscribe, all.views);
  const path = useSyncExternalStore(onNavigate, () => location.pathname.slice("/next".length));
  const narrow = useNarrow();
  const [Screen, at]: readonly [ComponentType<ScreenProps> | null, Record<string, string>] = SCREENS.flatMap(([pattern, Screen]) => { const at = match(pattern, path); return at ? [[Screen, at] as const] : []; })[0] ?? [null, {}];
  const given = { pcs, at, outbox, drafts, read };
  if (narrow) return Screen ? <Screen {...given} /> : <List {...given} />;
  return (
    <div className="beside">
      <List {...given} chosen={at["pane"] === undefined ? undefined : `${at["pc"] === undefined ? "" : `/pc/${encodeURIComponent(at["pc"])}`}|${at["pane"]}`} />
      {Screen ? <Screen {...given} /> : <main className="pane"><p className="empty">{t.pick}</p></main>}
    </div>
  );
}

/** The part of the window a keyboard leaves free, which a phone's browser does not take off the page by itself. */
function followKeyboard(): void {
  const view = window.visualViewport;
  if (!view) return;
  const fit = (): void => {
    if (view.scale > 1.01) return;
    document.documentElement.style.setProperty("--height", `${view.height}px`);
    if (view.offsetTop > 0) window.scrollTo(0, 0);
  };
  view.addEventListener("resize", fit);
  view.addEventListener("scroll", fit);
  fit();
}

async function start(): Promise<void> {
  document.documentElement.lang = language;
  followTheme();
  followKeyboard();
  const [before, outbox, drafts, read] = await Promise.all([keptUnder<PcKept>("pc:"), Outbox.open(), Drafts.open(), ReadMarks.open()]);
  const all = new Pcs(before);

  let live = "";
  all.subscribe(() => {
    const pcs = all.views();
    read.follow(pcs);
    const now = pcs.filter(({ connection }) => connection === "live").map(({ address }) => address).join();
    if (now !== live) { live = now; outbox.wake(); }
    const waiting = pcs.flatMap(({ entities }) => [...entities.values()]).filter((entity): entity is Pane => entity.kind === "pane" && entity.agent !== null && entity.status === "blocked").length;
    document.title = waiting > 0 ? `(${waiting}) Ovis` : "Ovis";
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) all.keepNow(); else { all.wake(); outbox.wake(); } });
  window.addEventListener("pagehide", all.keepNow);
  window.addEventListener("online", () => { all.wake(); outbox.wake(); });

  createRoot(document.getElementById("root")!).render(<StrictMode><App all={all} outbox={outbox} drafts={drafts} read={read} /></StrictMode>);
}
void start();
if (import.meta.env.PROD) void navigator.serviceWorker?.register("/next/sw.js").catch((error: unknown) => { console.warn(error); });
