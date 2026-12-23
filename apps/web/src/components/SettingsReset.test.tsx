/** "2 changed" on a line of More settings leads to two rows that can be put back. */
import { afterEach, beforeEach, expect, it } from "bun:test";
import { act } from "react";

import { openPage, type Page } from "../lib/page.fixture.ts";
import { loadSettings, saveSettings, SettingsProvider } from "../lib/settings.ts";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings-model.ts";
import { sanitizeSettings } from "../lib/settings-sanitize.ts";
import { SETTINGS_PAGES } from "../lib/settingsPages.ts";
import { SettingsPagesFixture } from "./SettingsPage.fixture.tsx";
import { SETTINGS } from "./SettingsTable.tsx";

let page: Page;
beforeEach(() => {
  page = openPage();
  page.setGlobals({ ResizeObserver: page.window.ResizeObserver });
});
afterEach(() => page.close());

/** one other value for each setting that is not a switch; the rest are turned over */
const OTHER: Partial<Settings> = {
  workingStyle: "dot", agentMarks: "mono", phoneTabs: "header", fileFontSize: 20, terminalLineHeight: 1.4, markdownStyle: "tinted", chatWidth: "wide", fileOpen: "popup",
  webLinks: "tab", terminalDisplayMode: "original", terminalWheelSpeed: 3, terminalScrollbackMb: 2, predictiveEcho: "always", terminalRenderer: "dom", usageSort: "used",
  terminalSecretField: true, pcLoad: false,
} as Partial<Settings>;

it("can be put back, each setting behind More settings that says it was changed", async () => {
  const turned = Object.fromEntries(Object.entries(DEFAULT_SETTINGS).filter(([, value]) => typeof value === "boolean").map(([key, value]) => [key, !value]));
  saveSettings(sanitizeSettings({ ...turned, ...OTHER }));
  const pages = SETTINGS_PAGES.filter(({ parent }) => parent === "more").map(({ id }) => id);
  await page.render(<SettingsProvider><SettingsPagesFixture pages={pages} facts={{ herdrRuntime: "herdr" }} /></SettingsProvider>);
  const saved = loadSettings();
  const rows = pages.flatMap((id) => SETTINGS[id].flatMap(({ rows }) => rows))
    .filter(({ keys }) => keys.some((key) => JSON.stringify(saved[key]) !== JSON.stringify(DEFAULT_SETTINGS[key])))
    .flatMap(({ id }) => [...page.container.querySelectorAll<HTMLElement>(`[data-setting="${id}"]`)].filter((row) => row.matches(".settings-row")));
  expect(rows.length).toBeGreaterThan(25);
  expect(rows.filter((row) => row.querySelector(".settings-reset") === null).map((row) => row.dataset["setting"])).toEqual([]);
  // and one press puts it back
  const chat = page.one('[data-setting="chatWidth"] .settings-reset');
  await act(async () => { chat.click(); });
  expect([loadSettings().chatWidth, page.container.querySelector('[data-setting="chatWidth"] .settings-reset')]).toEqual([DEFAULT_SETTINGS.chatWidth, null]);
});
