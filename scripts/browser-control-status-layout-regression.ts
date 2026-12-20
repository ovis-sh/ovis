/**
 * The agent indicator and the take-over button share a single header with the page's title.
 * Exercise the actual document panel, the window's own panel, and a touch popup in each language.
 * Check geometry and hit targets even in a 160 px split. UI_EVIDENCE_DIR keeps the screenshots.
 */
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { waitForAnimations } from "./browser-page.ts";
import { withViteFixtureBrowser } from "./fixture-browser-harness.ts";

interface Box { readonly left: number; readonly right: number; readonly top: number; readonly bottom: number }
interface Part {
  readonly box: Box;
  readonly cut: boolean;
}
interface Case {
  readonly name: string;
  /** what clips the panel's rows: the panel's own frame */
  readonly frame: Box;
  /** the one header above the page */
  readonly row: Box;
  readonly holder: Part;
  readonly button: Part;
  readonly single: boolean;
  /** every control the panel shows, with whether a click at its middle reaches it */
  readonly controls: readonly { readonly name: string; readonly box: Box; readonly hit: boolean }[];
}

/** How far two boxes are drawn over each other, in px, on the axis where they overlap least; 0 when apart. */
const over = (a: Box, b: Box): number => Math.max(0, Math.min(Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)));
const px = (value: number): string => `${Math.round(value * 10) / 10} px`;
const width = (box: Box): number => box.right - box.left;

const read = (page: Page): Promise<Case[]> => page.evaluate((): Case[] => {
  const box = (rect: DOMRect): Box => ({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
  const part = (element: HTMLElement): Part => {
    const cut = [element, ...element.querySelectorAll<HTMLElement>("*")].some((one) => one.scrollWidth > one.clientWidth + 1);
    return { box: box(element.getBoundingClientRect()), cut };
  };
  return [...document.querySelectorAll<HTMLElement>("[data-case]")].map((shown) => {
    const frame = shown.querySelector<HTMLElement>(".web-panel-popup") ?? shown.querySelector<HTMLElement>(".file-panel") ?? shown;
    const status = shown.querySelector<HTMLElement>(".browser-control-status")!;
    status.scrollIntoView({ block: "center" });
    const head = status.closest<HTMLElement>(".doc-panel-head, .file-viewer-header")!;
    const style = getComputedStyle(head);
    const outer = head.getBoundingClientRect();
    const row: Box = {
      left: outer.left + parseFloat(style.paddingLeft), right: outer.right - parseFloat(style.paddingRight),
      top: outer.top + parseFloat(style.paddingTop), bottom: outer.bottom - parseFloat(style.paddingBottom),
    };
    const holder = status.querySelector<HTMLElement>(".browser-control-holder")!;
    const toggle = status.querySelector<HTMLElement>(".browser-control-toggle")!;
    const image = shown.querySelector<HTMLElement>(".browser-control-page")!;
    const single = status.querySelectorAll("button").length === 2 && holder.querySelector(".agent-mark.codex") !== null
      && toggle.hasAttribute("aria-label") && toggle.querySelector("svg") !== null
      && !shown.querySelector(".file-viewer-toolbar") && Math.abs(image.getBoundingClientRect().top - outer.bottom) < 3;
    const parts = { holder: part(holder), button: part(toggle), single };
    const frameBox = box(frame.getBoundingClientRect());
    const controls = [...shown.querySelectorAll<HTMLElement>("button, a[href]")].filter((control) => control.getClientRects().length > 0 && getComputedStyle(control).visibility === "visible").map((control) => {
      const before = control.getBoundingClientRect();
      const offset = { left: before.left - frame.getBoundingClientRect().left, top: before.top - frame.getBoundingClientRect().top };
      control.scrollIntoView({ block: "center" });
      const at = control.getBoundingClientRect();
      const under = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
      // its box is told against the frame as the row was read, wherever the page has scrolled to since
      const placed: Box = { left: frameBox.left + offset.left, right: frameBox.left + offset.left + at.width, top: frameBox.top + offset.top, bottom: frameBox.top + offset.top + at.height };
      return { name: control.getAttribute("aria-label") ?? control.textContent ?? "", box: placed, hit: under !== null && control.contains(under) };
    });
    return { name: shown.dataset["case"]!, frame: frameBox, row, ...parts, controls };
  });
});

const LANGUAGES = ["en", "ko", "ja", "zh"] as const;
const failures: string[] = [];

function check(where: string, shown: Case): void {
  const fail = (what: string): void => { failures.push(`${where}, ${shown.name}: ${what}`); };
  const { frame, row, holder, button } = shown;
  if (!shown.single) fail("expected one header with an agent mark and a single control toggle directly above the frame");
  const parts = [["agent", holder], ["toggle", button]] as const;
  if (row.left < frame.left - 0.5 || row.right > frame.right + 0.5) fail(`the row leaves its panel (${px(row.left)} to ${px(row.right)}, the panel ${px(frame.left)} to ${px(frame.right)})`);
  for (const [index, [name, part]] of parts.entries()) {
    if (part.box.left < row.left - 0.5 || part.box.right > row.right + 0.5) fail(`the ${name} leaves its row (${px(part.box.left)} to ${px(part.box.right)}, the row ${px(row.left)} to ${px(row.right)})`);
    if (part.box.top < row.top - 0.5 || part.box.bottom > row.bottom + 0.5) fail(`the ${name} leaves its row (${px(part.box.top)} to ${px(part.box.bottom)} down, the row ${px(row.top)} to ${px(row.bottom)})`);
    for (const [other, otherPart] of parts.slice(index + 1)) {
      if (over(part.box, otherPart.box) > 0.5) fail(`the ${name} and the ${other} are drawn over each other by ${px(over(part.box, otherPart.box))}`);
    }
  }
  if (holder.cut || button.cut) fail("agent mark or control button clipped");
  if (Math.abs(holder.box.top - button.box.top) > 1) fail("the controls are on separate rows");
  if (width(button.box) < 22 || width(holder.box) < 22) fail("the control or agent badge has shrunk");
  for (const control of shown.controls) {
    if (control.box.left < frame.left - 0.5 || control.box.right > frame.right + 0.5) fail(`"${control.name}" leaves the panel (${px(control.box.left)} to ${px(control.box.right)}, the panel ${px(frame.left)} to ${px(frame.right)})`);
    if (!control.hit) fail(`"${control.name}" takes no click at its middle`);
  }
}

/** A driver keeps 1280x800 even if a split is much shorter or narrower. Neither
 * the panel nor its wheel should need to scroll to expose part of that frame. */
async function checkFit(page: Page): Promise<void> {
  const panel = page.locator('[data-case="tab-720-agent"]');
  for (const [w, h] of [[720, 240], [320, 720], [960, 300], [1160, 210], [160, 600], [720, 482]] as const) {
    const fit = await panel.evaluate((el, size) => {
      Object.assign(el.style, { width: size.w + "px", height: size.h + "px", flex: "none" });
      const body = el.querySelector<HTMLElement>(".web-panel-body")!;
      const area = body.getBoundingClientRect();
      const rect = el.querySelector(".browser-control-page img")!.getBoundingClientRect();
      const width = Math.min(area.width, area.height * 1.6);
      return Math.abs(rect.width - width) < 1 && Math.abs(rect.height - width / 1.6) < 1
        && Math.abs(rect.left + rect.right - area.left - area.right) < 1 && Math.abs(rect.top + rect.bottom - area.top - area.bottom) < 1
        && body.scrollHeight <= body.clientHeight + 1 && body.scrollWidth <= body.clientWidth + 1;
    }, { w, h });
    assert.ok(fit, `the whole page fits a ${w} x ${h} document panel`);
  }
}

await withViteFixtureBrowser({ tempPrefix: "ovis-browser-control-status-", fixture: "scripts/browser-control-status-layout-fixture.tsx" }, async (fixture) => {
  const settled = async (page: Page): Promise<void> => {
    await page.locator(".browser-control-status").first().waitFor();
    // the app's own face, whose widths the row is laid out by, then a popup's rise, then the frame that lays it out
    await page.evaluate(async () => {
      await document.fonts.load('13px "Pretendard Variable"', document.body.textContent ?? "");
      await document.fonts.ready;
    });
    await waitForAnimations(page);
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  };
  // the row is laid out alike in both themes: every language is read in the light one, and the dark one shows the first
  for (const [theme, languages] of [["light", LANGUAGES], ["dark", LANGUAGES.slice(0, 1)]] as const) {
    for (const language of languages) {
      const where = `${language}, ${theme}`;
      await fixture.openPage({ width: 1440, height: 900, language, theme, timeoutMs: 15_000, checkErrors: where }, async ({ page }) => {
        await settled(page);
        await fixture.shot(page, `browser-control-status-panels-${language}-${theme}.png`, { animations: "disabled", fullPage: true });
        const shown = await read(page);
        assert.equal(shown.length, 21, `${where}: the page holds each panel`);
        for (const one of shown) check(where, one);
        if (language === "en") await checkFit(page);
      });
      // one phone's popup, shown at each width and in each state in turn: the state is the address's, after `#`
      await fixture.openPage({ width: 320, height: 844, phone: true, language, theme, url: `${fixture.origin}/?popup#agent`, timeoutMs: 15_000, checkErrors: `${where}, a phone` }, async ({ page }) => {
        for (const phone of [320, 360, 390] as const) {
          await page.setViewportSize({ width: phone, height: 844 });
          for (const held of ["agent", "person"] as const) {
            const at = `${where}, ${phone} px`;
            await page.evaluate((state) => { window.location.hash = state; }, held);
            // attached, not visible: the popup lies over the page, and what holds it there has no size of its own
            await page.locator(`[data-case="popup-${held}"]`).waitFor({ state: "attached" });
            await settled(page);
            await fixture.shot(page, `browser-control-status-popup-${phone}-${held}-${language}-${theme}.png`, { animations: "disabled" });
            const shown = await read(page);
            assert.deepEqual(shown.map((one) => one.name), [`popup-${held}`], `${at}: the page holds the popup`);
            for (const one of shown) check(at, one);
            const sideways = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
            if (sideways.scroll > sideways.client) failures.push(`${at}: the page scrolls sideways (${sideways.scroll} px of content in ${sideways.client} px)`);
          }
        }
      });
    }
  }
});

assert.deepEqual(failures, [], "the row over an agent's page keeps its parts whole, apart and inside the panel");
console.log("PASS browser-control-status-layout: one visible agent mark and toggle in the header at 160–720 px and in phone popups, across all languages");
