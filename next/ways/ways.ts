import { deepEqual, equal, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import type { Way } from "./run.ts";

/** The ways people use the client. Each stands for a promise somebody relies on; the faults they once met are in the names. */
export const WAYS: Record<string, { size?: { width: number; height: number }; walk(way: Way): Promise<void> }> = {
  "the list: what waits first, then every PC's workspaces": { async walk({ page, open }) {
    await open("/next/");
    await see(page.getByRole("link", { name: /landing/ }));
    await see(page.getByRole("link", { name: /cli-tools/ }));
    deepEqual(await page.locator(".waiting b").allTextContents(), ["결제 중복 막기", "내보내기 버튼"]);
    const names = (): Promise<string[]> => page.locator(".workspace .title").allTextContents(), all = ["checkout-api", "brave-valley", "환불 화면", "cli-tools", "landing"];
    deepEqual(await names(), all);
    // by its name, its branch, and the agents in it; a worktree is found below its folder
    await page.getByRole("button", { name: "Search" }).tap();
    for (const [word, found] of [["landing", ["landing"]], ["refund-page", ["checkout-api", "환불 화면"]], ["재고", ["checkout-api", "brave-valley"]], ["재시도", ["checkout-api"]]] as const) {
      await page.getByRole("searchbox").fill(word);
      deepEqual(await names(), found);
    }
    await page.getByRole("searchbox").fill("");
    await page.getByRole("button", { name: "Search" }).tap();
    // nothing is folded that nobody folded, and what somebody did fold stays so
    await page.reload();
    await see(page.getByText("landing"));
    deepEqual(await names(), all);
    await page.getByRole("button", { name: "쓰래드리퍼" }).tap();
    deepEqual(await names(), ["cli-tools", "landing"]);
    await page.reload();
    await see(page.getByText("landing"));
    deepEqual(await names(), ["cli-tools", "landing"]);
    // what is looked for is found there too
    await page.getByRole("button", { name: "Search" }).tap();
    await page.getByRole("searchbox").fill("재시도");
    deepEqual(await names(), ["checkout-api"]);
  } },

  "a folder has its worktrees under it and no agents, and speaks for those that are folded away": { async walk({ page, pc, open }) {
    await open("/next/");
    const row = (name: string): Locator => page.locator(".workspace a", { hasText: name });
    await see(row("brave-valley"));
    equal(await page.locator(".workspace").getByText(/재고 세기|로그|환불 단추/).count(), 0);
    // it opens what stands in front there, or where one was last on this device
    equal(await row("brave-valley").getAttribute("href"), "/next/pane/log");
    await page.evaluate(`localStorage.setItem("ovis:next-viewed", '["|count"]')`);
    await page.reload();
    await see(row("brave-valley"));
    equal(await row("brave-valley").getAttribute("href"), "/next/pane/count");
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    pc.change("export", { status: "idle" });
    pc.change("retry", { status: "idle" });
    await until(async () => await row("checkout-api").getByRole("img").count() === 0);
    await page.getByRole("button", { name: "Worktrees of checkout-api" }).tap();
    equal(await row("brave-valley").count(), 0);
    await see(row("checkout-api").getByText("+2"));
    await see(row("checkout-api").getByRole("img", { name: "Working" }));
    pc.change("count", { status: "blocked" });
    await see(row("checkout-api").getByRole("img", { name: "Question" }));
  } },

  "an agent that an error stopped comes before what is finished, and keeps its sign": { async walk({ page, pcs, open }) {
    const landing = pcs.get("hatch")!, sign = page.getByRole("img", { name: "Stopped on an error" });
    landing.change("copy", { status: "done", failed: true, since: Date.now(), said: "API Error: 529 Overloaded" });
    await open("/next/");
    await see(page.locator(".waiting").getByText("API Error: 529 Overloaded"));
    deepEqual(await page.locator(".waiting b").allTextContents(), ["결제 중복 막기", "첫 화면 문구", "내보내기 버튼"]);
    equal(await page.locator(".waiting li", { has: sign }).count(), 1);
    // looked at, it is back at its place and still not finished
    landing.change("copy", { status: "idle" });
    await until(async () => await page.locator(".waiting b").count() === 2);
    equal(await page.locator(".workspace", { has: sign }).count(), 1);
  } },

  "a PC that is off stays readable, with the time it was seen": { async walk({ page, pcs, open }) {
    await open("/next/");
    await see(page.getByText("cli-tools"));
    await see(page.getByText("landing"));
    await written(page);
    const lost: string[] = [];
    page.on("response", (answer) => { if (answer.url().includes("/next/assets/") && !answer.url().endsWith(".woff2") && !answer.ok()) lost.push(answer.url()); });
    for (const pc of pcs.values()) { pc.off = true; pc.cut(); }
    await page.reload();
    await see(page.getByText("cli-tools"));
    ok(await page.locator("header img:visible").evaluate((logo) => (logo as unknown as { decode(): Promise<void> }).decode().then(() => true, () => false)));
    await see(page.locator(".connections").getByText(/^No connection: 쓰래드리퍼, 맥미니, 호스트해치/));
    await see(page.locator(".pc h2", { hasText: "맥미니" }).getByText(/^Last seen/));
    // the parts that come after the first picture are here too; letters it never showed are not
    deepEqual(lost, []);
    pcs.get("")!.off = false;
    await see(page.locator(".connections").getByText(/^No connection: 맥미니, 호스트해치/));
  } },

  "a browser that lets the page store nothing shows the list all the same": { async walk({ page, open }) {
    await page.addInitScript(() => { for (const name of ["localStorage", "indexedDB"]) Object.defineProperty(globalThis, name, { get() { throw new DOMException("denied", "SecurityError"); } }); });
    await open("/next/");
    await page.getByRole("button", { name: "쓰래드리퍼" }).tap();
    deepEqual(await page.locator(".workspace .title").allTextContents(), ["cli-tools", "landing"]);
  } },

  "a cut says nothing while it is short, and never moves a row": { async walk({ page, pcs, open }) {
    await open("/next/");
    await see(page.getByText("landing"));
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
    await see(page.getByText("landing"));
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
