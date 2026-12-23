import type { Locator, Page } from "playwright-core";
import type { SettingsPageId } from "../apps/web/src/lib/settingsPages.ts";

/**
 * Waits for a sheet (Settings by default, or the palette) to finish rising: on a phone it rises from
 * the bottom edge, and a click aimed at it while it rises lands where its control was, not where it
 * is (on a loaded runner, the X's click landed on Settings' header under it, and Settings stayed open).
 */
export async function sheetRisen(page: Page, selector = ".settings-dialog"): Promise<void> {
  await page.waitForFunction((selector) => document.querySelector(selector)?.getAnimations().length === 0, selector);
}

/**
 * Presses a control in Settings once the press can reach it. A settings row the pointer rests on shows its help
 * sentence, which can lie over a control outside that row (a long one in Korean or Japanese, on Back to settings or
 * a button below); a pointer going to the control leaves the row, which hides the sentence, so the pointer goes
 * there first; the click then re-finds the control and retries its hit test until nothing lies over it.
 */
export async function pressInSettings(control: Locator): Promise<void> {
  await control.hover({ force: true });
  await control.click();
}

/** the pages a computer shows as one, General, and a phone each by itself, the first of them on its opening screen */
const GENERAL: readonly SettingsPageId[] = ["appearance", "typing", "sidebar", "chat"];
/** the page a row of which opens this one; every page that is not here is in the menu */
const OPENED_FROM: Partial<Record<SettingsPageId, SettingsPageId>> = {
  colors: "appearance", text: "appearance", "font-interface": "text", "font-terminal": "text", "key-bar": "typing", "quick-replies": "typing",
  "more-appearance": "more", "font-chat": "more-appearance", "more-typing": "more", shortcuts: "more", "more-sidebar": "more", "more-chat": "more", files: "more", terminal: "more",
  "more-alerts": "more", "more-usage": "more", "more-agents": "more", "more-environments": "more", experimental: "more",
};

/** Waits for a page of Settings to be drawn, whichever way it was opened, and gives its list. */
export async function settingsPageShown(page: Page, id: SettingsPageId): Promise<Locator> {
  const narrow = await page.locator(".settings-dialog .settings-nav").count() === 0;
  const shown = !GENERAL.includes(id) ? id : !narrow ? "appearance" : id === "appearance" ? "home" : id;
  const body = page.locator(`.settings-dialog .settings-body[data-page="${shown}"]`);
  await body.waitFor();
  return body;
}

/**
 * Opens a page of Settings the way a person gets there, from wherever Settings stands: by the menu on a computer, or
 * back to the first screen on a phone, then by the row of each page on the way. Gives the page's list of settings.
 */
export async function openSettingsPage(page: Page, id: SettingsPageId): Promise<Locator> {
  const dialog = page.locator(".settings-dialog");
  // Settings arrives in its own chunk: one opened by the address (?settings=) is drawn after the app is live
  await dialog.locator(".settings-body").first().waitFor();
  await sheetRisen(page);
  // the key bar is set in front where fingers type, and behind More settings where a keyboard does
  const fingers = await page.evaluate(() => matchMedia("(pointer: coarse)").matches);
  const before = (at: SettingsPageId): SettingsPageId | undefined => at === "key-bar" && !fingers ? "more-typing" : OPENED_FROM[at];
  const way = [id];
  for (let at = before(id); at !== undefined; at = before(at)) way.unshift(at);
  const menu = dialog.locator(".settings-nav");
  if (await menu.count() > 0) await pressInSettings(menu.locator(`[data-settings-page="${GENERAL.includes(way[0]!) ? "appearance" : way[0]!}"]`));
  else {
    const back = dialog.locator(".settings-back");
    while (await back.count() > 0) {
      const from = await dialog.locator(".settings-body").getAttribute("data-page");
      await pressInSettings(back);
      await dialog.locator(`.settings-body:not([data-page="${from}"])`).waitFor();
    }
    if (way[0] !== "appearance") way.unshift("appearance");
  }
  let body = await settingsPageShown(page, way[0]!);
  for (const next of way.slice(1)) {
    await pressInSettings(body.locator(`[data-opens="${next}"]`));
    body = await settingsPageShown(page, next);
  }
  return body;
}

/** one setting's row on the page that is open, by the name a link gives it (components/SettingsTable.tsx) */
export function settingRow(page: Page, name: string): Locator {
  return page.locator(`.settings-dialog .settings-body [data-setting="${name}"]`);
}

/** One side of the Colors page: the themes for dark screens or for light ones, each with its own kind first and the other behind a button. */
export function themeSide(page: Page, side: "dark" | "light") {
  const cards = page.locator(`.settings-dialog [data-section="${side}-theme"]`);
  const card = (id: string): Locator => cards.locator(`[data-picture="${id}"]`);
  return {
    async selectOption(id: string): Promise<void> {
      await cards.waitFor();
      // a theme of the other kind is listed once its button was pressed
      if (await card(id).count() === 0) await pressInSettings(cards.locator("button[aria-expanded='false']"));
      await card(id).click();
      await cards.locator(`[data-picture="${id}"][aria-checked="true"]`).waitFor();
    },
    /** lists the themes of the other kind too, as its button does */
    async showAll(): Promise<void> { await pressInSettings(cards.locator("button[aria-expanded='false']")); },
    async inputValue(): Promise<string> {
      return (await cards.locator('[role="radio"][aria-checked="true"]').getAttribute("data-picture")) ?? "";
    },
    async listed(): Promise<string[]> {
      await cards.waitFor();
      return cards.locator("[data-picture]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-picture") ?? ""));
    },
  };
}
