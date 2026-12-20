import assert from "node:assert/strict";
import panes from "../apps/web/site/demo/fixtures/panes.json";
import { appFaces } from "./app-faces.ts";
import { withDemoBrowser } from "./demo-browser.ts";

await withDemoBrowser({ tempPrefix: "ovis-square-tabs-", prefix: "/" }, async (demo) => {
  for (const [corners, layout] of [
    ["rounded", "header"], ["rounded", "split"],
    ["square", "header"], ["square", "split"], ["square", "touch header"],
  ] as const) {
    const split = layout === "split";
    const label = `${corners} ${layout}`;
    await demo.openPage({
      url: `${demo.baseUrl}?pane=${encodeURIComponent(panes.api)}`,
      viewport: { width: 1280, height: 900 },
      contextOptions: { hasTouch: layout === "touch header" },
      storage: { "ovis:corners": JSON.stringify(corners), [`ovis:view:${panes.web}`]: "terminal" },
      beforeGoto: async (page) => {
        if (split) await page.addInitScript((paneId) => {
          sessionStorage.setItem("ovis:split", JSON.stringify({ other: { machineId: "local", paneId }, bSide: "right", active: "a" }));
        }, panes.web);
      },
      waitForLive: true,
      checkErrors: label,
    }, async ({ page }) => {
      const strips = page.locator(split ? ".browser-tabs .tab-strip" : ".header-tabs .tab-strip");
      await strips.last().locator(".tab-strip-add").waitFor();
      await appFaces(page);
      assert.equal(await page.evaluate(() => document.documentElement.dataset["corners"]), corners);
      const rows = await strips.evaluateAll((strips) => strips.map((strip) => {
        const tab = strip.querySelector(".tab-strip-item.is-active")!.getBoundingClientRect();
        const add = strip.querySelector(".tab-strip-add")!.getBoundingClientRect();
        const pane = (strip.closest(".pane-slot") ?? document).querySelector(".pane-frame.is-current")!;
        const frame = pane.getBoundingClientRect();
        return {
          offset: add.top + add.height / 2 - (tab.top + tab.height / 2),
          topInset: tab.top - strip.getBoundingClientRect().top,
          gap: frame.top - tab.bottom,
          inset: tab.left - frame.left,
          border: getComputedStyle(pane).borderTopWidth,
        };
      }));
      assert.equal(rows.length, split ? 2 : 1, label);
      for (const row of rows) {
        assert.ok(Math.abs(row.offset) <= 1, `${label}: add button is ${row.offset}px off centre`);
        if (corners === "square") {
          assert.ok(row.topInset >= 0, `${label}: active tab starts ${row.topInset}px from the strip top`);
          assert.equal(row.gap, 0, `${label}: the active tab meets the pane`);
          assert.equal(row.inset, 0, `${label}: the first tab lines up with the pane`);
          assert.equal(row.border, "0px", `${label}: no rule separates the tab from the pane`);
        }
      }
    });
    console.log(`PASS ${label}: tab and add button alignment`);
  }
});
