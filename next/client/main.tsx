import { type ComponentType, StrictMode, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { PcConnection, type PcView } from "./pc.ts";
import { List } from "./screens/list.tsx";
import "./style.css";

/** What every screen is given: the PC, and what its path names (`/pane/:pane` gives `pane`). */
export interface ScreenProps { pc: PcView; at: Record<string, string> }

/** Every screen and the path it stands at, after /next. A new one is its file and its line; the first is where any other path leads. */
const SCREENS: readonly (readonly [path: string, screen: ComponentType<ScreenProps>])[] = [["/", List]];

/** What `path` names in `pattern`, or null when it is another path. */
function match(pattern: string, path: string): Record<string, string> | null {
  const [wanted, given] = [pattern, path].map((text) => text.split("/").filter(Boolean));
  if (wanted!.length !== given!.length || !wanted!.every((part, i) => part.startsWith(":") || part === given![i])) return null;
  return Object.fromEntries(wanted!.flatMap((part, i) => part.startsWith(":") ? [[part.slice(1), decodeURIComponent(given![i]!)]] : []));
}

/** A link to a screen is a plain `<a href="/next/…">`: it changes the address and not the page. */
function onNavigate(changed: () => void): () => void {
  const follow = (event: MouseEvent): void => {
    const link = (event.target as Element).closest?.<HTMLAnchorElement>("a[href^='/next/']");
    if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    history.pushState(null, "", link.href);
    changed();
  };
  document.addEventListener("click", follow);
  window.addEventListener("popstate", changed);
  return () => { document.removeEventListener("click", follow); window.removeEventListener("popstate", changed); };
}

const connection = new PcConnection();
document.addEventListener("visibilitychange", () => { if (!document.hidden) connection.wake(); });

function App() {
  const pc = useSyncExternalStore(connection.subscribe, connection.view);
  const path = useSyncExternalStore(onNavigate, () => location.pathname.slice("/next".length));
  for (const [pattern, Screen] of SCREENS) {
    const at = match(pattern, path);
    if (at) return <Screen pc={pc} at={at} />;
  }
  return <List pc={pc} at={{}} />;
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
