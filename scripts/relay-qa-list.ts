import type { Page } from "playwright-core";

/** An explicit return to My PCs, rather than a new launch from a bare URL. */
export async function visitPcList(page: Page): Promise<void> {
  await page.evaluate(() => history.pushState({ ovisRoute: { visited: true, list: true } }, "", "/"));
  await page.reload({ waitUntil: "domcontentloaded" });
}
