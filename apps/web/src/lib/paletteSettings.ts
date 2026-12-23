import type { Translate } from "./i18n.ts";
import { settingsPage, type SettingsPageId } from "./settingsPages.ts";

export interface SettingsPageEntry {
  id: SettingsPageId;
  section?: string;
  label: string;
  /** the page it is opened from, or the one that holds the group */
  detail?: string;
  aliases: string;
}

/**
 * After the pages come the groups a setting is looked for by but whose page's words do not say it,
 * as Zed's settings search lands on the setting: each is found by its heading and the labels of the
 * settings it holds, a touch screen's and a desktop's alike.
 */
export function settingsPageEntries(t: Translate): SettingsPageEntry[] {
  const name = (id: SettingsPageId): string => settingsPage(id)!.label(t);
  const page = (id: SettingsPageId, ...aliases: string[]): SettingsPageEntry => {
    const parent = settingsPage(id)!.parent;
    return { id, label: name(id), ...(parent === undefined ? {} : { detail: name(parent) }), aliases: aliases.join(" ") };
  };
  const group = (id: SettingsPageId, section: string, label: string, ...aliases: string[]): SettingsPageEntry => ({ id, section, label, detail: name(id), aliases: aliases.join(" ") });
  return [
    page("appearance", t("theme themes palette dark light mode colors density language sidebar logos")),
    page("typing", t("terminal key bar keyboard clipboard"), t("Composer"), t("Enter sends"), t("Return inserts a new line")),
    page("sidebar", t("Sidebar rows"), t("Agents order"), t("Status indicators")),
    page("chat", t("chat message width composer enter send thinking code"), t("Show thinking"), t("Panes open in")),
    page("usage", t("Plan limits"), t("Subscription usage"), t("plan limits quota meters"), t("Show plan limits"), t("Meters show"), t("Limit shown")),
    page("alerts", t("notifications sound push bell needs input finished")),
    page("agents", t("agents hooks claude codex install")),
    page("environments", t("Connect devices"), t("Other PCs"), t("Add PC"), t("machines computers plugins phone pair relay QR code Remote PCs")),
    page("about", t("About"), t("version update release herdr")),
    page("more"),
    page("colors", t("Dark theme"), t("Light theme")),
    page("text", t("Typography"), t("Interface font size"), t("Interface font"), t("Terminal font"), t("Terminal font size"), t("Chat font size"), t("Density")),
    page("key-bar", t("Edit key bar"), t("terminal key bar keyboard clipboard")),
    page("quick-replies", t("Show above the message box")),
    page("more-appearance", t("Theme file"), t("Chat font"), t("File text size"), t("Terminal line height"), t("Chat Markdown"), t("Working indicator"), t("Agent logos")),
    page("more-typing", t("Composer buttons"), t("Paste and send button"), t("Artifacts chip"), t("Suggestion chip"), t("Send queued messages automatically"), t("Attach long pastes"), t("Password field")),
    page("shortcuts", t("keyboard keys bindings hotkeys")),
    page("more-sidebar", t("Sidebar filter"), t("Show the sidebar on hover"), t("Agents under workspaces")),
    page("more-chat", t("Chat width"), t("Collapse work"), t("Show delegated tasks")),
    page("files", t("Open files"), t("Web links"), t("Browser for links"), t("Wrap long lines"), t("Edit text files")),
    page("terminal", t("Terminal display mode"), t("Scrollback"), t("Runtime"), t("Terminal runtime"), t("In use"), t("Terminal drawing"), t("herdr window"), "Ghostty"),
    page("more-alerts", t("Needs permission"), t("Stopped on an error"), t("Alerts from")),
    page("more-usage", t("Read usage from"), t("Sort accounts")),
    page("more-agents", t("Permissions"), t("Permission mode"), t("Sandbox and approvals"), t("Skip confirmations for every agent"), t("Models"), t("Model"), t("Effort"), t("Agent integrations"), t("Agent skills")),
    page("more-environments", t("phone install keep screen on app"), t("GitHub"), t("Show pull requests"), t("pull requests PR badge gh repository"), t("Ovis relay")),
    page("experimental", t("Named agent groups"), t("Lock pinned agents"), t("Collie"), t("Codex panes: let Codex select and scroll"), t("OMP: side conversations chip")),
    group("agents", "guide", t("Setup guide"), t("onboarding first run getting started welcome")),
    group("usage", "other-accounts", t("Other accounts"), t("Add account"), t("Hub")),
    group("more-environments", "sidebar-pcs", t("Show in sidebar"), t("hide PCs on this device")),
  ];
}

export function actionAliases(t: Translate): Readonly<Record<string, string>> {
  return {
    new: t("create workspace session start"),
    "new-tab": t("create tab add"),
    "rename-tab": t("edit tab name title"),
    "split-right": t("divide pane layout side"),
    "split-down": t("divide pane layout below"),
    "split-right-open": t("divide pane layout side"),
    "split-down-open": t("divide pane layout below"),
    zoom: t("maximize fullscreen full screen focus"),
    "close-pane": t("kill stop end remove pane split"),
    "close-tab": t("kill stop end remove tab"),
    "close-other-tabs": t("kill stop end remove all other tabs but this"),
    "close-tabs-right": t("kill stop end remove tabs right after following"),
    view: t("lens chat terminal conversation"),
    sidebar: t("panel drawer hide show"),
    "filter-sidebar": t("search find narrow sidebar"),
    theme: t("dark light mode appearance colors"),
    settings: t("preferences options config"),
    "add-pc": t("remote machine computer connect address"),
    notifications: t("alerts push bell"),
    lock: t("logout log out lock"),
    files: t("folder explorer open file"),
    refresh: t("reload update sync"),
    "local-page": t("web browser localhost port site address"),
  };
}

export interface SearchableRow<T> {
  item: T;
  title: string;
  aliases?: string | undefined;
}

function normalize(text: string): string {
  return text.toLocaleLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Rows a query finds, best first. A title that holds every word of the query is a strong match
 * (the whole title, then its start, then anywhere in it); a row found only through its aliases is a
 * weak match and comes after every strong one, as T3 Code sorts a secondary hit last.
 */
export function rankByTitle<T>(query: string, rows: readonly SearchableRow<T>[]): T[] {
  const needle = normalize(query);
  if (needle === "") return rows.map((row) => row.item);
  const words = needle.split(" ");
  const found: { item: T; index: number; rank: number }[] = [];
  rows.forEach((row, index) => {
    const title = normalize(row.title);
    const all = `${title} ${normalize(row.aliases ?? "")}`;
    if (words.every((word) => title.includes(word))) {
      found.push({ item: row.item, index, rank: title === needle ? 3 : title.startsWith(needle) ? 2 : 1 });
    } else if (words.every((word) => all.includes(word))) {
      found.push({ item: row.item, index, rank: 0 });
    }
  });
  return found.sort((a, b) => b.rank - a.rank || a.index - b.index).map((entry) => entry.item);
}

export interface SettingsPageRequest {
  page: SettingsPageId;
  section?: string | undefined;
}

/**
 * The page the palette asked Settings to open. The dialog mounts per opening and reads it when it
 * mounts; it clears it once it has, and the palette clears it on its own opening, so a request the
 * dialog never saw cannot steer a later opening.
 */
let requested: SettingsPageRequest | null = null;

export function requestSettingsPage(request: SettingsPageRequest | null): void {
  requested = request;
}

export function requestedSettingsPage(): SettingsPageRequest | null {
  return requested;
}
