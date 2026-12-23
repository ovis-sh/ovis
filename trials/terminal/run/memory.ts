// What one terminal adds to a page's process with 5,000 lines of history on it: JavaScript, wasm and DOM together (PSS),
// in Chromium on Linux, engines in turn. Writes results/memory.json
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ENGINES, launch, openPage, type Form, FORMS } from "./browsers.ts";
import { buildPages, servePages } from "./serve.ts";

const ROUNDS = 5;
await buildPages();
const server = servePages();
const added: Record<string, number[]> = {};
async function one(engine: (typeof ENGINES)[number], form: Form): Promise<void> {
  // a browser each: a page in a warm browser shares what the last one left
  const browser = await launch("chromium");
  const page = await openPage(browser, `http://127.0.0.1:${server.port}`, form);
  const own = await page.context().newCDPSession(page), all = await browser.newBrowserCDPSession();
  const size = async (): Promise<number> => {
    await own.send("HeapProfiler.collectGarbage"); await own.send("HeapProfiler.collectGarbage"); await page.waitForTimeout(400);
    const { processInfo } = await all.send("SystemInfo.getProcessInfo");
    return Math.max(...processInfo.filter(({ type }) => type === "renderer").map(({ id }) => { try { return Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${id}/smaps_rollup`, "utf8"))?.[1] ?? 0) / 1024; } catch { return 0; } }));
  };
  await page.evaluate(() => window.trial.recordingOf("history-desktop-core").then(() => undefined));
  const before = await size();
  await page.evaluate(async ([engine, phone]) => { await window.trial.open(engine, { phone, cols: phone ? 47 : 120, rows: phone ? 40 : 36, scrollback: 10_000, renderer: "dom" }); await window.trial.replay("history-desktop-core", false, true); }, [engine, form === "phone"] as const);
  await page.waitForTimeout(500);
  (added[`${form} ${engine}`] ??= []).push(await size() - before);
  await browser.close();
}
for (let round = 0; round < ROUNDS; round++) await Promise.all(FORMS.map(async (form) => { for (const engine of round % 2 ? [...ENGINES].reverse() : ENGINES) await one(engine, form); }));
const medians = Object.fromEntries(Object.entries(added).map(([name, list]) => [name, { mb: Math.round([...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]! * 10) / 10, runs: list.map((mb) => Math.round(mb * 10) / 10) }]));
writeFileSync(join(resolve(import.meta.dir, ".."), "results/memory.json"), JSON.stringify(medians, null, 1));
for (const [name, { mb, runs }] of Object.entries(medians)) console.log(name.padEnd(14), mb, "MB", runs.join(" "));
await server.stop(true);
process.exit(0);
