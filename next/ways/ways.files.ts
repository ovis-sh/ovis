import { equal, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import { gone, see, until, type Ways } from "./ways.ts";

const DESKTOP = { size: { width: 1280, height: 800 }, device: { platform: "Linux x86_64", touch: 0 } } as const;
const at = (path: string, line?: number): string => `/next/pane/pay/file/${encodeURIComponent(line === undefined ? path : `${path}#L${line}`)}`;
const lines = (page: Page): Locator => page.locator("pre.lines");
/** Whether the line of that number stands within the box of the text. */
const inSight = (page: Page, line: number): Promise<boolean> => lines(page).evaluate((box, line) => {
  const row = box.querySelector(`[data-n="${line}"]`)?.getBoundingClientRect(), all = box.getBoundingClientRect();
  return row !== undefined && row.height > 0 && row.top >= all.top - 1 && row.top < all.bottom;
}, line);

export const FILE_WAYS: Ways = {
  "a file that is open beside a pane stays as it was read while its PC is away, and after it": { ...DESKTOP, async walk({ page, pc, open }) {
    const path = "/home/me/shop/src/stays.ts", inBox = page.locator("[data-box]:not([hidden])");
    pc.gone("question:q1");
    pc.files.set(path, Array.from({ length: 300 }, (_, i) => `const n${i + 1} = ${i + 1};\n`).join(""));
    await open(at(path));
    await see(page.locator('[data-n="1"]'));
    const place = await lines(page).evaluate((box) => { box.scrollTop = 2_000; return box.scrollTop; });
    await lines(page).evaluate((box) => { box.dataset["was"] = "here"; });
    pc.off = true;
    pc.cut();
    await see(page.getByText(/Reconnecting|Not connected|Cannot reach|Connection lost|Offline/).first());
    const stands = (): Promise<unknown[]> => lines(page).evaluate((box) => [box.dataset["was"], box.scrollTop]);
    equal(JSON.stringify(await stands()), JSON.stringify(["here", place]));
    pc.off = false;
    await see(page.getByText("Connected", { exact: true }).first());
    equal(JSON.stringify(await stands()), JSON.stringify(["here", place]));
    equal(await inBox.getByRole("alert").count(), 0);
  } },

  "a line far down a long file is in sight, and stays so as the window gets another width": { ...DESKTOP, async walk({ page, pc, open }) {
    const path = "/home/me/shop/src/long.ts";
    pc.gone("question:q1");
    pc.files.set(path, Array.from({ length: 4_000 }, (_, i) => `export const value${i + 1} = "${"word ".repeat(i % 40)}";\n`).join(""));
    // on a phone it has the whole page, and beside its pane on a PC
    for (const [first, ...others] of [[1280, 900, 1280], [390, 340, 430]]) {
      await page.setViewportSize({ width: first!, height: 800 });
      await open(at(path, 3_210));
      await until(() => inSight(page, 3_210));
      equal(await page.locator("[data-mark]").getAttribute("data-n"), "3210");
      for (const width of others) {
        await page.setViewportSize({ width, height: 800 });
        await until(async () => await page.evaluate(() => innerWidth) === width && await inSight(page, 3_210));
      }
    }
  } },

  "what is marked in a file is copied as it stands there, with its empty lines and without the numbers": { ...DESKTOP, async walk({ page, pc, open }) {
    const path = "/home/me/shop/notes.txt";
    pc.gone("question:q1");
    pc.files.set(path, "first line\n\n  third, set in\n\n\nlast line\n");
    await open(at(path));
    await see(page.locator('[data-n="6"]'));
    const copied = (from: number, to: number, end: number): Promise<string> => lines(page).evaluate((box, [from, to, end]) => {
      const first = (n: number): Text => { const all = document.createTreeWalker(box.querySelector(`[data-n="${n}"]`)!, 4); return all.nextNode() as Text; }, range = document.createRange();
      range.setStart(first(from!), from === 1 ? 6 : 0);
      range.setEnd(first(to!), end!);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
      const event = new ClipboardEvent("copy", { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
      box.dispatchEvent(event);
      return event.clipboardData!.getData("text/plain") || getSelection()!.toString();
    }, [from, to, end]);
    equal(await copied(1, 6, 4), "line\n\n  third, set in\n\n\nlast");
    equal(await copied(3, 3, 7), "  third");
  } },

  "an empty file is empty and no fault": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.files.set("/home/me/shop/empty.ts", "");
    await open(at("/home/me/shop/empty.ts"));
    await see(page.locator("[data-box]").getByText("empty.ts").first());
    await until(() => pc.sent.get("/home/me/shop/empty.ts") === 1);
    await gone(page.getByText("Opening…"));
    equal(await page.locator("[data-box]").getByRole("alert").count(), 0);
    // it can be written in as any other
    await page.locator("[data-box]").getByRole("button", { name: "Edit" }).click();
    await page.locator("[data-box]").getByRole("textbox", { name: "empty.ts" }).fill("const first = 1;");
    await page.keyboard.press("ControlOrMeta+s");
    await until(() => pc.files.get("/home/me/shop/empty.ts")?.startsWith("const first = 1;") === true);
  } },

  "a text of quotes in quotes, thousands deep, leaves the page as it is": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const path = "/home/me/shop/deep.md", broken: string[] = [];
    page.on("pageerror", (error) => { broken.push(error.message); });
    pc.files.set(path, `# Deep\n\n${">".repeat(20_000)} at the bottom\n\nafter it\n`);
    await open(at(path));
    const inBox = page.locator("[data-box]");
    await see(inBox.getByText("Deep").first());
    // the page still answers, and the file is there as it was written
    await inBox.getByRole("radio", { name: "Source" }).or(inBox.getByRole("button", { name: "Source" })).first().click();
    await see(page.locator('[data-n="5"]'));
    equal(await page.locator('[data-n="5"]').innerText().then((text) => text.trim()), "after it");
    ok(await page.getByRole("link", { name: /내보내기 버튼/ }).count() > 0);
    equal(broken.length, 0, broken[0]);
  } },
};
