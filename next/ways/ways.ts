import { deepEqual, equal, ok } from "node:assert/strict";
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
    await see(page.locator(".connections").getByText(/^No connection: 쓰래드리퍼, 맥미니, 호스트해치/));
    await see(page.locator(".workspace").getByText(/맥미니 · Last seen/));
    pcs.get("")!.off = false;
    await see(page.locator(".connections").getByText(/^No connection: 맥미니, 호스트해치/));
  } },

  "a cut says nothing while it is short, and never moves a row": { async walk({ page, pcs, open }) {
    await open("/next/");
    await see(page.getByText("첫 화면 문구"));
    const top = async (): Promise<number> => (await page.locator(".waiting a").first().boundingBox())!.y, before = await top();
    for (const pc of pcs.values()) pc.cut();
    await Bun.sleep(1_500);
    equal(await page.locator(".connections").textContent(), "");
    for (const pc of pcs.values()) { pc.off = true; pc.cut(); }
    await see(page.locator(".connections").getByText(/No connection/));
    equal(await top(), before);
  } },

  "a PC that falls silent is told of though nothing closed": { async walk({ page, pcs, open }) {
    await open("/next/");
    await see(page.getByText("첫 화면 문구"));
    pcs.get("")!.hung = true;
    await page.locator(".connections").getByText(/No connection/).waitFor({ timeout: 15_000 });
  } },
};

const see = (what: Locator): Promise<void> => what.first().waitFor({ state: "visible" });

/** Until the device has kept the page itself, and what it shows. */
async function written(page: Page): Promise<void> {
  await until(() => page.evaluate<boolean>(`caches.open("ovis-next").then((all) => all.match("/next/")).then((kept) => kept !== undefined)`));
  await Bun.sleep(1_200);
}

async function until(done: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 100; i++) { if (await done()) return; await Bun.sleep(50); }
  throw new Error(`Never came true: ${done.toString()}`);
}
