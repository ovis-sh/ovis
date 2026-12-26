import { equal, match, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import { gone, see, until, type Ways } from "./ways.ts";

const DESK = { size: { width: 1300, height: 900 }, device: { platform: "Linux x86_64", touch: 0 } };
const sheet = (page: Page): Locator => page.getByRole("dialog", { name: "Settings", exact: true });
/** Opens the folds of a page of the settings, where a row may wait. */
const unfolded = async (page: Page): Promise<void> => {
  await see(sheet(page).locator("details").first());
  await sheet(page).locator("details").evaluateAll((all) => { for (const one of all) one.setAttribute("open", ""); });
};
const rowOf = (page: Page, title: string): Locator => page.locator(".agents li > div").filter({ has: page.locator(".title", { hasText: title }) });
const ringOf = (row: Locator): Locator => row.getByRole("img", { name: /^Context / });
/** Whether it is drawn in the colour that has this name. */
const inked = (what: Locator, name: string): Promise<boolean> => what.evaluate((one, name) => {
  const probe = Object.assign(document.createElement("i"), { className: name }), same = (one.append(probe), getComputedStyle(one.parentElement!).color !== "" && getComputedStyle(one).color === getComputedStyle(probe).color);
  probe.remove();
  return same;
}, name);

export const AGENT_WAYS: Ways = {
  "each agent's row has how much of its context is left once somebody turned that on, in red where that is little": { ...DESK, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", context: { used: 124_000, window: 200_000 } });
    pc.change("export", { context: { used: 160_000, window: 200_000 } });
    pc.change("refund", { context: { used: 158_000, window: 200_000 } });
    pcs.get("mini")!.change("flag", { context: { used: 40_000, window: 1_000_000 } });
    await open("/next/pane/pay");
    const pay = rowOf(page, "결제 중복 막기"), retry = rowOf(page, "재시도 테스트"), all = page.locator(".agents").getByRole("img", { name: /^Context / });
    await see(pay);
    equal(await all.count(), 0);
    await open("/next/settings/appearance");
    await unfolded(page);
    const turn = sheet(page).getByRole("switch", { name: "Context left on agent rows" });
    equal(await turn.getAttribute("aria-checked"), "false");
    await turn.click();
    equal(await page.evaluate("localStorage.getItem('ovis:sidebar-context')"), "true");
    // the list behind the settings has them at once
    await until(async () => await page.locator(".agents [aria-label^='Context ']").count() === 4);
    await open("/next/pane/pay");
    await see(ringOf(pay));
    equal(await ringOf(pay).getAttribute("aria-label"), "Context 38% left · 124k of 200k tokens");
    // so does whoever rests on the row, and a screen reader with the name of the agent
    match((await pay.getByRole("link").getAttribute("title"))!, /\nContext 38% left · 124k of 200k tokens/);
    await see(page.locator(".agents").getByRole("link", { name: /^결제 중복 막기.*Context 38% left/ }));
    equal(await ringOf(rowOf(page, "--retry 옵션")).getAttribute("aria-label"), "Context 96% left · 40k of 1M tokens");
    // 20% is little, 21% is not yet
    ok(await inked(ringOf(rowOf(page, "내보내기 버튼")), "text-blocked"));
    ok(await inked(ringOf(rowOf(page, "환불 단추 만들기")), "text-notice"));
    ok(await inked(ringOf(pay), "text-dim"));
    // of one whose size nobody knows there is none, and its row moves nothing as it is known
    equal(await ringOf(retry).count(), 0);
    const time = retry.locator("small").last(), { x } = (await time.boundingBox())!;
    pc.change("retry", { context: { used: 10_000, window: 200_000 } });
    await see(ringOf(retry));
    equal((await time.boundingBox())!.x, x);
    pc.change("retry", { context: undefined });
    await gone(ringOf(retry));
    // another window of this browser turned it off
    await page.evaluate(() => { localStorage.setItem("ovis:sidebar-context", "false"); dispatchEvent(new StorageEvent("storage", { key: "ovis:sidebar-context" })); });
    await until(async () => await all.count() === 0);
  } },

  "a phone's list has the context left as well, and says none of a PC that is away": { async walk({ page, pc, pcs, open }) {
    await page.addInitScript(() => localStorage.setItem("ovis:sidebar-context", "true"));
    pc.gone("question:q1");
    pc.change("pay", { context: { used: 170_000, window: 200_000 } });
    pcs.get("mini")!.change("flag", { context: { used: 40_000, window: 1_000_000 } });
    await open("/next/");
    const all = page.locator(".agents").getByRole("img", { name: /^Context / });
    await until(async () => await all.count() === 2);
    // nothing of the row is wider than the phone
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    pcs.get("mini")!.off = true;
    pcs.get("mini")!.cut();
    await until(async () => await all.count() === 1);
  } },
};
