import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { herdrRpc, sessionSnapshot, tabClose } from "../apps/host/herdr/client.ts";
import type { PaneLayoutSnapshot } from "../packages/protocol/protocol.ts";
import { evenRatios } from "../apps/web/src/lib/evenOut.ts";

/**
 * The palette's Split pane splits down in a pane too narrow for two 80-column halves, as on a portrait
 * page, and right in a wide one; Even out panes then gives every pane of the tab an equal share without
 * closing or moving one, and leaves nothing for a second Even out to change.
 */
export async function checkPaneArrange(page: Page): Promise<void> {
  const until = async (check: () => Promise<boolean>, label: string): Promise<void> => {
    const deadline = Date.now() + 10_000;
    while (!(await check())) {
      assert.ok(Date.now() < deadline, `Timed out: ${label}`);
      await page.waitForTimeout(50);
    }
  };
  const selectedPaneId = () => page.evaluate(() => JSON.parse(sessionStorage.getItem("ovis:selection") ?? "null")?.pane_id as string | undefined);
  const layoutOf = async (tabId: string): Promise<PaneLayoutSnapshot> => {
    const layout = (await sessionSnapshot()).layouts.find((candidate) => candidate.tab_id === tabId);
    assert.ok(layout, `tab ${tabId} has a layout`);
    return layout;
  };
  const runFromPalette = async (label: string): Promise<void> => {
    await page.keyboard.press("ControlOrMeta+Shift+k");
    const palette = page.getByRole("dialog", { name: "Command palette", exact: true });
    await palette.getByRole("searchbox", { name: "Search panes and actions", exact: true }).fill(label);
    await palette.getByRole("option", { name: label, exact: true }).click();
    await palette.waitFor({ state: "hidden" });
  };
  const splitFromPalette = async (tabId: string): Promise<string> => {
    const known = new Set((await layoutOf(tabId)).splits.map((split) => split.id));
    await runFromPalette("Split pane");
    await until(async () => (await layoutOf(tabId)).splits.length === known.size + 1, "Split pane adds a split");
    const added = (await layoutOf(tabId)).splits.filter((split) => !known.has(split.id));
    assert.equal(added.length, 1, "Split pane adds one split and keeps the others");
    return added[0]!.direction;
  };
  const openTab = async (workspaceId: string, label: string): Promise<{ tabId: string; paneId: string }> => {
    const tab = await herdrRpc<{ tab: { tab_id: string }; root_pane: { pane_id: string } }>(
      "tab.create", { workspace_id: workspaceId, label, focus: false });
    tabs.push(tab.tab.tab_id);
    await page.locator(".tab-strip").getByRole("tab", { name: label, exact: true }).click();
    await until(async () => await selectedPaneId() === tab.root_pane.pane_id, `the ${label} tab is open`);
    return { tabId: tab.tab.tab_id, paneId: tab.root_pane.pane_id };
  };

  const before = await selectedPaneId();
  const workspaceId = (await sessionSnapshot()).panes.find((pane) => pane.pane_id === before)?.workspace_id;
  assert.ok(workspaceId, "a pane is selected before the check");
  const viewport = page.viewportSize()!;
  const tabs: string[] = [];
  try {
    await page.setViewportSize({ width: 1000, height: 1600 });
    const portrait = await openTab(workspaceId, "pane arrange portrait");
    for (let n = 0; n < 3; n++) assert.equal(await splitFromPalette(portrait.tabId), "down", "a portrait pane splits down");
    const split = await layoutOf(portrait.tabId);
    assert.notDeepEqual(evenRatios(split), [], "repeated splits leave the rows uneven");

    await runFromPalette("Even out panes");
    await until(async () => evenRatios(await layoutOf(portrait.tabId)).length === 0, "Even out panes leaves nothing to even out");
    const even = await layoutOf(portrait.tabId);
    assert.equal(even.panes.length, 4, "Even out panes keeps every pane");
    const heights = even.panes.map((pane) => pane.rect.height);
    assert.ok(Math.max(...heights) - Math.min(...heights) <= 1, `the rows are within a row of each other: ${heights.join("/")}`);

    await page.setViewportSize({ width: 2400, height: 1000 });
    const wide = await openTab(workspaceId, "pane arrange wide");
    const shownWidth = () => page.evaluate(() => {
      const paneId = JSON.parse(sessionStorage.getItem("ovis:selection") ?? "null")?.pane_id as string | undefined;
      const frame = document.querySelector<HTMLElement>(`.pane-frame:not(.is-hidden)[data-layout-pane="${paneId}"]`);
      return frame?.getBoundingClientRect().width ?? 0;
    });
    const whole = await shownWidth();
    assert.equal(await splitFromPalette(wide.tabId), "right", `a ${whole} px pane, wide enough for two 80-column halves, splits right`);
    await until(async () => { const width = await shownWidth(); return width > 0 && width < whole * 0.6; }, "the selected pane is drawn at half the width");
    const half = await shownWidth();
    assert.equal(await splitFromPalette(wide.tabId), "down", `a ${half} px half, too narrow for two 80-column halves, splits down`);
    console.log("PASS Split pane goes down in a portrait pane and right in a wide one, and Even out panes evens a tab's rows without moving a pane");
  } finally {
    for (const id of tabs) await tabClose(id).catch(() => undefined);
    await page.setViewportSize(viewport);
    await until(async () => await selectedPaneId() === before, "the pane selected before the check is open again").catch(() => undefined);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  }
}
