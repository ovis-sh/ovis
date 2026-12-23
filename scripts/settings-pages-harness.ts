import type { Page } from "playwright-core";
import type { SettingsPageId } from "../apps/web/src/lib/settingsPages.ts";
import { pressInSettings, sheetRisen } from "./settings-page.ts";

/** every page of Settings: a new one fails the type check until it is named here */
const PAGES = Object.keys({
  appearance: true, colors: true, text: true, "font-interface": true, "font-terminal": true, typing: true, "key-bar": true, "quick-replies": true,
  sidebar: true, chat: true, usage: true, alerts: true, agents: true, environments: true, about: true, more: true,
  "more-appearance": true, "font-chat": true, "more-typing": true, shortcuts: true, "more-sidebar": true, "more-chat": true, files: true, terminal: true,
  "more-alerts": true, "more-usage": true, "more-agents": true, "more-environments": true, experimental: true,
} satisfies Record<SettingsPageId, true>) as SettingsPageId[];
const SETTINGS = { language: "en", showUsage: true, showQuickReplies: true };

const dialogOf = (page: Page) => page.getByRole("dialog", { name: "Settings", exact: true });
const openSettings = async (page: Page): Promise<void> => {
  // the page's own platform picks Mod (isMacPlatform in apps/web/src/lib/shortcutBindings.ts), so a page told it is an iPhone takes Meta
  const mac = await page.evaluate(() => /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent));
  await page.keyboard.press(`${mac ? "Meta" : "Control"}+Shift+Comma`);
  await page.locator(".settings-dialog").waitFor();
  await sheetRisen(page);
};
const closeSettings = async (page: Page): Promise<void> => {
  await sheetRisen(page);
  await pressInSettings(page.getByRole("button", { name: "Close settings", exact: true }));
  await page.locator(".settings-dialog").waitFor({ state: "detached" });
  await page.waitForFunction(() => (history.state as Record<string, unknown> | null)?.["ovis:settings"] === undefined);
};
const historyHolds = async (page: Page, step: string, holds: () => boolean): Promise<void> => {
  try { await page.waitForFunction(holds); }
  catch (error) {
    const seen = await page.evaluate(() => ({ state: history.state as unknown, address: location.search, dialogs: document.querySelectorAll(".settings-dialog").length, trace: (window as unknown as { historyTrace?: string[] }).historyTrace?.slice(-40) }));
    throw new Error(`${step}: the history never held it. ${JSON.stringify(seen, null, 1)}`, { cause: error });
  }
};
const openPalette = async (page: Page, query: string): Promise<void> => {
  await page.keyboard.press("ControlOrMeta+Shift+K");
  const input = page.locator(".command-palette input[type='search']");
  await input.waitFor();
  await input.fill(query);
  await page.waitForFunction((query) => document.querySelector<HTMLInputElement>(".command-palette input[type='search']")?.value === query, query);
  await sheetRisen(page, ".command-palette");
};

export { PAGES, SETTINGS, closeSettings, dialogOf, historyHolds, openPalette, openSettings };
