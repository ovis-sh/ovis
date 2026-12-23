import { chromium, webkit, type Browser, type Page } from "playwright-core";
import type { EngineName } from "../page/engine.ts";

export type BrowserName = "chromium" | "webkit";
export type Form = "desktop" | "phone";
export const BROWSERS: BrowserName[] = ["chromium", "webkit"];
/** ENGINES=xterm-beta,... measures other ones; the results in the repository are of these three */
export const ENGINES = (process.env["ENGINES"]?.split(",") ?? ["ovis", "xterm", "wterm"]) as EngineName[];
export const FORMS: Form[] = ["desktop", "phone"];

// A PC without WebKit's system packages: a copy of Playwright's WebKit with their libraries put beside its own (README.md)
const WEBKIT = process.env["WEBKIT_PATH"];

export const launch = (name: BrowserName, args: string[] = []): Promise<Browser> => name === "chromium" ? chromium.launch({ args }) : webkit.launch(WEBKIT ? { executablePath: WEBKIT } : {});

export async function openPage(browser: Browser, origin: string, form: Form, errors: string[] = []): Promise<Page> {
  const context = await browser.newContext(form === "phone"
    ? { viewport: { width: 390, height: 760 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true }
    : { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => { if (message.type() === "error" || message.type() === "warning") errors.push(message.text()); });
  await page.goto(`${origin}/trial.html`);
  await page.waitForFunction(() => document.documentElement.dataset["ready"] !== undefined && window.trial !== undefined);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return page;
}
