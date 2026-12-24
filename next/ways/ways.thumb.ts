import { deepEqual, equal, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import { fingers, middle } from "./ways.terminal.ts";
import { gone, see, tap, until, type Ways } from "./ways.ts";

type At = [x: number, y: number];
const list = (page: Page): Locator => page.getByRole("dialog", { name: "Workspaces" });
/** So far the list stands in sight, in parts of its width; null where it is not there. */
const out = (page: Page): Promise<number | null> => page.locator("[role=dialog]:has(.list)").evaluateAll(([list]) => { const { right, width } = list?.getBoundingClientRect() ?? { right: 0, width: 0 }; return width ? right / width : null; });
const path = (page: Page): string => new URL(page.url()).pathname;
/** The list a finger draws out is there. */
const ready = (page: Page): Promise<void> => page.locator("[role=dialog]:has(.list)").waitFor({ state: "attached" });
/** A finger goes from one place to another in so many steps, and stays there for some of them before it is lifted. */
const stroke = (page: Page, [x, y]: At, across: number, down = 0, stays = 0): Promise<void> =>
  fingers(page, [...Array.from({ length: 11 }, (_, step) => ({ 1: [x + across * step / 10, y + down * step / 10] as At })), ...Array.from({ length: stays }, () => ({ 1: [x + across, y + down] as At }))]);
/** Nothing comes of a stroke: the list is not there a moment later. */
const nothing = async (page: Page, at: string): Promise<void> => {
  await Bun.sleep(300);
  deepEqual([path(page), await list(page).isVisible()], [at, false]);
};

export const THUMB_WAYS: Ways = {
  "a finger that goes to the right draws the list out under it, and what has a use for the stroke itself keeps it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const code = "const all = await db.keys.find(client, key, { until: Date.now(), and: [\"what makes this line longer than a phone is wide\"] });";
    pc.another("pay", [{ id: "e1", at: Date.now(), type: "text", text: `Here:\n\n\`\`\`ts\n${code}\n\`\`\`` }]);
    await open("/next/pane/pay/chat");
    await ready(page);
    const at: At = [120, 300], pane = "/next/pane/pay/chat";
    await see(page.getByRole("log"));
    // it is under the finger, and goes back from there when that did not take it far
    const drawn = stroke(page, at, 150, 0, 20);
    await until(async () => { const part = await out(page); return part !== null && part > .3 && part < .5; });
    equal(path(page), pane);
    await drawn;
    await until(async () => !await list(page).isVisible());
    equal(path(page), pane);
    await stroke(page, at, 230, 0, 10);
    await see(list(page));
    await until(async () => path(page) === "/next/" && await out(page) === 1);
    // it is the list one comes to by its button: back leads to the pane
    await page.goBack();
    await until(async () => path(page) === pane && !await list(page).isVisible());
    // a quick one throws it out
    await stroke(page, at, 110);
    await until(async () => path(page) === "/next/" && await out(page) === 1);
    await page.touchscreen.tap(370, 500);
    await until(async () => path(page) === pane && !await list(page).isVisible());
    // one that is not flat scrolls, one to the left does nothing, and in a field it is for the words
    for (const [from, across, down] of [[at, 100, 70], [at, 20, 200], [[300, 300], -200, 0], [await middle(page.locator(".composer textarea")), 200, 0]] as const) {
      await stroke(page, from as At, across, down, 5);
      await nothing(page, pane);
    }
    // what was scrolled sideways goes back first
    const block = page.locator("pre", { hasText: "const all" });
    await block.evaluate((block) => { block.scrollLeft = 80; });
    await stroke(page, await middle(block), 180, 0, 10);
    await nothing(page, pane);
    await block.evaluate((block) => { block.scrollLeft = 0; });
    await stroke(page, await middle(block), 180, 0, 10);
    await until(() => path(page) === "/next/");
  } },

  "a finger that goes to the right over a terminal draws the list out, and types and marks nothing there": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.terminal("pay").print("$ bun test\r\n14 pass\r\n");
    await open("/next/pane/pay/terminal");
    await ready(page);
    const terminal = page.locator(".pane-canvas").first();
    await see(terminal);
    const at = await middle(terminal);
    await stroke(page, [100, at[1]], 230, 0, 40);
    await until(async () => path(page) === "/next/" && await out(page) === 1);
    equal(await page.locator("[data-mark]").count(), 0);
    equal(pc.terminal("pay").typed, "");
    await page.goBack();
    await until(async () => !await list(page).isVisible());
    // one that rested first marks
    await fingers(page, [...Array.from({ length: 40 }, () => ({ 1: at })), ...Array.from({ length: 8 }, (_, n) => ({ 1: [at[0] + n * 20, at[1]] as At }))]);
    await nothing(page, "/next/pane/pay/terminal");
  } },

  "a finger from the side of the screen is left to a browser that goes back with it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript("window.ongesturestart = null");
    await open("/next/pane/pay/chat");
    await ready(page);
    await stroke(page, [8, 300], 230, 0, 5);
    await nothing(page, "/next/pane/pay/chat");
    await stroke(page, [40, 300], 230, 0, 5);
    await until(() => path(page) === "/next/");
  } },

  "a phone's back closes what lies over the screen, the last one first, and then leaves the screen": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const pane = "/next/pane/pay/chat", more = page.locator("main > header").getByRole("button", { name: "More", exact: true }), sheet = page.getByRole("dialog", { name: "More" }), asks = page.getByRole("alertdialog");
    await open("/next/");
    await tap(page.locator(".agents").getByRole("link", { name: "결제 중복 막기" }));
    await until(() => path(page).startsWith("/next/pane/pay"));
    const here = path(page), stays = async (what: Locator): Promise<void> => { await gone(what); await Bun.sleep(100); equal(path(page), here); };
    await tap(more);
    await see(sheet);
    await page.goBack();
    await stays(sheet);
    // closed by its own way it leaves nothing behind, and neither does one that asks after it
    await tap(more);
    await tap(sheet.getByRole("button", { name: "Cancel" }));
    await stays(sheet);
    await tap(more);
    await tap(sheet.getByRole("button", { name: "Close workspace" }));
    await see(asks);
    await page.goBack();
    await stays(asks);
    // what is chosen there leads on from the pane
    await tap(more);
    await tap(sheet.getByRole("button", { name: "Changed files" }));
    await until(() => path(page).endsWith("/changes"));
    await page.goBack();
    await until(() => path(page) === here);
    await Bun.sleep(100);
    ok(!await sheet.isVisible());
    await page.goBack();
    await until(() => path(page) === "/next/");
    // over the list too
    const usage = page.getByRole("dialog", { name: "Subscription usage" });
    await tap(page.getByRole("button", { name: /^Subscription usage/ }));
    await see(usage);
    await page.goBack();
    await gone(usage);
    equal(path(page), "/next/");
    ok(await list(page).isVisible());
    // a page loaded again with one open has none, and goes back at once
    await open(pane);
    await tap(more);
    await see(sheet);
    await until(() => page.evaluate<boolean>("history.state?.over === 1"));
    await page.reload();
    await see(more);
    await ready(page);
    await until(() => page.evaluate<boolean>("!history.state?.over"));
    equal(path(page), pane);
  } },

  "a phone's back closes the window for a new name": { on: "chromium", async walk({ page, open }) {
    await open("/next/");
    const row = page.locator("[data-menu='workspace:|checkout']").first(), sheet = page.getByRole("dialog", { name: "checkout-api" }), name = page.getByRole("textbox", { name: "Workspace name" });
    await see(row);
    await until(() => page.evaluate<boolean>("performance.getEntriesByType('resource').some(({ name, responseEnd }) => name.includes('/list-menu-') && responseEnd > 0)"));
    await Bun.sleep(200);
    await fingers(page, [{ 1: await middle(row) }], 700);
    await tap(sheet.getByRole("button", { name: "Rename workspace" }));
    await see(name);
    await page.goBack();
    await gone(name);
    equal(path(page), "/next/");
    ok(await list(page).isVisible());
  } },

  "a phone's head says of which workspace and PC an agent is, as two may have one name": { async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    const head = page.locator("main > header");
    pcs.get("mini")!.change("flag", { title: "결제 중복 막기" });
    await open("/next/pane/pay/chat");
    await see(head.getByRole("heading", { name: "결제 중복 막기" }));
    await see(head.getByText("쓰래드리퍼"));
    await see(head.getByText("checkout-api"));
    ok((await head.boundingBox())!.height < 60);
    await open("/next/pc/mini/pane/flag/chat");
    await see(head.getByRole("heading", { name: "결제 중복 막기" }));
    await see(head.getByText("맥미니"));
  } },
};
