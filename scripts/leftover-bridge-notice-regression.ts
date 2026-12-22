/**
 * The notice that an older Ovis helper is still running on an SSH PC (#7159), with a stop command far longer than its
 * line, in a real browser (scripts/leftover-bridge-notice-fixture.tsx), at a PC's width (1280) and a phone's (390 and 320,
 * touch), and on the phone in Japanese too, whose Copied is the widest:
 *
 * - the notice stays one line: its sentence on one line, Copy and OK beside it;
 * - the sentence is drawn over neither button, and each button is whole, inside the notice and takes a press;
 * - Copy puts the whole command on the clipboard and then reads Copied, on the same one line: the panes do not move.
 *
 * Read in the page from boxes and hit tests, on the app's own sheets and faces. Nothing here needs a server.
 *
 *   bun scripts/leftover-bridge-notice-regression.ts
 *
 * UI_EVIDENCE_DIR=<dir> keeps a screenshot of the notice in each case.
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

/** The words on the button, as the i18n files have them. */
const WORDS = { en: { copy: "Copy", copied: "Copied" }, ja: { copy: "コピー", copied: "コピーしました" } } as const;

const failures: string[] = [];

await withViteFixtureBrowser({ tempPrefix: "ovis-leftover-bridge-notice-", fixture: "scripts/leftover-bridge-notice-fixture.tsx" }, async (fixture) => {
  for (const [width, language] of [[1280, "en"], [390, "en"], [390, "ja"], [320, "en"], [320, "ja"]] as const) {
    const where = `${width} px, ${language}`;
    const fail = (what: string): void => { failures.push(`${where}: ${what}`); };
    const phone = width < 600;
    const words = WORDS[language];
    const oneLine = (shown: Awaited<ReturnType<typeof read>>, when: string): void => {
      if (shown.lines !== 1) fail(`${when}: the sentence is drawn on ${shown.lines} lines`);
      for (const control of shown.controls) {
        const name = `${when}: ${control.name}`;
        if (over(shown.text, control.box) > 0.5) fail(`${name} lies under the sentence by ${px(over(shown.text, control.box))}`);
        if (control.box.bottom <= shown.text.top || control.box.top >= shown.text.bottom) fail(`${name} is not on the sentence's line`);
        if (control.box.left < shown.notice.left - 0.5 || control.box.right > shown.notice.right + 0.5) fail(`${name} leaves the notice (${px(control.box.left)} to ${px(control.box.right)}, the notice ${px(shown.notice.left)} to ${px(shown.notice.right)})`);
        if (control.cut) fail(`${name} is cut`);
        if (!control.hit) fail(`${name} takes no press at its middle`);
      }
    };
    await fixture.openPage({ width, height: phone ? 844 : 900, phone, language, timeoutMs: 15_000, checkErrors: where, contextOptions: { permissions: ["clipboard-read", "clipboard-write"] } }, async ({ page }) => {
      await page.locator('[data-security-notice="leftover_bridge"]').waitFor();
      await page.evaluate(async () => { await document.fonts.ready; });
      await fixture.shot(page.locator(".notice-slot"), `leftover-bridge-notice-${width}-${language}.png`);

      const before = await read(page);
      assert.deepEqual(before.controls.map((control) => control.name), [words.copy, "OK"], `${where}: the notice offers Copy and OK`);
      oneLine(before, "before a press");

      await page.getByRole("button", { name: words.copy, exact: true }).click();
      await page.getByRole("button", { name: words.copied, exact: true }).waitFor();
      const after = await read(page);
      if (after.controls[0]?.name !== words.copied) fail(`Copied was gone before it was measured (${after.controls[0]?.name})`);
      oneLine(after, "after the press");
      const [high, higher] = [before, after].map((shown) => shown.notice.bottom - shown.notice.top) as [number, number];
      if (Math.abs(higher - high) > 0.5) fail(`the press made the notice ${px(higher)} high, from ${px(high)}`);
      const copied = await page.evaluate(async () => ({ got: await navigator.clipboard.readText(), want: window.leftoverCommand }));
      if (copied.got !== copied.want) fail(`Copy put ${JSON.stringify(copied.got)} on the clipboard, not the whole command`);
    });
  }
});

assert.deepEqual(failures, [], "the leftover helper's notice stays one line with Copy and OK whole beside its sentence, and Copy takes the whole command");
console.log("PASS leftover-bridge-notice: at 1280, 390 and 320 px the notice about an older Ovis helper stays one line, before and after a press, Copy and OK are whole beside its sentence and take a press, and Copy puts the whole stop command on the clipboard");
