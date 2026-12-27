/** What a link of the earlier client asks for by name. */
const NAMES = ["machine", "ws", "pane", "view", "file", "sidebar", "settings", "section", "new", "read"];
/** Whole pages of the earlier settings that have a counterpart in the new ones. A link to a particular row still needs its exact target. */
const PAGES = ["appearance", "chat", "terminal", "alerts", "shortcuts", "agents", "permissions", "models", "usage", "runtime", "devices", "github", "experimental", "about"];
const OWN = "shell-pc-";

/** What this device knows of what a link names. */
export interface Known {
  /** Whether the list has this PC, which the browser reaches by itself. */
  listed: (server: string) => boolean;
  /** Whether the earlier client keeps a form for new work on this PC, half filled in: that of a `tab` in this workspace, "" for one of any, or null for that of a new workspace. */
  drafted: (machine: string, tab: string | null) => boolean;
  /** A phone app turns alerts on by its own means. */
  inApp: boolean;
}

/** Whether `search` is that of a link of the earlier client. */
export const isEarlier = (search: string): boolean => { const want = new URLSearchParams(search); return NAMES.some((name) => want.has(name)); };

/** The workspace in which a link asks for a tab: the id of a pane of herdr begins with that of its own. */
const homeOf = (want: URLSearchParams): string => want.get("ws") || (/^([^:]+):/.exec(want.get("pane") ?? "")?.[1] ?? "");
/** The form of new work that a link asks for, after the address of its PC, with what the link says for it: the form looks at that itself (new-link.ts). A tab of no workspace is one of its own. null for another kind of thing. */
function newWork(want: URLSearchParams): string | null {
  const kind = want.get("new"), ws = kind === "tab" ? homeOf(want) : "", said = new URLSearchParams(["cwd", "name", "agent", "first"].flatMap((name) => want.getAll(name).map((value) => [name, value]))).toString();
  return kind === "workspace" || kind === "tab" ? `/new${ws ? `/${encodeURIComponent(ws)}` : ""}${said && `?${said}`}` : null;
}

/** The screen that shows what a link of the earlier client does; null where only that can. With the workspace that it names beside the pane, by which the screens see whether it is still the same one (next/client/linked.ts). */
export function arrival(search: string, { listed, drafted, inApp }: Known): string | null {
  const want = new URLSearchParams(search);
  if (want.get("read")) return null;
  const named = want.get("machine") || "local", machine = named.startsWith(OWN) ? named.slice(OWN.length) : named, pane = want.get("pane"), file = want.get("file");
  if (machine !== named && !listed(machine)) return null;
  const pc = machine === "local" ? "" : `/pc/${encodeURIComponent(machine)}`, ws = want.get("ws"), settings = want.get("settings"), create = want.get("new");
  if (create) {
    if (settings || file || drafted(named, create === "tab" ? homeOf(want) : null)) return null;
    const work = newWork(want);
    return work && pc + work;
  }
  const page = settings === "environments" ? "devices" : settings === "integrations" ? "agents" : settings;
  if (page) {
    if (page === "alerts" && inApp) return null;
    // Updates are at the top of About. Other sections, including account sign-in, have their own landing in the earlier ones.
    if (want.get("section") && !(page === "about" && want.get("section") === "updates")) return null;
    if (page !== "menu" && !PAGES.includes(page)) return null;
    if (!pane && !ws && !file) return page === "menu" ? "/settings" : `/settings/${page}`;
  }
  if (!pane && file) return null;
  if (!pane && !ws) return "/";
  // Resolve the workspace before laying settings over it. Even without a workspace name, a remote pane may need
  // the earlier screens if its PC is still on an older Ovis.
  const at = pane ? `pane/${encodeURIComponent(pane)}${file ? `/file/${encodeURIComponent(file)}` : want.get("view") === "terminal" ? "/terminal" : ""}` : "";
  const check = ws || pc || page ? `?ws=${encodeURIComponent(ws ?? "")}${page ? `&settings=${page}` : ""}` : "";
  return `${pc}/${at}${check}`;
}
