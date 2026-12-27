import { deepEqual, equal, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import type { Pc } from "../protocol/v1.ts";
import type { ScriptedPc } from "./server.ts";
import { gone, see, until, type Ways } from "./ways.ts";

const DESKTOP = { size: { width: 1300, height: 900 }, device: { platform: "Linux x86_64", touch: 0 } } as const;
const sheet = (page: Page): Locator => page.getByRole("dialog", { name: "Settings", exact: true });
const kept = (page: Page): Promise<Record<string, unknown>> => page.evaluate(() => JSON.parse(localStorage.getItem("ovis:settings") ?? "{}") as Record<string, unknown>);
const radio = (page: Page, group: string, name: string): Locator => sheet(page).getByRole("radiogroup", { name: group, exact: true }).getByRole("radio", { name, exact: true });
/** No window of this browser hears what another one keeps, as while it is busy. */
const deaf = async (page: Page): Promise<void> => { await page.context().addInitScript(() => { addEventListener("storage", (event) => { event.stopImmediatePropagation(); }, true); }); };
/** A PC whose settings are told to every page, as a host does it after each change. */
const tells = (pc: ScriptedPc, settings: Record<string, unknown>): void => { pc.gone("question:q1"); pc.preferences = settings; pc.put({ ...pc.entities.get("pc") as Pc, settings }); };

export const KEPT_WAYS: Ways = {
  "what one window keeps for this device stays beside what another one kept before it": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await deaf(page);
    const other = await page.context().newPage();
    await open("/next/settings/chat");
    await other.goto(new URL("/next/settings/appearance", page.url()).href);
    await see(radio(page, "Chat width", "Wide"));
    await see(radio(other, "Theme", "Dark"));
    await other.bringToFront();
    await radio(other, "Theme", "Dark").click();
    await until(async () => (await kept(other))["theme"] === "dark");
    await page.bringToFront();
    await radio(page, "Chat width", "Wide").click();
    await until(async () => (await kept(page))["chatWidth"] === "wide");
    equal((await kept(page))["theme"], "dark");
    await page.reload();
    await see(radio(page, "Chat width", "Wide"));
    deepEqual([await radio(page, "Chat width", "Wide").getAttribute("aria-checked"), (await kept(page))["theme"]], ["true", "dark"]);
    await other.close();
  } },

  "a setting that is changed right before the page is loaded anew is at the PC, and stands there after it": { ...DESKTOP, async walk({ page, pc, open }) {
    tells(pc, { theme: "light", darkTheme: "codex", lightTheme: "codex" });
    await open("/next/settings/appearance");
    await until(async () => await radio(page, "Theme", "Light").getAttribute("aria-checked") === "true");
    // it would be sent only a moment later
    await radio(page, "Theme", "Dark").click();
    await page.reload();
    await until(() => pc.preferences["theme"] === "dark");
    await until(async () => await radio(page, "Theme", "Dark").getAttribute("aria-checked") === "true");
  } },

  "a setting that is changed in one tab is so in all others that are open": { ...DESKTOP, async walk({ page, pc, open }) {
    tells(pc, { theme: "light", darkTheme: "codex", lightTheme: "codex" });
    // the PC tells them, and not the browser alone
    await deaf(page);
    await open("/next/settings/appearance");
    const others = await Promise.all(Array.from({ length: 7 }, async () => { const one = await page.context().newPage(); await one.goto(new URL("/next/pane/count", page.url()).href, { waitUntil: "commit" }); return one; }));
    for (const one of others) await one.locator("html[data-theme=light]").waitFor({ state: "attached" });
    await page.bringToFront();
    await radio(page, "Theme", "Dark").click();
    for (const one of others) await one.locator("html[data-theme=dark]").waitFor({ state: "attached" });
  } },

  "a look for updates that failed is tried again as a look, and installs nothing": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const check = sheet(page).getByRole("button", { name: "Check for updates" }), known = { managed: true, revision_bound_install: true, available: false, latest_revision: null, latest_version: null };
    pc.releases = { ...known, phase: "error", error: "GitHub did not answer." };
    await open("/next/settings/about");
    await see(sheet(page).getByRole("alert").getByText("GitHub did not answer."));
    equal(await sheet(page).getByRole("button", { name: "Update and restart" }).count(), 0);
    pc.releases = { ...known, checked_at: "2026-12-27T00:00:00Z" };
    await check.click();
    await see(sheet(page).getByText("Up to date."));
    await gone(sheet(page).getByRole("alert"));
    deepEqual(pc.updateAsks, [{ path: "/api/updates/check", body: {} }]);
  } },

  "a theme comes from the example of its guide and from a scheme in YAML, and one that is mended takes the place it had": { ...DESKTOP, async walk({ page, pc, open }) {
    tells(pc, { theme: "dark", darkTheme: "codex", lightTheme: "codex" });
    await open("/next/settings/appearance");
    const bring = (name: string, text: string): Promise<void> => sheet(page).locator("input[type=file]").setInputFiles({ name, mimeType: "", buffer: Buffer.from(text) }), list = sheet(page).getByRole("list", { name: "Imported themes" });
    const all = async (): Promise<string[]> => (await list.getByRole("listitem").allInnerTexts()).map((text) => text.replaceAll("\n", " ")), themes = (): { id: string; name: string }[] => (pc.preferences["customThemes"] as { themes: { id: string; name: string }[] } | undefined)?.themes ?? [];
    const guide = await Bun.file(new URL("../../docs/themes.md", import.meta.url)).text(), json = /```json\n([\s\S]*?)```/.exec(guide)?.[1] ?? "";
    ok(json, "the guide has an example");
    const { name, dark } = JSON.parse(json) as { name: string; dark: Record<string, string> }, colors = Object.entries(dark).map(([key, color]) => `  ${key}: "${color}"`).join("\n");
    await see(radio(page, "Theme", "Dark"));
    await bring("lamp.json", json);
    await see(sheet(page).getByRole("status").getByText(`Imported ${name}.`));
    await bring("both.yaml", `name: "Harbor"\ndark:\n${colors}\nlight:\n${colors}\n`);
    await see(sheet(page).getByRole("alert").getByText("That file holds more than one side. A YAML scheme is one side"));
    await bring("scheme.yaml", `system: "base16"\nname: "Harbor"\nvariant: "dark"\npalette:\n${colors}\n`);
    await until(async () => await list.isVisible() && (await all()).length === 2);
    await until(() => themes().length === 2);
    const before = await all(), ids = themes().map(({ id }) => id);
    equal(before[0], `${name} Dark · Light`);
    await bring("lamp.json", json.replace(/("base05": ")#[0-9a-f]{6}/, "$1#ffffff"));
    await until(() => JSON.stringify(pc.preferences["customThemes"]).toLowerCase().includes("#ffffff"));
    deepEqual([await all(), themes().length], [before, ids.length]);
    equal(await sheet(page).getByRole("link", { name: "File format" }).getAttribute("href"), "https://github.com/ovis-sh/ovis/blob/main/docs/themes.md");
  } },

  "a device that comes to watch only while the agents of its PC are shown has nothing left to install them with": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const agent = (id: string, name: string, installed: boolean) => ({ id, name, detect: { binaries: [id] }, sign_in: null, install: { primary: { command: `install ${id}` } }, no_install: null, min_version: null, state: { installed, binary: installed ? `/usr/bin/${id}` : null, on_path: installed, version: installed ? "1.0.0" : null, version_error: null, meets_min_version: installed ? true : null } });
    pc.catalog = { platform: "linux", agents: [agent("claude", "Claude Code", true), agent("codex", "Codex", false)] };
    await open("/next/settings/agents");
    await sheet(page).getByText("Install another agent (1)").click();
    await see(sheet(page).getByRole("button", { name: "Install Codex" }));
    pc.watch = true;
    pc.cut();
    await gone(sheet(page).getByRole("button", { name: "Install Codex" }));
    await see(sheet(page).getByText("Claude Code").first());
    equal(await sheet(page).getByRole("button", { name: /^(?:Try installing|Install)/ }).count(), 0);
    deepEqual(pc.installs, []);
  } },

  "a window of its own is not told how Ovis comes to the home screen": { device: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 Version/26.1 Safari/604.1", platform: "iPhone", touch: 5 }, async walk({ page, pc, open }) {
    pc.notices = { devices: [] };
    await page.addInitScript(() => { const real = globalThis.matchMedia.bind(globalThis); globalThis.matchMedia = (query) => query.includes("display-mode: standalone") ? Object.assign(real("all"), {}) : real(query); });
    const asked = page.waitForResponse(/\/v1\/notices/);
    await open("/next/");
    await (await asked).finished();
    await see(page.getByText("Home Screen").or(page.locator(".agents li").first()));
    equal(await page.getByText("add Ovis to its Home Screen").count(), 0);
  } },

  "the open limits keep the keyboard as the terminal behind them comes": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const strip = page.getByRole("button", { name: /^Subscription usage/ }), limits = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: "Refresh" }) });
    // what draws a terminal is long on its way
    const { promise, resolve: go } = Promise.withResolvers<void>();
    await page.context().route(/\/assets\/(?:face|box|terminal)-[^/]*\.js/, async (route) => { await promise; await route.continue(); });
    await open("/next/pane/pay/terminal");
    await strip.click();
    await see(limits);
    await limits.getByRole("button", { name: "Refresh" }).focus();
    // it was held in truth: a worker that has the page may go past a route
    equal(await page.locator(".terminal").count(), 0);
    go();
    await see(page.locator(".terminal").first());
    equal(await limits.isVisible(), true);
    equal(await limits.evaluate((one) => one.contains(document.activeElement)), true);
  } },
};
