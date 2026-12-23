import { deepEqual, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import type { Way } from "./run.ts";

/** The ways people use the client. Each stands for a promise somebody relies on; the faults they once met are in the names. */
export const WAYS: Record<string, { size?: { width: number; height: number }; walk(way: Way): Promise<void> }> = {
  "the list: what waits first, then every PC's workspaces": { async walk({ page, open }) {
    await open("/next/");
    await see(page.getByRole("link", { name: /첫 화면 문구/ }));
    await see(page.getByRole("link", { name: /--retry 옵션/ }));
    deepEqual(await page.locator(".waiting b").allTextContents(), ["결제 중복 막기", "내보내기 버튼"]);
    deepEqual(await page.locator(".workspace h3 span").allTextContents(), ["checkout-api", "cli-tools", "landing"]);
    await page.getByRole("searchbox").fill("landing");
    deepEqual(await page.locator(".workspace .title").allTextContents(), ["첫 화면 문구"]);
    await page.getByRole("searchbox").fill("");
    await page.getByRole("button", { name: "맥미니" }).tap();
    deepEqual(await page.locator(".workspace .title").allTextContents(), ["--retry 옵션"]);
  } },

  "a PC that is off stays readable, with the time it was seen": { async walk({ page, pcs, open }) {
    await open("/next/");
    await see(page.getByText("--retry 옵션"));
    await see(page.getByText("첫 화면 문구"));
    await written(page);
    for (const pc of pcs.values()) { pc.off = true; pc.cut(); }
    await page.reload();
    await see(page.getByText("--retry 옵션"));
    ok(await page.locator("header img:visible").evaluate((logo) => (logo as unknown as { decode(): Promise<void> }).decode().then(() => true, () => false)));
    await see(page.locator(".notice").filter({ hasText: "맥미니" }).getByText(/No connection · Last seen/));
    pcs.get("")!.off = false;
    await gone(page.locator(".notice").filter({ hasText: "쓰래드리퍼" }));
  } },
};

const see = (what: Locator): Promise<void> => what.first().waitFor({ state: "visible" });
const gone = (what: Locator): Promise<void> => what.first().waitFor({ state: "hidden" });

/** Until the device has kept the page itself, and what it shows. */
async function written(page: Page): Promise<void> {
  await until(() => page.evaluate<boolean>(`caches.open("ovis-next").then((all) => all.match("/next/")).then((kept) => kept !== undefined)`));
  await Bun.sleep(1_200);
}

async function until(done: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 100; i++) { if (await done()) return; await Bun.sleep(50); }
  throw new Error(`Never came true: ${done.toString()}`);
}
