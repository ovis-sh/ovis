import type { Page } from "playwright-core";

export async function applyComposerZoom(page: Page, zoom: number, short: boolean, label: string): Promise<void> {
  // A Playwright wait can time out and still await cancellation code in the stalled
  // renderer. Keep the deadline in this process, including the request to set zoom.
  const deadline = AbortSignal.timeout(10_000);
  const expired = Promise.withResolvers<never>();
  const onDeadline = () => expired.reject(new Error(`${label}: composer did not reflow within 10 s`));
  deadline.addEventListener("abort", onDeadline, { once: true });
  try {
    await Promise.race([expired.promise, (async () => {
      await page.evaluate((scale) => { document.documentElement.style.zoom = String(scale); }, zoom);
      const ready = await page.waitForFunction(({ scale, fitsVertically }) => {
        const box = document.querySelector<HTMLTextAreaElement>("textarea.composer-text");
        const measure = document.querySelector<HTMLTextAreaElement>("textarea.composer-measure");
        return Number(getComputedStyle(document.documentElement).zoom) === scale
          && box !== null && measure !== null && box.clientWidth > 0
          && Number.parseFloat(box.style.height) === measure.scrollHeight
          && box.scrollWidth <= box.clientWidth + 1
          && (!fitsVertically || box.scrollHeight <= box.clientHeight + 1);
      }, { scale: zoom, fitsVertically: short }, { timeout: 5_000 });
      await ready.dispose();
    })()]);
  } catch (cause) {
    throw new Error(`${label}: failed waiting for the composer to reflow`, { cause });
  } finally {
    deadline.removeEventListener("abort", onDeadline);
  }
}
