/**
 * The notice that an older Ovis helper is still running on an SSH PC (#7159), with a stop command far longer than its
 * line, in a real browser (scripts/leftover-bridge-notice-fixture.tsx), at a PC's width (1280) and a phone's (390, touch):
 *
 * - the notice stays one line: its sentence on one line, Copy and OK beside it;
 * - the sentence is drawn over neither button, and each button is whole, inside the notice and takes a press;
 * - Copy puts the whole command on the clipboard and then reads Copied.
 *
 * Read in the page from boxes and hit tests, on the app's own sheets and faces. Nothing here needs a server.
 *
 *   bun scripts/leftover-bridge-notice-regression.ts
 *
 * UI_EVIDENCE_DIR=<dir> keeps a screenshot of the notice at each width.
 */
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { withViteFixtureBrowser } from "./fixture-browser-harness.ts";
import type {} from "./leftover-bridge-notice-fixture.tsx";

interface Box { readonly left: number; readonly right: number; readonly top: number; readonly bottom: number }
interface Control { readonly name: string; readonly box: Box; readonly cut: boolean; readonly hit: boolean }

/** How far two boxes are drawn over each other, in px, on the axis where they overlap least; 0 when apart. */
const over = (a: Box, b: Box): number => Math.max(0, Math.min(Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)));
const px = (value: number): string => `${Math.round(value * 10) / 10} px`;

const read = (page: Page) => page.evaluate(() => {
  const box = (rect: DOMRect): Box => ({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
  const notice = document.querySelector<HTMLElement>('[data-security-notice="leftover_bridge"]')!;
  const text = notice.querySelector<HTMLElement>(".security-notice-text")!;
  const range = document.createRange();
  range.selectNodeContents(text);
  const lines = new Set([...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top))).size;
  const controls = [...notice.querySelectorAll<HTMLButtonElement>("button")].map((button): Control => {
    const at = button.getBoundingClientRect();
    const under = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
    return { name: button.textContent ?? "", box: box(at), cut: button.scrollWidth > button.clientWidth + 1, hit: under !== null && button.contains(under) };
  });
  return { notice: box(notice.getBoundingClientRect()), text: box(text.getBoundingClientRect()), lines, controls };
});

const failures: string[] = [];

await withViteFixtureBrowser({ tempPrefix: "ovis-leftover-bridge-notice-", fixture: "scripts/leftover-bridge-notice-fixture.tsx" }, async (fixture) => {
  for (const width of [1280, 390] as const) {
    const where = `${width} px`;
    const fail = (what: string): void => { failures.push(`${where}: ${what}`); };
    const phone = width < 600;
    await fixture.openPage({ width, height: phone ? 844 : 900, phone, language: "en", timeoutMs: 15_000, checkErrors: where, contextOptions: { permissions: ["clipboard-read", "clipboard-write"] } }, async ({ page }) => {
      await page.locator('[data-security-notice="leftover_bridge"]').waitFor();
      await page.evaluate(async () => { await document.fonts.ready; });
      await fixture.shot(page.locator(".notice-slot"), `leftover-bridge-notice-${width}.png`);

      const shown = await read(page);
      assert.deepEqual(shown.controls.map((control) => control.name), ["Copy", "OK"], `${where}: the notice offers Copy and OK`);
      if (shown.lines !== 1) fail(`the sentence is drawn on ${shown.lines} lines`);
      for (const control of shown.controls) {
        if (over(shown.text, control.box) > 0.5) fail(`the sentence is drawn over ${control.name} by ${px(over(shown.text, control.box))}`);
        if (control.box.bottom <= shown.text.top || control.box.top >= shown.text.bottom) fail(`${control.name} is not on the sentence's line`);
        if (control.box.left < shown.notice.left - 0.5 || control.box.right > shown.notice.right + 0.5) fail(`${control.name} leaves the notice (${px(control.box.left)} to ${px(control.box.right)}, the notice ${px(shown.notice.left)} to ${px(shown.notice.right)})`);
        if (control.cut) fail(`${control.name} is cut`);
        if (!control.hit) fail(`${control.name} takes no press at its middle`);
      }

      await page.getByRole("button", { name: "Copy" }).click();
      await page.getByRole("button", { name: "Copied" }).waitFor();
      const copied = await page.evaluate(async () => ({ got: await navigator.clipboard.readText(), want: window.leftoverCommand }));
      if (copied.got !== copied.want) fail(`Copy put ${JSON.stringify(copied.got)} on the clipboard, not the whole command`);
    });
  }
});

assert.deepEqual(failures, [], "the leftover helper's notice stays one line with Copy and OK whole beside its sentence, and Copy takes the whole command");
console.log("PASS leftover-bridge-notice: at 1280 and 390 px the notice about an older Ovis helper stays one line, Copy and OK are whole beside its sentence and take a press, and Copy puts the whole stop command on the clipboard");
