export interface RenderSample {
  readonly paintMs: number;
  readonly longTaskMs: number;
}

/** Settles in the frame after the one in which `marker` stands in the terminal, with that time and the long tasks until then, on the clock the bench shares. */
export async function markerShown({ marker, timeoutMs }: { readonly marker: string; readonly timeoutMs: number }): Promise<{ at: number; longTasks: { start: number; end: number }[] }> {
  if (!PerformanceObserver.supportedEntryTypes.includes("longtask")) throw new Error("Browser does not report long tasks");
  const entries: PerformanceEntry[] = [];
  const observer = new PerformanceObserver((list) => entries.push(...list.getEntries()));
  observer.observe({ type: "longtask" });
  const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  try {
    const deadline = performance.now() + timeoutMs;
    while (!document.querySelector("section.terminal")?.textContent?.includes(marker)) {
      if (performance.now() >= deadline) throw new Error(`The terminal did not show ${marker}`);
      await frame();
    }
    // rAF runs before paint. Give the frame with the marker a chance to present.
    await frame();
    const at = performance.timeOrigin + performance.now();
    entries.push(...observer.takeRecords());
    return { at, longTasks: entries.map(({ startTime, duration }) => ({ start: performance.timeOrigin + startTime, end: performance.timeOrigin + startTime + duration })) };
  } finally {
    observer.disconnect();
  }
}
