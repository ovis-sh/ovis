import { describe, expect, it } from "bun:test";

import { readLink } from "../lib/deepLink.ts";
import { translate } from "../lib/i18n.ts";
import { settingsPageEntries } from "../lib/paletteSettings.ts";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings-model.ts";
import { SETTINGS_PAGES, type SettingsPageId } from "../lib/settingsPages.ts";
import type { SettingsHere } from "./SettingsFacts.tsx";
import { changedCount, MORE_OF, rowsHere, SETTINGS, settingsPlace } from "./SettingsTable.tsx";

const t = (text: string): string => translate("en", text);
const LINES = SETTINGS_PAGES.flatMap(({ id }) => SETTINGS[id].flatMap(({ rows }) => rows.map((line) => ({ page: id, ...line }))));

/** a computer, with a mouse and one PC, as Ovis comes */
const here = (over: Partial<SettingsHere> = {}, settings: Partial<Settings> = {}): SettingsHere => ({
  settings: { ...DEFAULT_SETTINGS, ...settings }, filters: { pcsOff: [] },
  touch: false, phone: false, filePanel: true, watching: false, pcs: 1, core: false, herdrWindow: true, ...over,
});

/** the settings with no line of their own: where each is set instead */
const SET_ELSEWHERE: Partial<Record<keyof Settings, string>> = {
  pinnedTabs: "a tab's menu", lockedAgents: "an agent's menu", agentGroupOf: "an agent's menu", sidebarLists: "the sidebar's own switch", diffStyle: "a diff's own switch",
  palette: "kept beside the themes for an older Ovis", paletteLight: "kept beside the themes for an older Ovis", paletteDark: "kept beside the themes for an older Ovis",
  keyBarExtras: "Edit key bar", keyBarCustomItems: "Edit key bar", keyBarOwnKeys: "Edit key bar", keyBarRevision: "Edit key bar", keyBarCustomStyle: "Edit key bar",
  terminalMirrorWrap: "Terminal display mode, of an older Ovis", fileFontBase: "File text size",
};

describe("the table of settings", () => {
  it("has a line for every setting Ovis keeps, or says where else it is set", () => {
    const listed = new Set(LINES.flatMap(({ keys }) => keys));
    const kept = Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[];
    expect(kept.filter((key) => !listed.has(key) && SET_ELSEWHERE[key] === undefined)).toEqual([]);
    expect(kept.filter((key) => listed.has(key) && SET_ELSEWHERE[key] !== undefined)).toEqual([]);
  });

  it("gives each line and each group of a page a name of its own, and each line one place on any device", () => {
    for (const { id } of SETTINGS_PAGES) {
      const groups = SETTINGS[id].flatMap((group) => [group.id, ...group.also ?? []]);
      const lines = SETTINGS[id].flatMap(({ rows }) => rows.map((line) => line.id));
      expect([id, groups]).toEqual([id, [...new Set(groups)]]);
      expect([id, lines]).toEqual([id, [...new Set(lines)]]);
    }
    for (const device of [here(), here({ touch: true, phone: true, filePanel: false }), here({ touch: true })]) {
      const shown = SETTINGS_PAGES.flatMap(({ id }) => rowsHere(id, device)).flatMap(({ keys }) => keys).filter((key) => key !== "keyBarItems");
      expect(shown.filter((key, at) => shown.indexOf(key) !== at)).toEqual([]);
    }
  });

  it("keeps the key bar in front where it is drawn, on a touch screen, and behind More settings elsewhere", () => {
    const at = (device: SettingsHere) => SETTINGS_PAGES.filter(({ id }) => rowsHere(id, device).some((line) => line.id === "keyBarItems")).map(({ id }) => id);
    expect([at(here({ touch: true, phone: true })), at(here())]).toEqual([["typing"], ["more-typing"]]);
  });

  it("puts every rarely used page a step under More settings, and one of them under each page that leaves something out", () => {
    for (const [front, more] of Object.entries(MORE_OF)) {
      expect([front, SETTINGS_PAGES.find(({ id }) => id === more)?.parent]).toEqual([front, "more"]);
      expect(rowsHere(more, here({ pcs: 2 }, { showUsage: true })).length).toBeGreaterThan(0);
    }
  });

  it("counts what is not as Ovis comes, on a page and on those behind it", () => {
    expect(changedCount("more", here())).toBe(0);
    const changed = here({}, { chatWidth: "wide", foldWork: !DEFAULT_SETTINGS.foldWork, chatFontFamily: "Inter", agentPermissions: { grok: "always" } as unknown as Settings["agentPermissions"], sidebarRows: "one" });
    expect([changedCount("more-chat", changed), changedCount("more-appearance", changed), changedCount("more-agents", changed)]).toEqual([2, 1, 1]);
    // the one in front is not among them
    expect(changedCount("more", changed)).toBe(4);
    // nor one this device does not offer
    expect(changedCount("more-chat", { ...changed, phone: true })).toBe(1);
  });

  it("counts none that was put back by hand to what it came as, though it is stored now", () => {
    // no touch screen here: Enter sends, and a password is typed into the terminal
    const back = here({}, { terminalInputMode: "direct", enterSends: true, terminalSecretField: false, pcLoad: true, terminalScrollbackMb: 10 });
    expect([changedCount("typing", back), changedCount("more", { ...back, core: true })]).toEqual([0, 0]);
    const away = here({}, { terminalInputMode: "line", enterSends: false, terminalSecretField: true, pcLoad: false, terminalScrollbackMb: 5 });
    expect([changedCount("typing", away), changedCount("more", { ...away, core: true })]).toEqual([2, 3]);
  });
});

describe("where a link to Settings lands", () => {
  const place = (search: string): (string | null)[] => {
    const link = readLink(search);
    const { page, section } = settingsPlace(link.settings, link.section ?? null);
    return [page, section];
  };

  // the links the window of v0.5.19 and those before it had: its pages, and the groups on them
  it.each([
    ["appearance", "appearance", null], ["appearance&section=theme", "appearance", "theme"], ["appearance&section=typography", "text", "typography"],
    ["appearance&section=interface", "appearance", "language"], ["appearance&section=sidebar", "sidebar", "sidebar"], ["appearance&section=sidebar-more", "more-sidebar", "sidebar-more"],
    ["appearance&section=typography-more", "more-appearance", "typography-more"],
    ["chat", "chat", null], ["chat&section=conversation", "chat", "conversation"], ["chat&section=composer", "typing", "composer"], ["chat&section=composer-more", "more-typing", "composer-more"], ["chat&section=chat-more", "more-chat", "conversation-more"],
    ["chat&section=quick-replies", "quick-replies", "quick-replies"], ["chat&section=file-viewer", "files", "file-viewer"], ["chat&section=file-viewer-more", "files", "file-viewer"], ["chat&section=links", "files", "file-viewer"],
    ["browser", "files", "file-viewer"],
    ["terminal", "terminal", null], ["terminal&section=terminal", "terminal", "terminal"], ["terminal&section=terminal-more", "terminal", "terminal"],
    ["alerts", "alerts", null], ["alerts&section=alert-pcs", "more-alerts", "alert-pcs"],
    ["shortcuts", "shortcuts", null], ["shortcuts&section=herdr-keys", "shortcuts", "herdr-keys"],
    ["usage", "usage", null], ["usage&section=plan-limits", "usage", "plan-limits"], ["usage&section=other-accounts", "usage", "other-accounts"], ["usage&section=usage-connection", "usage", "usage-connection"],
    ["agents", "agents", null], ["agents&section=guide", "agents", "guide"], ["agents&section=install", "agents", "install"], ["agents&section=agent-skills", "more-agents", "agent-skills"], ["integrations", "agents", null],
    ["models", "more-agents", "agent-models"], ["agents&section=agent-claude", "more-agents", "agent-models"], ["permissions", "more-agents", "agent-permissions"], ["permissions&section=skip-all", "more-agents", "skip-all"],
    ["environments", "environments", null], ["environments&section=account", "environments", "account"], ["environments&section=connect", "environments", "connect"], ["environments&section=pcs", "environments", "pcs"], ["devices", "environments", null],
    ["environments&section=sidebar-pcs", "more-environments", "sidebar-pcs"], ["environments&section=relay", "more-environments", "relay"], ["environments&section=phone-more", "more-environments", "phone-more"], ["remote", "environments", "devices"],
    ["github", "more-environments", "github"], ["github&section=github-accounts", "more-environments", "github-accounts"],
    ["runtime", "terminal", "runtime"], ["about&section=runtime", "terminal", "runtime"], ["about&section=plugins", "terminal", "plugins"],
    ["about", "about", null], ["about&section=updates", "about", "updates"], ["about&section=herdr-update", "about", "herdr-update"], ["about&section=telemetry", "about", "telemetry"],
    ["experimental", "experimental", null], ["experimental&section=experimental-agents", "experimental", "experimental-agents"],
  ])("takes ?settings=%s to %s, %s", (asked, page, section) => {
    expect(place(`?settings=${asked}`)).toEqual([page, section]);
  });

  it("finds a setting by its own name, whichever page a link gives for it", () => {
    for (const line of LINES.filter(({ id }, at) => LINES.findIndex((other) => other.id === id) === at)) {
      const { page, section } = settingsPlace("appearance", line.id);
      expect([line.id, section]).toEqual([line.id, line.id]);
      expect([line.id, SETTINGS[page!].some(({ id, also, rows }) => id === line.id || also?.includes(line.id) === true || rows.some((each) => each.id === line.id))]).toEqual([line.id, true]);
    }
  });

  it("opens the page a link asks for though it names nothing on it, and no page for one it does not know", () => {
    expect([settingsPlace("usage", "gone"), settingsPlace("nowhere", null), settingsPlace(null, null)]).toEqual([{ page: "usage", section: "gone" }, { page: null, section: null }, { page: null, section: null }]);
  });

  it("holds each group the command palette opens", () => {
    for (const { id, section } of settingsPageEntries(t)) if (section !== undefined) expect([section, settingsPlace(id, section).page]).toEqual([section, id]);
    expect(new Set(settingsPageEntries(t).map(({ id }) => id))).toEqual(new Set(SETTINGS_PAGES.map(({ id }) => id).filter((id: SettingsPageId) => !id.startsWith("font-"))));
  });
});
