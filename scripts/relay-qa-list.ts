import type { Page } from "playwright-core";

/** An explicit return to My PCs, rather than a new launch from a bare URL. */
export async function visitPcList(page: Page): Promise<void> {
  // Set the entry on the destination: a still-starting PC app can rewrite its own address before a reload.
  await page.addInitScript(() => {
    if (location.pathname === "/" && location.search === "?qa-pc-list") {
      history.replaceState({ ovisRoute: { visited: true, list: true } }, "", "/");
    }
  });
  await page.goto(new URL("/?qa-pc-list", page.url()).href, { waitUntil: "domcontentloaded" });
}
