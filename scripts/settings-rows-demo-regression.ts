import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { appContext } from "./app-context.ts";
import { buildDemoApp, buildDevelopmentDemoApp } from "./demo-build.ts";
import { DEMO_FILE_PREVIEW_SCRIPT } from "./demo-file-preview.ts";
import { partUnits } from "./script-parts.ts";
import { openSettingsPage, settingRow, settingsPageShown, themeSide } from "./settings-page.ts";
import { SETTINGS, closeSettings, dialogOf, historyHolds, openPalette, openSettings } from "./settings-pages-harness.ts";
import { DEMO_HC_VERSION } from "../apps/web/site/demo/fixtures.ts";
import machinesFixture from "../apps/web/site/demo/fixtures/machines.json";
import { DEFAULT_SETTINGS, TERMINAL_FONT_DEFAULT_DESKTOP, TERMINAL_FONT_DEFAULT_MOBILE } from "../apps/web/src/lib/settings-model.ts";
import { TERMINAL_FONT_MAX, TERMINAL_FONT_MIN } from "../apps/web/src/lib/settings-sanitize.ts";
import type { SettingsPageId } from "../apps/web/src/lib/settingsPages.ts";
import { checkChromeTmpdir } from "./chrome-path.ts";

// All files and HTTP traffic stay in these disposable, loopback-only apps; no herdr session is opened.
const app = mkdtempSync(join(tmpdir(), "herdr-settings-demo-"));
const devApp = mkdtempSync(join(tmpdir(), "herdr-settings-dev-"));

const HOLD_USAGE = `(() => {
  const fetch = window.fetch, held = [];
  let holding = true, asked = 0, made = 0;
  window.usageAsked = () => asked;
  window.releaseUsage = () => { holding = false; for (const go of held.splice(0)) go(); };
  window.fetch = (input, init) => {
    const path = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href).pathname;
    if (!holding || path !== "/api/usage") return fetch(input, init);
    asked += 1;
    return new Promise((resolve) => held.push(() => resolve(fetch(input, init))));
  };
  const Native = window.ResizeObserver, live = new Set();
  window.groupObservers = () => ({ made, live: live.size });
  window.ResizeObserver = class extends Native {
    observe(node, options) { if (node.dataset && node.dataset.section === "other-accounts") { made += 1; live.add(this); } return super.observe(node, options); }
    disconnect() { live.delete(this); return super.disconnect(); }
  };
})();
`;
interface HeldUsage { usageAsked: () => number; releaseUsage: () => void; groupObservers: () => { made: number; live: number } }

/**
 * The Other accounts group, whose accounts wait for the server's answer, on React's development build:
 * StrictMode runs the landing's effect, its cleanup and the effect again, and the group is still
 * followed into view when the held answer comes.
 */
async function heldGroupLanding(browser: import("playwright-core").Browser, url: string): Promise<void> {
  const context = await appContext(browser, { viewport: { width: 390, height: 360 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: "en" });
  try {
    await context.addInitScript((settings) => localStorage.setItem("ovis:settings", settings), JSON.stringify(SETTINGS));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const body = page.locator(".settings-body:not([hidden])");
    const accounts = body.locator("[data-section='other-accounts'] .usage-accounts");
    const observers = () => page.evaluate(() => (window as unknown as HeldUsage).groupObservers());
    const land = async (): Promise<void> => {
      await page.goto(url);
      await page.locator(".conn-live").waitFor({ state: "attached" });
      await openPalette(page, "Other accounts");
      await page.locator(".palette-section[data-section='settings-pages'] [role='option']").first().click();
      await page.waitForFunction(() => (document.activeElement as HTMLElement | null)?.dataset.section === "other-accounts" && (window as unknown as HeldUsage).usageAsked() > 0);
      assert.equal(await accounts.count(), 0, "the accounts wait for the held answer");
    };
    await land();
    const replayed = await observers();
    assert.equal(replayed.live, 1, `one observer still follows the group after StrictMode's cleanup of the landing (${JSON.stringify(replayed)})`);
    assert.ok(replayed.made >= 2, `the follow was set up again after the replay's cleanup (${replayed.made} observers made)`);
    await page.evaluate(() => (window as unknown as HeldUsage).releaseUsage());
    await accounts.first().waitFor();
    await page.waitForFunction(() => {
      const body = document.querySelector(".settings-body:not([hidden])")?.getBoundingClientRect();
      const first = document.querySelector("[data-section='other-accounts'] .usage-accounts")?.getBoundingClientRect();
      return body !== undefined && first !== undefined && first.top >= body.top - 1 && first.top < body.bottom;
    });

    await land();
    assert.ok(await body.evaluate((node) => node.scrollTop) > 0, "the landing scrolled to the group");
    await page.keyboard.press("Home");
    await page.waitForFunction(() => document.querySelector(".settings-body:not([hidden])")?.scrollTop === 0);
    await page.evaluate(() => (window as unknown as HeldUsage).releaseUsage());
    await accounts.first().waitFor();
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    assert.equal(await body.evaluate((node) => node.scrollTop), 0, "a reader who scrolled away is not pulled back");
    assert.equal((await observers()).live, 0, "the reader's scroll ended the follow");
    assert.deepEqual(errors, []);
    console.log("PASS under development StrictMode the Other accounts group is followed into view when its held accounts arrive, and a reader's scroll ends it");
  } finally {
    await context.close();
  }
}

async function focusKept(browser: import("playwright-core").Browser, url: string): Promise<void> {
  const context = await appContext(browser, { viewport: { width: 1440, height: 900 }, locale: "en" });
  try {
    await context.addInitScript((settings) => localStorage.setItem("ovis:settings", settings), JSON.stringify(SETTINGS));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(url);
    await page.locator(".conn-live").waitFor({ state: "attached" });
    await openSettings(page);
    const dialog = dialogOf(page);
    const focusedOn = (selector: string) => page.evaluate((selector) => document.activeElement?.matches(selector) ?? false, selector);

    await openSettingsPage(page, "more");
    await dialog.getByRole("tab", { name: "More settings", exact: true }).click();
    const steps = ["more", "more-typing", "key-bar"] as const;
    for (const to of steps.slice(1)) {
      await dialog.locator(`[data-opens="${to}"]`).click();
      await settingsPageShown(page, to);
    }
    for (const [at, to] of [...steps.entries()].reverse().slice(1)) {
      await dialog.locator(".settings-back").click();
      await settingsPageShown(page, to);
      assert.equal(await focusedOn(`[data-opens="${steps[at + 1]!}"]`), true, `after a press on the open page's tab, Back from ${steps[at + 1]!} returns to the row that opened it`);
    }

    await openSettingsPage(page, "agents");
    await page.evaluate(() => {
      const passing = window.fetch, held: (() => void)[] = [];
      (window as unknown as { releaseCatalog: () => void }).releaseCatalog = () => { window.fetch = passing; for (const go of held.splice(0)) go(); };
      window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href).pathname === "/api/agent-catalog"
        ? new Promise<Response>((resolve) => held.push(() => resolve(passing(input, init))))
        : passing(input, init)) as typeof fetch;
    });
    await dialog.getByRole("button", { name: "Check again", exact: true }).focus();
    await page.keyboard.press("Enter");
    await dialog.getByRole("button", { name: "Checking…", exact: true }).waitFor();
    assert.equal(await focusedOn(".agents-check-again"), true, "a pressed Check again keeps the focus while it reads");
    await page.evaluate(() => (window as unknown as { releaseCatalog: () => void }).releaseCatalog());
    await dialog.getByRole("button", { name: "Check again", exact: true }).waitFor();
    assert.equal(await focusedOn(".agents-check-again"), true, "and once the read lands");
    assert.deepEqual(errors, []);
    console.log("PASS at 1440 a no-op tab press and Check again keep the focus where it belongs");
  } finally {
    await context.close();
  }
}

async function dialogSearch(browser: import("playwright-core").Browser, url: string): Promise<void> {
  for (const width of [1440, 390] as const) {
    const context = await appContext(browser, width === 390 ? { viewport: { width, height: 844 }, isMobile: true, hasTouch: true, locale: "en" } : { viewport: { width, height: 900 }, locale: "en" });
    try {
      await context.addInitScript((settings) => localStorage.setItem("ovis:settings", settings), JSON.stringify(SETTINGS));
      // the phone is an iPhone, so lib/viewport.ts arms a field for its focus as Safari needs
      if (width === 390) await context.addInitScript(() => Object.defineProperty(Navigator.prototype, "platform", { configurable: true, get: () => "iPhone" }));
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(url);
      await page.locator(".conn-live").waitFor({ state: "attached" });
      await openSettings(page);
      const dialog = dialogOf(page);
      const search = dialog.getByRole("searchbox", { name: "Search settings", exact: true });
      const results = dialog.getByRole("region", { name: "Search results", exact: true });
      const shown = () => results.evaluate((region) => [...region.querySelectorAll<HTMLElement>(".settings-search-page")].filter((section) => section.checkVisibility())
        .map((section) => [section.getAttribute("aria-label"), [...section.querySelectorAll<HTMLElement>("[data-setting]")].filter((row) => row.checkVisibility()).map((row) => row.querySelector(".settings-label")?.textContent ?? "")] as const));

      for (const words of ["test notification", "push alerts arrive", "send test"]) {
        await search.fill(words);
        const alerts = await shown();
        assert.deepEqual(alerts.map(([name]) => name), ["Alerts"], `${width}px: "${words}" finds a setting on Alerts`);
        assert.ok(alerts[0]?.[1].includes("Test notification"), `${width}px: "${words}" finds Test notification`);
      }

      await search.fill("Font SIZE");
      assert.deepEqual(await shown(), [["Appearance › Text", ["Interface font size", "Chat font size", "Terminal font size"]], ["More settings › Appearance", ["File text size"]]], `${width}px: "font size" finds each size under the page it is on`);
      assert.equal(await dialog.getByRole("tablist").count(), width === 390 ? 0 : 1, `${width}px: the menu of a computer stays beside the results`);
      assert.equal(await dialog.locator("[data-page]").count(), 0, `${width}px: the results take the page's place`);

      const baseSize = width === 390 ? TERMINAL_FONT_DEFAULT_MOBILE : TERMINAL_FONT_DEFAULT_DESKTOP;
      const steppedSize = baseSize + 1;
      await results.getByRole("button", { name: "Increase terminal font size", exact: true }).click();
      await page.waitForFunction((expected) => JSON.parse(localStorage.getItem("ovis:settings") ?? "{}").terminalFontSize === expected, steppedSize);
      const typedSize = results.getByRole("group", { name: "Terminal font size", exact: true }).getByRole("textbox", { name: "Terminal font size", exact: true });
      assert.equal(await typedSize.inputValue(), String(steppedSize));
      assert.equal(await results.getByRole("group", { name: "Terminal font size", exact: true }).locator('[aria-live="polite"]').textContent(), `${steppedSize}px`, `${width}px: a stepped size is announced`);
      // a finger's typed size rests at the interface stepper's size and a tap arms it to --fs-input or larger, so iOS does
      // not zoom into it
      if (width === 390) {
        const size = (node: typeof typedSize) => node.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
        const least = await page.evaluate(() => {
          const probe = document.createElement("span");
          probe.style.fontSize = "var(--fs-input)";
          document.body.append(probe);
          const px = Number.parseFloat(getComputedStyle(probe).fontSize);
          probe.remove();
          return px;
        });
        const uiSize = await size(results.getByRole("group", { name: "Interface font size", exact: true }).locator("output"));
        assert.equal(await size(typedSize), uiSize, `${width}px: the typed size rests at the interface stepper's size`);
        await typedSize.tap();
        assert.ok(await size(typedSize) >= least, `${width}px: a tap arms the typed size to --fs-input or larger`);
      }
      await typedSize.fill("30");
      await typedSize.press("Enter");
      assert.equal(await typedSize.inputValue(), String(steppedSize), `${width}px: a size out of range is refused`);
      const rangeLine = results.locator(`[id="${await typedSize.getAttribute("aria-describedby")}"]`);
      assert.equal(await rangeLine.textContent(), "Enter 9–22px", `${width}px: the field is described by its range`);
      assert.equal(await rangeLine.isVisible(), true, `${width}px: a refused size shows the range`);
      await typedSize.focus();
      await typedSize.selectText();
      await page.keyboard.insertText("200");
      assert.equal(await typedSize.inputValue(), "200", `${width}px: a pasted number is kept whole`);
      assert.equal(await rangeLine.evaluate((node) => node.classList.contains("visually-hidden")), true, `${width}px: the next edit hides the range line`);
      await typedSize.press("Enter");
      assert.equal(await typedSize.inputValue(), String(steppedSize), `${width}px: a pasted size out of range is refused`);
      assert.equal(await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(JSON.parse(localStorage.getItem("ovis:settings") ?? "{}").terminalFontSize)))), steppedSize, `${width}px: a refused paste saves nothing`);
      await typedSize.fill("16");
      await typedSize.press("Enter");
      await page.waitForFunction(() => JSON.parse(localStorage.getItem("ovis:settings") ?? "{}").terminalFontSize === 16);
      await typedSize.fill("１８");
      assert.equal(await typedSize.inputValue(), "１８", `${width}px: the typed full-width digits stay as typed until they are taken`);
      await typedSize.press("Enter");
      await page.waitForFunction(() => JSON.parse(localStorage.getItem("ovis:settings") ?? "{}").terminalFontSize === 18);
      assert.equal(await typedSize.inputValue(), "18", `${width}px: a full-width size is shown in plain digits`);
      await typedSize.fill(String(steppedSize));
      await typedSize.press("Enter");
      await page.waitForFunction((expected) => JSON.parse(localStorage.getItem("ovis:settings") ?? "{}").terminalFontSize === expected, steppedSize);

      await search.fill("quick replies");
      // the Lean key bar carries a Quick replies key, so its row is found too, on the page this device has it on
      assert.deepEqual(await shown(), width === 390 ? [["Typing", ["Key bar"]], ["Typing › Quick replies", ["Show above the message box"]]] : [["Typing › Quick replies", ["Show above the message box"]], ["More settings › Typing", ["Key bar"]]], `${width}px: the setting of Quick replies is found by its page's name`);

      await search.click();
      await search.fill("sound");
      const playSounds = results.getByRole("switch", { name: "Play sounds", exact: true });
      await playSounds.focus();
      assert.equal(await page.locator(".settings-help").count(), 0, `${width}px: a focus the keyboard did not move shows no sentence`);
      await page.keyboard.press("Escape");
      assert.equal(await search.inputValue(), "", `${width}px: Escape on a result empties the search`);
      assert.equal(await search.evaluate((field) => field === document.activeElement), true, `${width}px: the field takes the focus back`);
      await search.fill("sound");
      await playSounds.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      assert.equal(await playSounds.evaluate((control) => control === document.activeElement), true, `${width}px: Tab is back on the result`);
      await page.locator(".settings-help").waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".settings-help").waitFor({ state: "detached" });
      assert.equal(await search.inputValue(), "sound", `${width}px: Escape on a result closes its sentence first and keeps the search`);
      assert.equal(await playSounds.evaluate((control) => control === document.activeElement), true, `${width}px: and leaves the focus on the result`);
      await page.keyboard.press("Escape");
      assert.equal(await search.inputValue(), "", `${width}px: the next Escape empties the search`);
      assert.equal(await search.evaluate((field) => field === document.activeElement), true, `${width}px: and gives the field the focus`);

      await search.fill("menus dialogs");
      assert.deepEqual(await shown(), [["Appearance › Text", ["Interface font size"]]], `${width}px: a setting is found by the words of its sentence, which its row does not write`);
      assert.equal(await page.locator(".settings-dialog").count(), 1, `${width}px: and the Escapes kept Settings open`);

      // a list with a page of its own is no result: the row that opens it is, and Back goes the way a person would have come
      const [words, listPage, from] = width === 390 ? ["key bar", "key-bar", "typing"] as const : ["interface font", "font-interface", "text"] as const;
      await search.fill(words);
      await results.locator(`[data-opens="${listPage}"]`).click();
      await settingsPageShown(page, listPage);
      await historyHolds(page, `${listPage} opened from a search`, width === 390 ? () => (history.state as { "ovis:settings"?: { page: string | null } } | null)?.["ovis:settings"]?.page === "key-bar" : () => (history.state as { "ovis:settings"?: { page: string | null } } | null)?.["ovis:settings"]?.page === "font-interface");
      await page.goBack();
      await settingsPageShown(page, from);
      await page.goBack();
      await settingsPageShown(page, "appearance");
      assert.equal(await page.locator(".settings-dialog").count(), 1, `${width}px: Back from a page opened by a search leaves Settings open`);

      await search.fill("zzqxv density");
      await dialog.getByRole("status").filter({ hasText: "The closest settings:" }).waitFor();
      assert.deepEqual(await shown(), [["Appearance › Text", ["Density"]]], `${width}px: with nothing that has every word, what has one of them is shown`);
      await search.fill("zzqxv qqvzx");
      await dialog.getByRole("status").filter({ hasText: "No settings match." }).waitFor();
      assert.deepEqual(await shown(), [], `${width}px: no page is drawn when nothing matches`);

      await search.press("Escape");
      assert.equal(await search.inputValue(), "");
      assert.equal(await results.count(), 0);
      await settingsPageShown(page, "appearance");
      assert.equal(await page.locator(".settings-dialog").count(), 1, `${width}px: Escape on a search does not close Settings`);

      await search.fill("sound");
      await results.getByRole("button", { name: "Open Alerts", exact: true }).click();
      await settingsPageShown(page, "alerts");
      assert.equal(await search.count() === 0 || await search.inputValue() === "", true, `${width}px: opening a page ends the search`);
      if (width === 1440) {
        await search.press("Escape");
        await page.locator(".settings-dialog").waitFor({ state: "detached" });
      }
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
  console.log("PASS Settings' search at 1440 and 390px: settings of every page found and changed in place, groups by name, pages opened, nothing matching said, Escape empties first");
}

/** What most people never change is behind More settings: counted where this device changed it, and led to by the list, a search and a link. */
async function moreSettings(browser: import("playwright-core").Browser, url: string): Promise<void> {
  for (const width of [1440, 390] as const) {
    const context = await appContext(browser, width === 390 ? { viewport: { width, height: 844 }, isMobile: true, hasTouch: true, locale: "en" } : { viewport: { width, height: 900 }, locale: "en" });
    try {
      await context.addInitScript((settings) => localStorage.setItem("ovis:settings", settings), JSON.stringify({ ...SETTINGS, sidebarPeek: true, sidebarBackgroundWorkspaces: true }));
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(url);
      await page.locator(".conn-live").waitFor({ state: "attached" });
      await openSettings(page);
      const dialog = dialogOf(page);
      // the hover peek a phone has no pointer for is neither listed nor counted there
      const count = width === 390 ? "1 changed" : "2 changed";
      if (width === 390) assert.equal(await dialog.locator('[data-opens="more"] .settings-value').textContent(), count, "390px: the first screen counts what this device changed behind More settings");
      const apart = dialog.getByRole("switch", { name: "Background workspaces apart", exact: true });
      await openSettingsPage(page, "sidebar");
      assert.equal(await apart.count(), 0, `${width}px: a rarely used setting is not on the page in front`);
      await openSettingsPage(page, "more");
      assert.equal(await dialog.locator('[data-opens="more-sidebar"] .settings-value').textContent(), count, `${width}px: its line counts what this device changed there`);
      // a phone has no keyboard for Shortcuts
      assert.equal(await dialog.locator('[data-opens="shortcuts"]').count(), width === 390 ? 0 : 1, `${width}px: Shortcuts only beside a keyboard`);
      await openSettingsPage(page, "more-sidebar");
      await apart.waitFor();
      assert.equal(await dialog.getByRole("switch", { name: "Show the sidebar on hover", exact: true }).count(), width === 390 ? 0 : 1, `${width}px: the hover peek is offered only with a pointer`);

      await closeSettings(page);
      await openSettings(page);
      await dialog.getByRole("searchbox", { name: "Search settings", exact: true }).fill("background workspaces");
      await dialog.getByRole("region", { name: "Search results", exact: true }).getByRole("switch", { name: "Background workspaces apart", exact: true }).waitFor();
      await dialog.getByRole("searchbox", { name: "Search settings", exact: true }).fill("sandbox");
      // Codex's sandbox and approvals is its row of Permissions, named by the agent
      await dialog.getByRole("region", { name: "Search results", exact: true }).locator("#settings-codex-launch-mode").waitFor();
      await dialog.getByRole("searchbox", { name: "Search settings", exact: true }).fill("effort");
      const found = dialog.getByRole("region", { name: "Search results", exact: true });
      await found.locator("[data-section='agent-models'] #settings-codex-launch-model").waitFor();
      // Models lists, after Claude Code and Codex, every catalog agent whose launch takes a model; "effort" finds those
      // with an effort select (agentLaunchMode.ts CAPABILITIES), in the catalog's order
      assert.deepEqual(await found.locator("[data-section='agent-models'] .settings-row .settings-label").allTextContents(),
        ["Claude Code", "Codex", "Antigravity", "Hermes"], `${width}px: a found agent's model and effort sit on its own row, under its name`);
      await closeSettings(page);

      const chatSettings = `${url}?settings=chat&section=chat-more`;
      await page.goto(chatSettings);
      const collapse = page.getByRole("group", { name: "Collapse work", exact: true });
      await collapse.getByRole("button", { name: "Commands only", pressed: true }).waitFor();
      const rows = await collapse.getByRole("button").evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().top));
      assert.equal(new Set(rows).size, 1, `${width}px: all three folding choices fit on one row`);
      await collapse.getByRole("button", { name: "Commands & updates" }).click();
      await page.goto(chatSettings);
      await collapse.getByRole("button", { name: "Commands & updates", pressed: true }).waitFor();
      assert.equal(await page.locator(".settings-body [data-section='conversation-more']").evaluate((group) => document.activeElement === group), true, `${width}px: a link to the chat's rarely used group lands on it`);
      await closeSettings(page);

      await page.goto(`${url}?settings=chat&section=composer-more`);
      const queued = page.getByRole("switch", { name: "Send queued messages automatically", exact: true });
      await queued.waitFor();
      assert.equal(await page.locator(".settings-body [data-section='composer-more']").evaluate((group) => document.activeElement === group), true, `${width}px: and one to the message box's`);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
  console.log("PASS More settings at 1440 and 390px: not on the pages in front, counted where something is changed, opened by its line, a search and a link to a group of it");
}

async function runtimeInUse(browser: import("playwright-core").Browser, url: string): Promise<void> {
  const inUse = `In use · ${machinesFixture.machines[0]!.snapshot.version}`;
  for (const width of [390, 1280]) {
    const context = await appContext(browser, { viewport: { width, height: width === 390 ? 844 : 800 }, isMobile: width === 390, hasTouch: width === 390, locale: "en" });
    try {
      await context.addInitScript((settings) => localStorage.setItem("ovis:settings", settings), JSON.stringify(SETTINGS));
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      // this PC's runtimes are a group of the Terminal page: one row each, herdr-core (the default) first, the one served saying In use
      await page.goto(`${url}?settings=runtime`);
      const panel = dialogOf(page).locator("[data-section='runtime']");
      const rowOf = (name: string) => panel.locator(".settings-row").filter({ has: page.locator(".settings-label").getByText(name, { exact: true }) });
      const core = rowOf("herdr-core"), tui = rowOf("herdr TUI");
      await tui.getByText(inUse, { exact: true }).waitFor();
      assert.equal((await core.locator(".settings-fact").innerText()).trim(), "Default", `${width}px: herdr-core is the default, not installed here`);
      assert.equal(await panel.getByRole("button", { name: "Use this", exact: true }).count(), 0, `${width}px: one runtime installed, no switch`);
      await page.goto(`${url}?demo_runtime=both&settings=runtime`);
      const use = core.getByRole("button", { name: "Use this", exact: true });
      await use.waitFor();
      assert.equal((await core.locator(".settings-fact").innerText()).trim(), `Default · ${DEMO_HC_VERSION}`, `${width}px: herdr-core installed, its version beside Use this`);
      assert.equal((await tui.locator(".settings-fact").innerText()).trim(), inUse, `${width}px: the runtime served is the one in use`);
      assert.equal(await tui.getByRole("button", { name: "Use this", exact: true }).count(), 0, `${width}px: the runtime in use offers no switch to itself`);
      await use.click();
      const confirm = page.getByRole("alertdialog", { name: "Show the Herdr app's terminals?" });
      await confirm.waitFor();
      await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
      await confirm.waitFor({ state: "detached" });
      assert.equal((await tui.locator(".settings-fact").innerText()).trim(), inUse, `${width}px: cancelled, nothing switched`);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
  console.log("PASS Terminal runtime lists herdr-core and herdr TUI, names the one in use, and offers Use this only with two installed, asking first");
}

async function installedNotes(browser: import("playwright-core").Browser, url: string): Promise<void> {
  const context = await appContext(browser, { viewport: { width: 1280, height: 800 }, locale: "en" });
  try {
    await context.addInitScript((settings) => localStorage.setItem("ovis:settings", settings), JSON.stringify(SETTINGS));
    await context.addInitScript((revision) => {
      const answers: Record<string, unknown> = {
        "/api/updates": { managed: true, auto_update: false, phase: "idle", current_revision: revision, latest_revision: null, current_version: null, latest_version: null, available: false, checked_at: "2099-01-01T00:00:00Z", blocked_reason: null, error: null },
        "/api/updates/installed": { revision, version: "99.0.0", previous_version: "98.0.0", installed_at: "2099-01-01T00:00:00Z", omitted: 0, releases: [{ version: "99.0.0", date: "2099-01-01", notes: "- A fixture release note." }] },
      };
      let inner = window.fetch;
      const outer = ((input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href).pathname;
        const answer = Object.keys(answers).find((key) => path.endsWith(key));
        return answer !== undefined ? Promise.resolve(new Response(JSON.stringify(answers[answer]), { headers: { "content-type": "application/json" } })) : inner(input, init);
      }) as typeof window.fetch;
      Object.defineProperty(window, "fetch", { configurable: true, get: () => outer, set: (next: typeof window.fetch) => {
        inner = next;
        Object.defineProperty(window, "fetch", { configurable: true, writable: true, value: outer });
      } });
    }, execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim());
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${url}?settings=about`);
    const panel = await settingsPageShown(page, "about");
    await panel.getByRole("region", { name: "What the last update brought", exact: true }).getByText("A fixture release note.").waitFor();
    assert.equal(await panel.getByRole("heading", { name: "Updates", exact: true }).count(), 1, "the Updates section keeps its name");
    await panel.getByText(/^Running v/).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
  console.log("PASS Updates & help's compact Updates line keeps what the last update brought, its name and the running version");
}

async function alertResets(browser: import("playwright-core").Browser, url: string): Promise<void> {
  const context = await appContext(browser, { viewport: { width: 1280, height: 800 }, locale: "en" });
  try {
    await context.addInitScript((settings) => {
      localStorage.setItem("ovis:settings", settings);
      localStorage.setItem("ovis:alert-filters", JSON.stringify({ permission: false, error: false, workers: true, pcsOff: [] }));
    }, JSON.stringify({ ...SETTINGS, alertDone: "always" }));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${url}?settings=alerts`);
    const dialog = dialogOf(page);
    const restore = async (name: string): Promise<void> => {
      const button = dialog.getByRole("button", { name: `Restore defaults: ${name}`, exact: true });
      await button.click();
      await button.waitFor({ state: "detached" });
    };
    await settingsPageShown(page, "alerts");
    const finishes = dialog.getByRole("group", { name: "An agent finishes", exact: true }).locator("[aria-pressed='true']");
    assert.equal(await finishes.textContent(), "Every turn");
    await restore("An agent finishes");
    assert.equal(await finishes.textContent(), "A minute or more", "↺ puts back when a finished turn alerts");
    // the finer ones are kept apart from the settings (lib/alertFilters.ts), and go back the same way
    await openSettingsPage(page, "more-alerts");
    const kinds = ["Needs permission", "Stopped on an error", "Task for another agent finished"] as const;
    const on = () => Promise.all(kinds.map((name) => dialog.getByRole("switch", { name, exact: true }).getAttribute("aria-checked")));
    assert.deepEqual(await on(), ["false", "false", "true"]);
    for (const name of kinds) await restore(name);
    assert.deepEqual(await on(), ["true", "true", "false"], "↺ puts back each of the finer alerts");
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
  console.log("PASS Alerts: ↺ puts back when a finished turn alerts, and each of the finer alerts behind More settings");
}

/**
 * The sign-in is a fixture in this page's IndexedDB and the account service a route of this
 * context: nothing reaches GitHub or account.ovis.sh.
 */
async function accountPcList(browser: import("playwright-core").Browser, url: string): Promise<void> {
  const service = "https://account.ovis.sh";
  for (const [width, theme] of [[390, "light"], [390, "dark"], [1280, "light"], [1280, "dark"]] as const) {
    const context = await appContext(browser, { viewport: { width, height: width === 390 ? 844 : 800 }, isMobile: width === 390, hasTouch: width === 390, locale: "en" });
    const removed: string[] = [];
    try {
      await context.addInitScript((settings) => localStorage.setItem("ovis:settings", settings), JSON.stringify({ ...SETTINGS, theme }));
      // the PC's server names the account service its page signs in with (apps/host/routes/static.ts)
      await context.route((address) => address.href.startsWith(url) && (address.pathname.endsWith("/") || address.pathname.endsWith("/index.html")), async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, body: (await response.text()).replace("</head>", `<meta name="ovis-pc-account-service" content="${service}" />\n</head>`) });
      });
      await context.route(`${service}/**`, (route) => {
        const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type", "access-control-allow-methods": "GET, POST, PUT, DELETE" };
        if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
        const path = new URL(route.request().url()).pathname;
        if (route.request().method() === "DELETE" && path.startsWith("/v1/pcs/")) {
          removed.push(path.slice("/v1/pcs/".length));
          return route.fulfill({ status: 204, headers: cors });
        }
        if (path !== "/v1/pcs") return route.fulfill({ status: 404, headers: cors, json: { error: { code: "not_found" } } });
        return route.fulfill({ headers: cors, json: { pcs: [
          { server_id: "a".repeat(32), label: "home-server", added_at: "2026-11-01T00:00:00Z", last_seen_at: new Date().toISOString() },
          { server_id: "b".repeat(32), label: "office-mac", added_at: "2026-10-01T00:00:00Z", last_seen_at: new Date(Date.now() - 9 * 24 * 3_600_000).toISOString() },
        ].filter((pc) => !removed.includes(pc.server_id)) } });
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(url);
      await page.locator(".conn-live").waitFor({ state: "attached" });
      await page.evaluate((service) => new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("ovis-account", 1);
        request.onupgradeneeded = () => { request.result.createObjectStore("account"); };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const tx = request.result.transaction("account", "readwrite");
          tx.objectStore("account").put({ service, account: "fixture", provider: "github", access_token: "fixture-access", refresh_token: "fixture-refresh", expires_at: Date.now() + 3_600_000 }, "session");
          tx.oncomplete = () => { request.result.close(); resolve(); };
          tx.onabort = () => reject(tx.error);
        };
      }), service);
      await openSettings(page);
      await openSettingsPage(page, "environments");
      const list = page.locator("[data-section='devices'] .my-pcs");
      const accountRows = list.locator(".devices-row").filter({ hasText: /home-server|office-mac/ });
      await accountRows.nth(1).waitFor();
      assert.deepEqual(await accountRows.locator(".devices-kind").allTextContents(), ["PC", "PC"], `each account PC is marked PC (${width}px, ${theme})`);
      const style = await list.evaluate((node) => {
        const row = node.querySelector(".devices-row:not([data-testid='this-pc'])")!;
        return { listStyle: getComputedStyle(node).listStyleType, display: getComputedStyle(row).display, border: getComputedStyle(row).borderTopStyle };
      });
      assert.deepEqual(style, { listStyle: "none", display: "flex", border: "solid" }, `the account's PCs are styled rows in My devices (${width}px, ${theme})`);
      assert.equal(await page.locator("[data-section='account'] .relay-shell-pcs").count(), 0, "the Account group does not list the PCs a second time");
      // no row claims to open its PC: this page cannot tell whether the browser is paired with it at app.ovis.sh.
      assert.equal(await list.getByRole("link", { name: "Open in browser" }).count(), 0, `no account PC row has an Open of its own (${width}px, ${theme})`);
      assert.equal(await list.getByRole("link").count(), 0, `no sentence or link to the hosted app under the account's PCs (${width}px, ${theme})`);
      // the rows only list: an offline PC is removed in Manage account, behind a confirm (below)
      assert.equal(await accountRows.getByRole("button").count(), 0, `no account PC row has a button of its own (${width}px, ${theme})`);
      const fit = await list.locator(".devices-row").filter({ hasText: /home-server|office-mac/ }).evaluateAll((rows) => rows.map((row) => {
        const box = row.getBoundingClientRect();
        const inside = [...row.querySelectorAll(".devices-name, .devices-actions > *, .settings-description, .btn")].every((part) => {
          const one = part.getBoundingClientRect();
          return one.width > 0 && one.left >= box.left - 0.5 && one.right <= box.right + 0.5;
        });
        return { inside, overflow: row.scrollWidth - row.clientWidth, inView: box.right <= document.documentElement.clientWidth + 0.5 };
      }));
      assert.deepEqual(fit, Array.from({ length: 2 }, () => ({ inside: true, overflow: 0, inView: true })), `the account's PC rows fit the list (${width}px, ${theme})`);
      const accountTop = (await page.locator("[data-section='account']").boundingBox())!.y;
      assert.ok(accountTop < (await page.locator("[data-section='devices']").boundingBox())!.y, `the Account group sits above the device list (${width}px, ${theme})`);
      if (process.env.UI_EVIDENCE_DIR) {
        await list.scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, `account-pcs-${width}-${theme}.png`), animations: "disabled" });
      }
      // Manage account offers Remove only on the PC the account has not heard from: one in use would list itself again
      await page.locator("[data-section='account'] [data-action='manage-account']").click();
      const sheetPcs = page.locator("[data-testid='manage-account'] [data-testid='account-pcs']");
      await sheetPcs.locator("li").filter({ hasText: "home-server" }).waitFor();
      assert.deepEqual(await sheetPcs.locator("[data-action='remove-pc']").evaluateAll((buttons) => buttons.map((button) => button.closest("li")?.getAttribute("data-pc-id"))), ["b".repeat(32)], `Manage account offers Remove only on the PC not heard from (${width}px, ${theme})`);
      const removeOffice = sheetPcs.locator("li").filter({ hasText: "office-mac" }).getByRole("button", { name: "Remove", exact: true });
      await removeOffice.click();
      const confirm = page.getByRole("alertdialog", { name: "Remove office-mac from your account?" });
      await confirm.getByText("Once office-mac is online again it leaves your account too", { exact: false }).waitFor();
      const asked = await confirm.innerText();
      assert.ok(asked.includes("add it on office-mac"), `the removal's confirm says where the PC is added again (${width}px, ${theme})`);
      assert.ok(!asked.includes("revokes nothing"), `the removal's confirm no longer says it revokes nothing on the PC (${width}px, ${theme})`);
      if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, `account-pc-remove-${width}-${theme}.png`), animations: "disabled" });
      await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
      await confirm.waitFor({ state: "detached" });
      assert.deepEqual(removed, [], `a cancelled removal removes nothing (${width}px, ${theme})`);
      await removeOffice.click();
      await confirm.getByRole("button", { name: "Remove", exact: true }).click();
      await confirm.waitFor({ state: "detached" });
      await sheetPcs.locator("li").filter({ hasText: "office-mac" }).waitFor({ state: "detached" });
      await sheetPcs.locator("li").filter({ hasText: "home-server" }).waitFor();
      await list.locator(".devices-row").filter({ hasText: "office-mac" }).waitFor({ state: "detached" });
      assert.deepEqual(removed, ["b".repeat(32)], `the removal is the directory's, once (${width}px, ${theme})`);
      assert.equal(await sheetPcs.locator("[data-action='remove-pc']").count(), 0, `the PC in use has no Remove (${width}px, ${theme})`);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
  console.log("PASS the account's PCs are styled rows of My devices at 390 and 1280px, light and dark: no button on a row; Manage account removes only a PC not heard from, behind a confirm");
}

/**
 * Continue with Google on a PC's own page: the button shows under GitHub's only while the account
 * service lists Google for a PC's page (`GET /v1/providers`), and once signed in the Account group
 * lists the account's ways to sign in, with Remove on every one but the one this page signed in
 * with. The account service is a route of this context: nothing reaches Google, GitHub or account.ovis.sh.
 */
async function accountGoogle(browser: import("playwright-core").Browser, url: string): Promise<void> {
  const service = "https://account.ovis.sh";
  for (const width of [390, 1280] as const) {
    for (const offered of [["github", "google"], ["github"]] as const) {
      for (const signedIn of [false, true]) {
        if (signedIn && offered.length === 1) continue;
        const context = await appContext(browser, { viewport: { width, height: width === 390 ? 844 : 800 }, isMobile: width === 390, hasTouch: width === 390, locale: "en" });
        try {
          await context.addInitScript((settings) => localStorage.setItem("ovis:settings", settings), JSON.stringify({ ...SETTINGS, theme: "light" }));
          await context.route((address) => address.href.startsWith(url) && (address.pathname.endsWith("/") || address.pathname.endsWith("/index.html")), async (route) => {
            const response = await route.fetch();
            await route.fulfill({ response, body: (await response.text()).replace("</head>", `<meta name="ovis-pc-account-service" content="${service}" />\n</head>`) });
          });
          await context.route(`${service}/**`, (route) => {
            const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type", "access-control-allow-methods": "GET, POST, PUT, DELETE" };
            if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
            switch (new URL(route.request().url()).pathname) {
              case "/v1/providers": return route.fulfill({ headers: cors, json: { providers: offered, device: offered } });
              case "/v1/pcs": return route.fulfill({ headers: cors, json: { pcs: [] } });
              case "/v1/identities": return route.fulfill({ headers: cors, json: { identities: [
                { provider: "github", added_at: "2026-11-01T00:00:00Z" },
                { provider: "google", added_at: "2026-11-06T00:00:00Z" },
              ] } });
              default: return route.fulfill({ status: 404, headers: cors, json: { error: { code: "not_found" } } });
            }
          });
          const page = await context.newPage();
          const errors: string[] = [];
          page.on("pageerror", (error) => errors.push(error.message));
          await page.goto(url);
          await page.locator(".conn-live").waitFor({ state: "attached" });
          if (signedIn) {
            await page.evaluate((service) => new Promise<void>((resolve, reject) => {
              const request = indexedDB.open("ovis-account", 1);
              request.onupgradeneeded = () => { request.result.createObjectStore("account"); };
              request.onerror = () => reject(request.error);
              request.onsuccess = () => {
                const tx = request.result.transaction("account", "readwrite");
                tx.objectStore("account").put({ service, account: "fixture", provider: "google", access_token: "fixture-access", refresh_token: "fixture-refresh", expires_at: Date.now() + 3_600_000 }, "session");
                tx.oncomplete = () => { request.result.close(); resolve(); };
                tx.onabort = () => reject(tx.error);
              };
            }), service);
          }
          await openSettings(page);
          await openSettingsPage(page, "environments");
          let account = page.locator("[data-section='account']");
          const shot = async (name: string) => {
            if (!process.env.UI_EVIDENCE_DIR) return;
            await account.scrollIntoViewIfNeeded();
            await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, `${name}-${width}.png`), animations: "disabled" });
          };
          if (!signedIn) {
            // signed out, the page draws no account card: Add a connection's relay tab is where this page signs in
            const add = page.locator("[data-section='devices']").getByRole("button", { name: "Add a connection", exact: true });
            await add.waitFor();
            assert.equal(await account.count(), 0, `signed out, PCs & devices has no account card (${width}px)`);
            await add.click();
            const sheet = page.getByRole("dialog", { name: "Add a connection", exact: true });
            await sheet.locator('.connect-tabs [data-tab="relay"]').click();
            account = sheet.getByTestId("connect-signin");
            const buttons = account.locator(".account-provider");
            if (offered.length === 2) {
              await buttons.nth(1).waitFor();
              assert.deepEqual(await buttons.allTextContents(), ["Continue with GitHub", "Continue with Google"], `Google sits under GitHub (${width}px)`);
              assert.equal(await account.locator("[data-provider='google'] svg path").count(), 4, "Google's G keeps its four colours");
              await shot("account-google-signin");
            } else {
              await account.locator(".account-provider").first().waitFor();
              assert.deepEqual(await buttons.allTextContents(), ["Continue with GitHub"], `no Google button while the service offers none (${width}px)`);
            }
          } else {
            // the account is one line: who is signed in, Manage account and Sign out; the rest waits in Manage account's sheet
            const head = account.locator(".account-head");
            await head.getByText("Signed in with Google", { exact: true }).waitFor();
            assert.deepEqual(await head.getByRole("button").allInnerTexts(), ["Manage account", "Sign out"], `the account's line holds Manage account and Sign out (${width}px)`);
            assert.equal(await account.locator(".account-method").count(), 0, `the ways to sign in are not on the page (${width}px)`);
            assert.equal(await account.getByText("Delete account", { exact: true }).count(), 0, `Delete account is not on the page (${width}px)`);
            assert.ok(!(await account.innerText()).includes("acct_"), `the line names no account id (${width}px)`);
            await shot("account-google-line");
            await head.getByRole("button", { name: "Manage account", exact: true }).click();
            const sheet = page.getByTestId("manage-account");
            const methods = sheet.locator(".account-method");
            await methods.nth(1).waitFor();
            assert.deepEqual(await methods.evaluateAll((rows) => rows.map((row) => [row.getAttribute("data-provider"), row.querySelector("button") !== null])), [["github", true], ["google", false]],
              "every way to sign in can be removed but the one this page signed in with");
            const deleteAt = sheet.locator(".account-delete");
            assert.equal(await deleteAt.locator("summary").textContent(), "Delete account", `Delete account sits at the foot of Manage account (${width}px)`);
            assert.ok(await deleteAt.evaluate((node) => [...node.closest("[data-testid='manage-account']")!.querySelectorAll(".account-methods")].every((part) => part.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)),
              `Delete account comes after the ways to sign in (${width}px)`);
            if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, `account-google-methods-${width}.png`), animations: "disabled" });
            await page.keyboard.press("Escape");
            await sheet.waitFor({ state: "detached" });
            if (width === 1280) {
              // a search finds settings rows only: the account's own rows answer it
              const search = dialogOf(page).getByRole("searchbox", { name: "Search settings", exact: true });
              const found = (label: string) => page.getByRole("region", { name: "Search results", exact: true }).locator("[data-section='account'] .settings-row .settings-label", { hasText: label });
              await search.fill("Delete account");
              await found("Delete account").waitFor();
              await search.fill("Sign out");
              await found("Signed in with Google").waitFor();
            }
          }
          assert.deepEqual(errors, []);
        } finally {
          await context.close();
        }
      }
    }
  }
  console.log("PASS Continue with Google shows under GitHub only while the service offers it, and the account lists its ways to sign in, at 390 and 1280px");
}

async function rowResets(browser: import("playwright-core").Browser, url: string): Promise<void> {
  const context = await appContext(browser, { viewport: { width: 1440, height: 900 }, locale: "en" });
  try {
    await context.addInitScript((settings) => { if (localStorage.getItem("ovis:settings") === null) localStorage.setItem("ovis:settings", settings); }, JSON.stringify(SETTINGS));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("ovis:settings")!) as Record<string, unknown>);
    const reset = (row: string) => page.getByRole("button", { name: `Restore defaults: ${row}`, exact: true });
    const text = async (): Promise<void> => {
      await page.goto(`${url}?settings=text`);
      await page.locator(".conn-live").waitFor({ state: "attached" });
      await settingsPageShown(page, "text");
    };
    await text();
    assert.equal(await reset("Terminal font size").count(), 0, "no ↺ while the terminal font size is the default");
    await page.getByRole("button", { name: "Increase terminal font size", exact: true }).click();
    await reset("Terminal font size").waitFor();
    assert.equal((await saved())["terminalFontSize"], TERMINAL_FONT_DEFAULT_DESKTOP + 1);
    await reset("Terminal font size").focus();
    await page.keyboard.press("Enter");
    await reset("Terminal font size").waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => document.activeElement?.closest(".settings-row")?.querySelector(".settings-label")?.textContent), "Terminal font size", "the row keeps the focus once its ↺ goes");
    assert.equal((await saved())["terminalFontSize"], TERMINAL_FONT_DEFAULT_DESKTOP, "↺ puts back the size");

    // a font is picked from a list; a name somebody typed in an earlier version is one of its choices
    const typed = "Typed Before Sans";
    await page.evaluate((typed) => localStorage.setItem("ovis:ui-font", JSON.stringify(typed)), typed);
    await text();
    const fontNow = settingRow(page, "font-interface").locator(".settings-value");
    assert.equal(await fontNow.textContent(), typed, "the row names the font typed before");
    await openSettingsPage(page, "font-interface");
    const fonts = page.getByRole("radiogroup", { name: "Interface font", exact: true });
    assert.deepEqual((await fonts.locator("[aria-checked='true']").innerText()).split("\n").filter((line) => line.trim() !== ""), [typed, "Your own font"], "it is the choice of the list");
    await fonts.getByRole("radio", { name: /^Default/ }).click();
    await fonts.locator("[data-font=''][aria-checked='true']").waitFor();
    assert.equal(await fonts.getByRole("radio", { name: typed }).count(), 1, "and stays one tap away while the list is open");
    await text();
    assert.equal(await fontNow.textContent(), "Default", "the font put back stays put back after a reload");

    // the colors of the side on the screen stand first
    const mode = page.getByRole("radiogroup", { name: "Theme", exact: true });
    for (const [name, first] of [["Light", "light-theme"], ["Dark", "dark-theme"]] as const) {
      await openSettingsPage(page, "appearance");
      await mode.getByRole("radio", { name, exact: true }).click();
      await openSettingsPage(page, "colors");
      assert.equal(await page.locator(".settings-dialog [data-section$='-theme']").first().getAttribute("data-section"), first, `with ${name} on, Colors has its themes first`);
    }
    const dark = themeSide(page, "dark");
    await dark.selectOption("dracula");
    await page.waitForFunction(() => document.documentElement.dataset.palette === "dracula");
    await reset("Dark theme").click();
    await page.waitForFunction((id) => document.documentElement.dataset.palette === id, DEFAULT_SETTINGS.darkTheme);
    assert.deepEqual([(await saved())["darkTheme"], (await saved())["palette"]], [DEFAULT_SETTINGS.darkTheme, DEFAULT_SETTINGS.darkTheme], "↺ puts back the dark theme and the palette it draws");
    assert.equal(await reset("Dark theme").count(), 0, "↺ goes once the theme is back");

    const cards = page.getByRole("radiogroup", { name: "Dark theme", exact: true });
    const listed = await dark.listed();
    await cards.locator('[role="radio"][aria-checked="true"]').focus();
    await page.keyboard.press("ArrowRight");
    const next = listed[listed.indexOf(DEFAULT_SETTINGS.darkTheme) + 1]!;
    await page.waitForFunction((id) => document.documentElement.dataset.palette === id, next);
    assert.equal(await cards.locator('[role="radio"][aria-checked="true"]').getAttribute("data-picture"), next, "ArrowRight picks the next theme");
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset["picture"]), next, "the picked theme takes the focus");
    await page.keyboard.press("Home");
    await page.waitForFunction((id) => document.documentElement.dataset.palette === id, listed[0]!);

    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
  console.log("PASS ↺ shows only off the default and puts back what its row keeps; a font typed before is a choice of the list; themes pick by the arrows and Home, those of the side on the screen first");
}

async function rowSentences(browser: import("playwright-core").Browser, url: string): Promise<void> {
  type Page = import("playwright-core").Page;
  interface Box { left: number; top: number; right: number; bottom: number }
  const over = (a: Box, b: Box): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const drawn = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const rowOf = (page: Page, name: string) => page.locator(".settings-body:not([hidden]) .settings-row").filter({ has: page.getByText(name, { exact: true }) }).first();
  const describes = (control: import("playwright-core").Locator) => control.evaluate((node) => document.getElementById(node.getAttribute("aria-describedby") ?? "")?.textContent ?? null);
  const show = async (page: Page, id: SettingsPageId, query = ""): Promise<void> => {
    await page.goto(`${url}?settings=${id}${query}`);
    await page.locator(".conn-live").waitFor({ state: "attached" });
    await settingsPageShown(page, id);
  };

  // Settings is a page of its own beside a phone's width, its rows the content width at 1440: at 900 the page's column
  // is as narrow as the dialog's was, where a row's sentence can lie on another row's control
  const desktop = await appContext(browser, { viewport: { width: 900, height: 900 }, locale: "en" });
  try {
    await desktop.addInitScript((settings) => { if (localStorage.getItem("ovis:settings") === null) localStorage.setItem("ovis:settings", settings); }, JSON.stringify(SETTINGS));
    const page = await desktop.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await show(page, "chat");
    const sentence = page.locator(".settings-help");
    const thinking = rowOf(page, "Show thinking");
    const control = page.getByRole("group", { name: "Show thinking", exact: true });
    const text = await describes(control);
    assert.ok(text !== null && text.trim() !== "", "Show thinking's control is described by its row's sentence");
    assert.equal(await sentence.count(), 0, "no sentence over the page until something asks for one");

    await thinking.locator(".settings-label").hover();
    await sentence.waitFor();
    assert.equal(await sentence.textContent(), text, "the sentence over the page is the one that describes the control");
    const boxes = await thinking.evaluate((row) => {
      const box = (node: Element) => { const rect = node.getBoundingClientRect(); return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }; };
      const below = row.nextElementSibling;
      return { sentence: box(document.querySelector(".settings-help")!), row: box(row), control: box(row.querySelector(".settings-segmented")!), below: below ? box(below) : null };
    });
    assert.ok(boxes.sentence.top < boxes.row.top, "the sentence is above its row");
    assert.equal(over(boxes.sentence, boxes.control), false, "off the row's own control");
    assert.ok(boxes.below !== null && !over(boxes.sentence, boxes.below), "and off the row below");
    await page.mouse.move(boxes.sentence.left + 10, (boxes.sentence.top + boxes.sentence.bottom) / 2, { steps: 4 });
    await drawn(page);
    assert.equal(await sentence.count(), 1, "the pointer on the sentence keeps it");
    await page.keyboard.press("Escape");
    await sentence.waitFor({ state: "detached" });
    assert.equal(await page.locator(".settings-dialog").count(), 1, "Escape closed the sentence, not Settings");
    await page.mouse.move(2, 2);

    await show(page, "terminal");
    const withSentence = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".settings-body:not([hidden]) .settings-row")]
      .filter((row) => row.checkVisibility() && row.querySelector(":scope > .settings-row-text > .visually-hidden[id]") !== null)
      .map((row) => row.querySelector(".settings-label")?.textContent ?? ""));
    let covered: { row: string; x: number; y: number; beside: number; clear: number } | null = null;
    for (const name of withSentence) {
      await rowOf(page, name).locator(".settings-label").first().hover();
      await sentence.waitFor();
      covered = await page.evaluate((name) => {
        const tip = document.querySelector(".settings-help")!.getBoundingClientRect();
        const rows = [...document.querySelectorAll<HTMLElement>(".settings-body:not([hidden]) .settings-row")];
        for (const row of rows.filter((other) => other.querySelector(".settings-label")?.textContent !== name)) {
          for (const control of [...row.children].filter((child) => !child.classList.contains("settings-row-text"))) {
            const box = control.getBoundingClientRect();
            const [left, right, top, bottom] = [Math.max(box.left, tip.left), Math.min(box.right, tip.right), Math.max(box.top, tip.top), Math.min(box.bottom, tip.bottom)];
            const beside = box.top - tip.top > 6 ? (tip.top + box.top) / 2 : tip.bottom - box.bottom > 6 ? (box.bottom + tip.bottom) / 2 : null;
            if (box.height > 0 && right - left > 4 && bottom - top > 4 && left - tip.left > 20 && beside !== null) return { row: row.querySelector(".settings-label")?.textContent ?? "", x: (left + right) / 2, y: (top + bottom) / 2, beside, clear: tip.left + 10 };
          }
        }
        return null;
      }, name);
      if (covered !== null) break;
      await page.mouse.move(2, 2);
      await sentence.waitFor({ state: "detached" });
    }
    assert.ok(covered !== null, "some row's sentence lies on the control of another row at this width");
    const lying = await sentence.textContent();
    // up the side of the sentence that lies on no control, then across it
    await page.mouse.move(covered.clear, covered.beside, { steps: 4 });
    await page.mouse.move(covered.x, covered.beside, { steps: 4 });
    await drawn(page);
    assert.equal(await sentence.textContent(), lying, "above or below the control it lies on, the sentence keeps the pointer");
    assert.equal(await page.evaluate(({ x, beside }) => document.elementFromPoint(x, beside)?.closest(".settings-help") != null, covered), true, "and is what a press there lands on, so its words can be selected");
    await page.mouse.move(covered.x, covered.y, { steps: 4 });
    await page.waitForFunction((was) => document.querySelector(".settings-help")?.textContent !== was, lying);
    assert.equal(await page.evaluate(({ x, y }) => {
      const under = document.elementFromPoint(x, y);
      return under?.closest(".settings-help") ? "the sentence" : (under?.closest(".settings-row")?.querySelector(".settings-label")?.textContent ?? null);
    }, covered), covered.row, "a press on the part that lay on another row's control reaches that control");
    await page.mouse.move(2, 2);
    await sentence.waitFor({ state: "detached" });
    const lyingRow = (await page.evaluate((was) => [...document.querySelectorAll<HTMLElement>(".settings-body:not([hidden]) .settings-row")]
      .find((row) => row.querySelector(":scope > .settings-row-text > .visually-hidden[id]")?.textContent === was)?.querySelector(".settings-label")?.textContent ?? null, lying))!;
    await rowOf(page, lyingRow).locator("button, input, select").first().focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await page.waitForFunction((was) => document.querySelector(".settings-help")?.textContent === was, lying);
    assert.equal(await page.evaluate(({ x, y }) => {
      const under = document.elementFromPoint(x, y);
      return under?.closest(".settings-help") ? "the sentence" : (under?.closest(".settings-row")?.querySelector(".settings-label")?.textContent ?? null);
    }, covered), covered.row, "under the keyboard's sentence too, a press on the covered part lands on the control");
    await page.keyboard.press("Escape");
    await sentence.waitFor({ state: "detached" });
    const lyingName = rowOf(page, lyingRow).locator(".settings-label").first();
    await lyingName.hover();
    await page.waitForFunction((was) => document.querySelector(".settings-help")?.textContent === was, lying);
    const natural = await sentence.evaluate((tip: HTMLElement) => tip.offsetHeight);
    await page.mouse.move(2, 2);
    await sentence.waitFor({ state: "detached" });
    const cut = await page.addStyleTag({ content: `.settings-help { max-height: ${natural - 14}px !important; }` });
    await lyingName.hover();
    await page.waitForFunction((was) => document.querySelector(".settings-help")?.textContent === was, lying);
    await page.locator(".settings-help-copy").waitFor();
    const tall = await sentence.evaluate((tip: HTMLElement, { x, beside }) => {
      const box = tip.getBoundingClientRect();
      const on = ([[box.left + 10, (box.top + box.bottom) / 2], [x, beside]] as const).find(([px, py]) => document.elementFromPoint(px, py)?.closest(".settings-help") === tip);
      return { on: on ?? null, scrolls: tip.scrollHeight > tip.clientHeight };
    }, covered);
    assert.ok(tall.scrolls, "a sentence with less room than its words need scrolls");
    assert.ok(tall.on !== null, "and has a part that lies on no control, where the pointer is its own");
    await page.mouse.move(tall.on[0], tall.on[1], { steps: 4 });
    await page.mouse.wheel(0, 40);
    await page.waitForFunction(() => {
      const tip = document.querySelector(".settings-help");
      const copy = document.querySelector(".settings-help-copy");
      return tip !== null && copy !== null && tip.scrollTop > 0 && copy.scrollTop === tip.scrollTop;
    });
    assert.equal(await sentence.textContent(), lying, "the wheel over it scrolls it and keeps it, and the copy under it follows");
    await cut.evaluate((node) => (node as Element).remove());
    await page.mouse.move(2, 2);
    await sentence.waitFor({ state: "detached" });

    // a search hides a row while its sentence shows: the row is removed under a still pointer, which sends no
    // leave, and the sentence does not come back with the row once the pointer is elsewhere
    const search = page.getByRole("searchbox", { name: "Search settings", exact: true });
    const density = page.getByRole("group", { name: "Density", exact: true });
    await search.fill("densit");
    await density.waitFor();
    await page.locator(".settings-row").filter({ has: page.getByText("Density", { exact: true }) }).first().locator(".settings-label").hover();
    await sentence.waitFor();
    await search.focus();
    await page.keyboard.press("End");
    await page.keyboard.type("zzzz");
    await page.getByRole("status").filter({ hasText: "No settings match." }).waitFor();
    await page.mouse.move(2, 2);
    for (let erased = 0; erased < 4; erased += 1) await page.keyboard.press("Backspace");
    await density.waitFor();
    await page.keyboard.press("Backspace");
    await density.waitFor();
    await drawn(page);
    assert.equal(await sentence.count(), 0, "a row the search hid comes back without its sentence");
    await show(page, "chat");

    await control.getByRole("button", { name: "Folded", exact: true }).focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await sentence.waitFor();
    assert.equal(await sentence.textContent(), text, "the keyboard on the control shows the same sentence");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    const focusedRow = () => page.evaluate(() => document.activeElement?.closest(".settings-row")?.querySelector(".settings-label")?.textContent ?? null);
    const next = await page.evaluate(() => {
      const row = document.activeElement?.closest(".settings-row");
      return { name: row?.querySelector(".settings-label")?.textContent ?? null, text: row?.querySelector(":scope > .settings-row-text > .visually-hidden[id]")?.textContent ?? null };
    });
    assert.ok(next.name !== null && next.name !== "Show thinking", "Tab left Show thinking for the row after it");
    assert.ok(next.text !== null && next.text !== text, "the row after it has a sentence of its own");
    await page.waitForFunction((want) => document.querySelector(".settings-help")?.textContent === want, next.text);
    await page.keyboard.press("Escape");
    await sentence.waitFor({ state: "detached" });
    assert.equal(await page.locator(".settings-dialog").count(), 1, "Escape closed the sentence, not Settings");
    assert.equal(await focusedRow(), next.name, "and left the focus where it was");
    await page.keyboard.press("Escape");
    await page.locator(".settings-dialog").waitFor({ state: "detached" });

    await show(page, "chat");
    await control.getByRole("button", { name: "Folded", exact: true }).focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await sentence.waitFor();
    await page.keyboard.press("Space");
    await sentence.waitFor({ state: "detached" });
    assert.equal(await focusedRow(), "Show thinking", "the focus stays on the choice that was pressed");
    await page.keyboard.press("Escape");
    await page.locator(".settings-dialog").waitFor({ state: "detached" });

    await show(page, "text");
    const size = page.getByRole("textbox", { name: "Terminal font size", exact: true });
    await size.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await sentence.waitFor();
    await size.fill(String(TERMINAL_FONT_DEFAULT_DESKTOP + 2));
    await sentence.waitFor({ state: "detached" });
    await page.keyboard.press("Escape");
    assert.equal(await size.inputValue(), String(TERMINAL_FONT_DEFAULT_DESKTOP), "Escape still takes a typed size back");
    assert.equal(await page.locator(".settings-dialog").count(), 1);
    await show(page, "text");
    await size.click();
    assert.equal(await size.evaluate((field) => field === document.activeElement), true);
    assert.equal(await sentence.count(), 0, "a click into a field shows no sentence");

    // a pen that cannot hover has only its tap: on the name it opens the sentence in the row, as a finger's does.
    // The events such a pen sends, dispatched: the browser's own pen input gives a page no click here
    await show(page, "chat");
    await thinking.locator(".settings-label").evaluate((name) => {
      const pen = { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 7, isPrimary: true };
      for (const type of ["pointerover", "pointerdown", "pointerup", "click", "pointerout"]) name.dispatchEvent(new PointerEvent(type, pen));
    });
    await thinking.locator(":scope > .settings-row-sentence").waitFor();
    assert.equal(await sentence.count(), 0, "a pen's tap draws nothing over the page");

    await show(page, "appearance");
    const far = page.getByRole("group", { name: "Panes open in", exact: true }).getByRole("button", { name: "Auto", exact: true });
    const farText = await describes(page.getByRole("group", { name: "Panes open in", exact: true }));
    assert.ok(farText !== null && farText.trim() !== "");
    const outOfView = () => far.evaluate((control) => { const page = control.closest(".modal-body")!.getBoundingClientRect(); const row = control.closest(".settings-row")!.getBoundingClientRect(); return row.bottom <= page.top || row.top >= page.bottom; });
    const drawnSentence = () => page.evaluate(() => { const tip = document.querySelector<HTMLElement>(".settings-help"); return tip === null ? null : tip.style.visibility === "hidden" ? "waiting" : tip.textContent; });
    // the keyboard's focus on a setting the page is scrolled away from
    await page.keyboard.press("Tab");
    await far.evaluate((control: HTMLElement) => control.focus({ preventScroll: true }));
    assert.equal(await outOfView(), true, "the focused setting is below what the page shows");
    assert.equal(await drawnSentence(), "waiting", "no sentence is drawn for a setting the page is not scrolled to");
    await far.evaluate((control) => control.scrollIntoView({ block: "nearest" }));
    await page.waitForFunction((want) => { const tip = document.querySelector<HTMLElement>(".settings-help"); return tip !== null && tip.style.visibility !== "hidden" && tip.textContent === want; }, farText);
    await far.evaluate((control) => { control.closest(".modal-body")!.scrollTop = 0; });
    await page.waitForFunction(() => (document.querySelector<HTMLElement>(".settings-help")?.style.visibility ?? "") === "hidden");
    await page.keyboard.press("Escape");
    await page.locator(".settings-dialog").waitFor({ state: "detached" });

    const sentenceOf = (name: string) => rowOf(page, name).locator(":scope > .settings-row-text > .visually-hidden[id]").textContent();
    for (const [id, name, described] of [["alerts", "Test notification", page.getByRole("button", { name: "Send test", exact: true })], ["appearance", "Language", page.locator("#settings-language")]] as const) {
      await show(page, id);
      const said = await sentenceOf(name);
      assert.ok(said !== null && said.trim() !== "");
      assert.equal(await describes(described), said, `the control of ${name} is described by its row's sentence`);
    }

    await show(page, "text");
    // a stepper's button at its end keeps the keyboard's focus: it says it goes no further (aria-disabled) and reads as
    // a disabled one, where a disabled button would drop the focus out of Settings to the page; a press there does nothing
    const typedSize = page.getByRole("textbox", { name: "Terminal font size", exact: true });
    const larger = page.getByRole("button", { name: "Increase terminal font size", exact: true });
    const smaller = page.getByRole("button", { name: "Decrease terminal font size", exact: true });
    for (const [button, other, end] of [[larger, smaller, TERMINAL_FONT_MAX], [smaller, larger, TERMINAL_FONT_MIN]] as const) {
      const name = await button.getAttribute("aria-label");
      await button.focus();
      for (let press = Math.abs(end - Number(await typedSize.inputValue())); press > 0; press -= 1) await page.keyboard.press("Enter");
      await page.waitForFunction((want) => document.querySelector<HTMLInputElement>('input[aria-label="Terminal font size"]')?.value === want, String(end));
      const holder = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName ?? null);
      assert.equal(await holder(), name, `${name} keeps the focus at ${end}px`);
      assert.equal(await button.getAttribute("aria-disabled"), "true", `${name} says it goes no further at ${end}px`);
      assert.equal(await other.getAttribute("aria-disabled"), null, "the other way is still open");
      const disabledOpacity = await button.evaluate((node) => {
        const twin = node.cloneNode(true) as HTMLButtonElement;
        twin.removeAttribute("aria-disabled");
        twin.disabled = true;
        node.after(twin);
        const opacity = getComputedStyle(twin).opacity;
        twin.remove();
        return opacity;
      });
      assert.notEqual(disabledOpacity, "1", "a disabled icon button is faded");
      assert.equal(await button.evaluate((node) => getComputedStyle(node).opacity), disabledOpacity, "it reads as a disabled icon button does");
      await page.keyboard.press("Enter");
      // (Playwright waits for an aria-disabled button to be enabled: the click is forced, as a person's is)
      await button.click({ force: true });
      assert.equal(await typedSize.inputValue(), String(end), `a press of ${name} at its end changes nothing`);
      assert.equal(await holder(), name, "and keeps the focus");
      await button.hover();
      assert.equal(await button.evaluate((node) => getComputedStyle(node).backgroundColor), "rgba(0, 0, 0, 0)", "and gets no hover plate");
      const look = () => button.evaluate(async (node) => {
        await Promise.all(node.getAnimations().map((animation) => animation.finished));
        const style = getComputedStyle(node);
        return [style.backgroundColor, style.borderColor, style.color].join(" / ");
      });
      const resting = await look();
      await page.mouse.down();
      const held = await look();
      await page.mouse.up();
      assert.equal(held, resting, `holding ${name} down at its end shows no press`);
    }

    await show(page, "chat", "&demo_devices=watch");
    await thinking.locator(".settings-label").hover();
    await sentence.waitFor();
    assert.equal(await sentence.textContent(), text, "a watching device reads the same sentence");
    assert.deepEqual(errors, []);
  } finally {
    await desktop.close();
  }

  const phone = await appContext(browser, { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: "en" });
  try {
    await phone.addInitScript((settings) => { if (localStorage.getItem("ovis:settings") === null) localStorage.setItem("ovis:settings", settings); }, JSON.stringify(SETTINGS));
    const page = await phone.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await show(page, "text");
    const density = rowOf(page, "Density");
    const text = await describes(page.getByRole("group", { name: "Density", exact: true }));
    const opened = density.locator(".settings-row-sentence");
    await density.locator(".settings-label").tap();
    await opened.waitFor();
    assert.equal(await opened.textContent(), text, "a tap on the row's name opens its sentence in the row");
    assert.equal(await page.locator(".settings-help").count(), 0, "nothing is drawn over a phone's page");
    const placed = await density.evaluate((row) => {
      const line = row.querySelector(".settings-row-sentence")!.getBoundingClientRect();
      const control = row.querySelector(".settings-segmented")!.getBoundingClientRect();
      const box = row.getBoundingClientRect();
      return { underControl: line.top >= control.bottom, inRow: line.left >= box.left && line.right <= box.right + 0.5 };
    });
    assert.deepEqual(placed, { underControl: true, inRow: true }, "under the name and the control, inside the row");
    await density.getByRole("button", { name: "Compact", exact: true }).tap();
    await page.waitForFunction(() => document.documentElement.dataset["density"] === "compact");
    assert.equal(await opened.count(), 1, "a tap on the control is the control's: the sentence stays as it was");
    await density.locator(".settings-label").tap();
    await opened.waitFor({ state: "detached" });
    await page.getByRole("textbox", { name: "Terminal font size", exact: true }).tap();
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Terminal font size");
    assert.equal(await page.locator(".settings-help").count(), 0, "a tap into a field draws no sentence over the page");
    await show(page, "chat");
    const stacked = rowOf(page, "Panes open in");
    await stacked.locator(".settings-label").tap();
    await stacked.locator(":scope > .settings-row-sentence").waitFor();
    assert.deepEqual(await stacked.evaluate((row) => {
      const line = row.querySelector(":scope > .settings-row-sentence")!.getBoundingClientRect();
      const card = row.closest(".settings-card")!.getBoundingClientRect();
      const body = row.closest(".settings-body")!;
      return { inCard: line.left >= card.left && line.right <= card.right + 0.5, sideways: body.scrollWidth > body.clientWidth + 1 };
    }), { inCard: true, sideways: false }, "a stacked row's sentence stays in its card");
    await stacked.locator(".settings-label").tap();
    await stacked.locator(":scope > .settings-row-sentence").waitFor({ state: "detached" });
    await show(page, "text");
    await density.locator(".settings-label").tap();
    await opened.waitFor();
    await page.keyboard.press("Escape");
    await opened.waitFor({ state: "detached" });
    assert.equal(await page.locator(".settings-dialog").count(), 1, "Escape closed the sentence a tap opened, not Settings");
    await page.keyboard.press("Escape");
    await page.locator(".settings-dialog").waitFor({ state: "detached" });
    assert.deepEqual(errors, []);
  } finally {
    await phone.close();
  }
  console.log("PASS a row's sentence: over the page on a resting mouse and on keyboard focus, off its control and the row below, closed alone by Escape and by a press on its control, gone when the pointer comes onto another row's control under it or a search hides its row, scrolled by the wheel where it has less room than its words need, none for a click or a tap into a field, waiting for a row out of view, describing a row's button and field, opened in the row by a finger's or a pen's tap, inside the card and closed by Escape, and the same on a watching device");
}

async function mergedRows(browser: import("playwright-core").Browser, url: string): Promise<void> {
  const context = await appContext(browser, { viewport: { width: 1440, height: 900 }, locale: "en" });
  try {
    await context.addInitScript((settings) => { if (localStorage.getItem("ovis:settings") === null) localStorage.setItem("ovis:settings", settings); }, JSON.stringify(SETTINGS));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const reopen = async (id: SettingsPageId): Promise<void> => {
      await page.goto(`${url}?settings=${id}`);
      await page.locator(".conn-live").waitFor({ state: "attached" });
      await settingsPageShown(page, id);
    };
    const order = page.locator("#settings-agents-order");
    const within = page.getByRole("group", { name: "Within a state", exact: true });
    await reopen("sidebar");
    await order.selectOption({ label: "By state" });
    await within.waitFor();
    await reopen("sidebar");
    assert.equal(await order.locator("option:checked").textContent(), "By state");
    await order.selectOption({ label: "Activity" });
    await within.waitFor({ state: "detached" });
    await reopen("sidebar");
    assert.equal(await order.locator("option:checked").textContent(), "Activity");
    const thinking = page.getByRole("group", { name: "Show thinking", exact: true });
    for (const shown of ["Expanded", "Hidden"] as const) {
      await thinking.getByRole("button", { name: shown, exact: true }).click();
      await reopen("chat");
      assert.equal(await thinking.locator("button[aria-pressed='true']").textContent(), shown);
    }
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
  console.log("PASS the merged rows (Agents order, Show thinking) keep both settings each stands for, through a reload");
}

try {
  const withTransport = (dir: string, extra: string): void => {
    const index = join(dir, "index.html");
    writeFileSync(index, readFileSync(index, "utf8").replace(/<script type="module"/, () => `<script src="./demo-transport.js"></script>${extra}${DEMO_FILE_PREVIEW_SCRIPT}\n    <script type="module"`));
  };
  await buildDemoApp(app);
  withTransport(app, "");
  // built by the one check that loads it, so a part of the script without that check builds no second client
  const developmentBuild = async (): Promise<void> => {
    await buildDevelopmentDemoApp(devApp);
    writeFileSync(join(devApp, "hold-usage.js"), HOLD_USAGE);
    withTransport(devApp, `<script src="./hold-usage.js"></script>`);
  };
  const roots = { "/herdr-web-ui/demo/app/": app, "/herdr-web-ui/demo/dev/": devApp };
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    const [prefix, root] = Object.entries(roots).find(([prefix]) => path.startsWith(prefix)) ?? [];
    if (prefix === undefined || root === undefined) return new Response("not found", { status: 404 });
    let file: string;
    try { file = decodeURIComponent(path.slice(prefix.length)); }
    catch { return new Response("bad path", { status: 400 }); }
    if (!file || file.endsWith("/")) file += "index.html";
    if (file.split("/").includes("..") || file.includes("\\")) return new Response("bad path", { status: 400 });
    const body = Bun.file(join(root, file));
    return await body.exists() ? new Response(body) : new Response("not found", { status: 404 });
  } });
  const url = `http://127.0.0.1:${server.port}/herdr-web-ui/demo/app/`;
  const devUrl = `http://127.0.0.1:${server.port}/herdr-web-ui/demo/dev/`;
  try {
    checkChromeTmpdir();
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? chromium.executablePath(), headless: true, args: ["--no-sandbox"] });
    try {
      const part = partUnits();
      if (part.next()) await dialogSearch(browser, url);
      if (part.next()) await moreSettings(browser, url);
      if (part.next()) await mergedRows(browser, url);
      if (part.next()) await rowSentences(browser, url);
      if (part.next()) await rowResets(browser, url);
      if (part.next()) await accountPcList(browser, url);
      if (part.next()) await accountGoogle(browser, url);
      if (part.next()) await runtimeInUse(browser, url);
      if (part.next()) await alertResets(browser, url);
      if (part.next()) await installedNotes(browser, url);
      if (part.next()) await focusKept(browser, url);
      if (part.next()) {
        await developmentBuild();
        await heldGroupLanding(browser, devUrl);
      }
    } finally {
      await browser.close();
      console.log("CLEANUP browser closed");
    }
  } finally {
    await server.stop(true);
    console.log("CLEANUP loopback demo server stopped");
  }
} finally {
  rmSync(app, { recursive: true, force: true });
  rmSync(devApp, { recursive: true, force: true });
  console.log("CLEANUP disposable demo apps removed");
}
