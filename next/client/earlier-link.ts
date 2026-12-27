/** What a link of the earlier client asks for by name. */
const NAMES = ["machine", "ws", "pane", "view", "file", "sidebar", "settings", "section", "new", "read"];
/** Whole pages of the earlier settings that have a counterpart in the new ones. */
const PAGES = ["appearance", "chat", "terminal", "alerts", "shortcuts", "agents", "permissions", "models", "usage", "runtime", "devices", "github", "experimental", "about"];
/** Where the parts of the earlier settings stand now that are not at the top of the page they are asked for on: the page, and the card on it by its `part` (settings-parts.tsx). */
const PARTS: Readonly<Record<string, readonly [page: string, part?: string]>> = {
  sidebar: ["appearance", "sidebar"], "sidebar-more": ["appearance", "sidebar"], typography: ["appearance", "typography"], "typography-more": ["appearance", "typography"],
  conversation: ["chat", "conversation"], composer: ["chat", "composer"], "composer-more": ["chat", "composer"], "quick-replies": ["chat", "quick-replies"], "file-viewer": ["chat", "files"], "file-viewer-more": ["chat", "files"],
  "alert-pcs": ["alerts", "alerts-from"], connect: ["devices"], pcs: ["devices"], remote: ["devices"], "connect-others": ["devices"], "remote-more": ["devices"], devices: ["devices", "access"], "sidebar-pcs": ["devices", "sidebar"], relay: ["devices", "relay"], "relay-usage": ["devices", "relay-data"],
  "plan-limits": ["usage"], "other-accounts": ["usage"], "usage-accounts": ["usage"], "usage-connection": ["usage"], "agent-claude": ["models"], "agent-codex": ["models"], "agent-models": ["models"], "agent-permissions": ["permissions"], runtime: ["runtime"],
};
const OWN = "shell-pc-";

/** What this device knows of what a link names. */
export interface Known {
  /** Whether the list has this PC, which the browser reaches by itself. */
  listed: (server: string) => boolean;
  /** Whether the earlier client keeps a form for new work on this PC, half filled in. */
  drafted: (machine: string) => boolean;
  /** A phone app turns alerts on by its own means. */
  inApp: boolean;
}

/** Whether `search` is that of a link of the earlier client. */
export const isEarlier = (search: string): boolean => { const want = new URLSearchParams(search); return NAMES.some((name) => want.has(name)); };

/** The screen that shows what a link of the earlier client does; null where only that can. With the workspace that it names beside the pane, by which the screens see whether it is still the same one (next/client/linked.ts). */
export function arrival(search: string, { listed, drafted, inApp }: Known): string | null {
  const want = new URLSearchParams(search);
  if (want.get("read")) return null;
  const named = want.get("machine") || "local", machine = named.startsWith(OWN) ? named.slice(OWN.length) : named, pane = want.get("pane"), file = want.get("file");
  if (machine !== named && !listed(machine)) return null;
  const pc = machine === "local" ? "" : `/pc/${encodeURIComponent(machine)}`, ws = want.get("ws"), settings = want.get("settings"), create = want.get("new");
  if (create) {
    // only the earlier form can take fields from a link
    if (create !== "workspace" || settings || pane || ws || file || ["cwd", "name", "agent"].some((field) => want.has(field)) || drafted(named)) return null;
    return `${pc}/new`;
  }
  // the sign-in to the account is only in the earlier ones
  if (settings && want.get("section") === "account") return null;
  // a part that is not known, or that was the first of its page, is found at the top of that
  const [to, part] = settings && PARTS[want.get("section") ?? ""] || [], page = to ?? (settings === "environments" ? "devices" : settings === "integrations" ? "agents" : settings);
  if (page) {
    if (page === "alerts" && inApp) return null;
    if (page !== "menu" && !PAGES.includes(page)) return null;
    if (!pane && !ws && !file) return page === "menu" ? "/settings" : `/settings/${page}${part ? `?part=${part}` : ""}`;
  }
  if (!pane && file) return null;
  if (!pane && !ws) return "/";
  // Resolve the workspace before laying settings over it. Even without a workspace name, a remote pane may need
  // the earlier screens if its PC is still on an older Ovis.
  const at = pane ? `pane/${encodeURIComponent(pane)}${file ? `/file/${encodeURIComponent(file)}` : want.get("view") === "terminal" ? "/terminal" : ""}` : "";
  const check = ws || pc || page ? `?ws=${encodeURIComponent(ws ?? "")}${page ? `&settings=${page}` : ""}` : "";
  return `${pc}/${at}${check}`;
}
