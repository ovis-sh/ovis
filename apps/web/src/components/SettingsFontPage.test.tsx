/** Settings → Text → a font: one out of a list, with nothing to type. */
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act } from "react";

import { USER_FONTS_PATH } from "../../../../packages/protocol/user-fonts.ts";
import { actUntil, openPage, type Page } from "../lib/page.fixture.ts";
import { loadSettings, saveSettings, SettingsProvider } from "../lib/settings.ts";
import { sanitizeSettings } from "../lib/settings-sanitize.ts";
import { TerminalFontPage } from "./SettingsFontPage.tsx";

describe("the list of terminal fonts", () => {
  let page: Page;
  let fetch: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
  beforeEach(() => {
    page = openPage();
    // a phone: nothing is asked of the browser, and no field to search stands over a short list
    Object.defineProperty(page.window, "matchMedia", { configurable: true, value: (query: string) => ({ matches: query.includes("pointer: coarse"), addEventListener() {}, removeEventListener() {} }) });
    fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) =>
      String(input instanceof Request ? input.url : input).includes(USER_FONTS_PATH) ? Response.json({ fonts: [{ file: "ServedMono.woff2", family: "Served Mono", weight: 400, style: "normal", bytes: 1, version: "1" }] }) : new Response(null, { status: 404 }), { preconnect: globalThis.fetch.preconnect }));
  });
  afterEach(async () => { try { await page.close(); } finally { fetch.mockRestore(); } });

  const names = () => [...page.container.querySelectorAll('[role="radio"]')].map((option) => option.textContent);
  const pick = (family: string) => act(async () => { [...page.container.querySelectorAll<HTMLButtonElement>("[data-font]")].find((option) => option.dataset["font"] === family)!.click(); });
  const chosen = () => page.container.querySelector('[role="radio"][aria-checked="true"]')?.getAttribute("data-font") ?? null;
  /** the page, over a name typed in an earlier version */
  const open = async (typed = ""): Promise<void> => {
    saveSettings(sanitizeSettings({ terminalFontFamily: typed }));
    await page.render(<SettingsProvider><TerminalFontPage /></SettingsProvider>);
    await actUntil(() => names().some((name) => name?.startsWith("Served Mono")), "the fonts the PC serves");
  };

  it("offers Ovis's own font and those the PC serves, and takes one by a press", async () => {
    await open();
    expect(page.container.querySelector('input[type="search"]') === null).toBe(true);
    expect(names()).toEqual(["Default · JetBrains Mono", "Served MonoFrom this PC"]);
    expect(chosen()).toBe("");
    await pick('"Served Mono"');
    expect(loadSettings().terminalFontFamily).toBe('"Served Mono"');
    expect(chosen()).toBe('"Served Mono"');
    await pick("");
    expect(loadSettings().terminalFontFamily).toBe("");
  });

  it("keeps a name somebody typed before as it is, chosen, and a press away while the page is open", async () => {
    const typed = '"Fira Code", D2Coding';
    await open("Fira Code, D2Coding");
    expect(chosen()).toBe(typed);
    expect(names()).toContain("Fira Code, D2CodingYour own font");
    await pick("");
    expect(loadSettings().terminalFontFamily).toBe("");
    await pick(typed);
    expect(loadSettings().terminalFontFamily).toBe(typed);
  });

  it("knows a typed name for the font it is, whatever its case or quotes", async () => {
    await open("served mono");
    expect(names()).toEqual(["Default · JetBrains Mono", "Served MonoFrom this PC"]);
    expect(chosen()).toBe('"Served Mono"');
    expect(loadSettings().terminalFontFamily).toBe('"served mono"');
  });
});
