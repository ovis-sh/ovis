// Frame time, main-thread time, memory and start time, engine against engine in turn on the same machine.
//   bun run/perf.ts --browser chromium --form phone [--renderer dom] [--rounds 5] [--channel chrome] [--no-build] [--out results/x.json]
import { readFileSync, writeFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import type { EngineName } from "../page/engine.ts";
import { ENGINES, launch, openPage, type BrowserName, type Form } from "./browsers.ts";
import { buildPages, servePages, warm } from "./serve.ts";

const { values } = parseArgs({ options: {
  browser: { type: "string", default: "chromium" }, form: { type: "string", default: "desktop" }, renderer: { type: "string", default: "dom" }, rounds: { type: "string", default: "5" },
  channel: { type: "string" }, "no-build": { type: "boolean", default: false }, out: { type: "string" }, panes: { type: "string", default: "12" }, headed: { type: "boolean", default: false }, only: { type: "string" },
} });
const browserName = values.browser as BrowserName, form = values.form as Form, renderer = values.renderer as "dom" | "webgl" | "auto";
const ROUNDS = Number(values.rounds), THROTTLE = form === "phone" ? 4 : 1;
const root = resolve(import.meta.dir, "..");
if (!values["no-build"]) await buildPages();
if (!values.only || values.only === "start") await warm();
const server = servePages();
const origin = `http://127.0.0.1:${server.port}`;
const median = (list: number[]): number => { const sorted = list.filter(Number.isFinite).sort((a, b) => a - b); return sorted.length ? sorted[Math.floor(sorted.length / 2)]! : Number.NaN; };

type Sample = Record<string, number | string>;
const samples: Record<string, Record<EngineName, Sample[]>> = {};
const keep = (scene: string, engine: EngineName, sample: Sample): void => { (samples[scene] ??= Object.fromEntries(ENGINES.map((name) => [name, []])) as unknown as Record<EngineName, Sample[]>)[engine].push(sample); };

async function metrics(cdp: CDPSession | null): Promise<Record<string, number>> {
  if (!cdp) return {};
  return Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value]));
}
/** the page's own process, in MB: JavaScript heap, wasm and DOM together. Linux only */
async function processMemory(browser: Browser, page: Page): Promise<number> {
  if (process.platform !== "linux" || browserName !== "chromium") return Number.NaN;
  const cdp = await browser.newBrowserCDPSession();
  const own = await page.context().newCDPSession(page);
  await own.send("HeapProfiler.collectGarbage"); await own.send("HeapProfiler.collectGarbage");
  await page.waitForTimeout(200);
  const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
  await cdp.detach(); await own.detach();
  const sizes = processInfo.filter(({ type }) => type === "renderer").map(({ id }) => { try { return Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${id}/smaps_rollup`, "utf8"))?.[1] ?? 0) / 1024; } catch { return 0; } });
  return Math.max(...sizes);
}

const open = async (): Promise<Browser> => values.channel ? chromium.launch({ channel: values.channel, headless: !values.headed }) : launch(browserName);
const size = form === "phone" ? { cols: 47, rows: 40 } : { cols: 120, rows: 36 };
// Ovis keeps 10 MB of history (page/ovis.ts), the others count rows: as many as those 10 MB held of the flood
const HISTORY = form === "phone" ? 23_500 : 10_000;

async function measure(engine: EngineName, scene: string, name: string, mode: "flood" | "live"): Promise<void> {
  const browser = await open();
  try {
    const errors: string[] = [];
    const page = await openPage(browser, origin, form, errors);
    const cdp = browserName === "chromium" ? await page.context().newCDPSession(page) : null;
    await cdp?.send("Performance.enable");
    await page.evaluate((name) => window.trial.recordingOf(name).then(() => undefined), name);
    const empty = await processMemory(browser, page);
    if (cdp && THROTTLE > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE });
    const opened = await page.evaluate(([engine, phone, size, scrollback, renderer]) => window.trial.open(engine, { phone, ...size, scrollback, renderer }), [engine, form === "phone", size, engine === "ovis" ? 10_000 : HISTORY, renderer] as const);
    // the first frames compile and rasterize: not what is measured here
    await page.evaluate(() => window.trial.write("ready 한글\r\n")); await page.waitForTimeout(300);
    const before = await metrics(cdp);
    const timing = await page.evaluate(([name, mode]) => window.trial[mode](name, 3500), [name, mode] as const);
    const after = await metrics(cdp);
    if (cdp && THROTTLE > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    const busy = (key: string): number => cdp ? (after[key]! - before[key]!) * 1000 : Number.NaN;
    keep(scene, engine, { ...timing, renderer: opened.renderer, taskMs: busy("TaskDuration"), scriptMs: busy("ScriptDuration"), layoutMs: busy("LayoutDuration") + busy("RecalcStyleDuration"), memoryMb: (await processMemory(browser, page)) - empty, load: loadavg()[0]!, errors: errors.join("; ").slice(0, 200) });
  } finally { await browser.close(); }
}

/** a page with this engine alone, nothing cached: on a phone over a 4G link (150 ms, 9 Mbit/s) with a 4 times slower CPU */
async function start(engine: EngineName): Promise<void> {
  const browser = await open();
  try {
    const context = await browser.newContext(form === "phone" ? { viewport: { width: 390, height: 760 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    if (browserName === "chromium" && form === "phone") {
      const cdp = await context.newCDPSession(page);
      await cdp.send("Network.enable");
      await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: 9e6 / 8, uploadThroughput: 3e6 / 8 });
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE });
    }
    await page.goto(`${origin}/start-${engine}.html?compressed`);
    await page.waitForFunction(() => "started" in window, undefined, { timeout: 60_000 });
    keep("start", engine, await page.evaluate(() => (window as unknown as { started: Sample }).started));
  } finally { await browser.close(); }
}

/** many panes of agents redrawing at once, as a computer's Ovis shows them */
async function manyPanes(engine: EngineName): Promise<void> {
  const browser = await open();
  try {
    const errors: string[] = [];
    const page = await openPage(browser, origin, "desktop", errors);
    if (Number(values.panes) > 12) await page.setViewportSize({ width: 1920, height: 1200 });
    const cdp = browserName === "chromium" ? await page.context().newCDPSession(page) : null;
    await cdp?.send("Performance.enable");
    await page.evaluate(() => window.trial.recordingOf("redraw-phone-core").then(() => undefined));
    const before = await metrics(cdp);
    const timing = await page.evaluate(([engine, renderer, count]) => window.trial.panes(engine, count, { phone: false, cols: 40, rows: 14, scrollback: 1000, renderer }, "redraw-phone-core", 3000), [engine, renderer, Number(values.panes)] as const);
    const after = await metrics(cdp);
    keep("panes", engine, { ...timing, taskMs: cdp ? (after["TaskDuration"]! - before["TaskDuration"]!) * 1000 : Number.NaN, load: loadavg()[0]!, errors: errors.join("; ").slice(0, 200) });
  } finally { await browser.close(); }
}

const scenes: [string, () => (engine: EngineName) => Promise<void>][] = [
  ["start", () => start],
  ["flood core", () => (engine) => measure(engine, "flood core", `flood-${form}-core`, "flood")],
  ["flood herdr1", () => (engine) => measure(engine, "flood herdr1", `flood-${form}-herdr1`, "flood")],
  ["redraw 30/s", () => (engine) => measure(engine, "redraw 30/s", `redraw-${form}-core`, "live")],
  ...(form === "desktop" ? [["panes", () => manyPanes] as [string, () => (engine: EngineName) => Promise<void>]] : []),
  ["claude", () => (engine) => measure(engine, "claude", `claude-${form}-core`, "live")],
];
try {
  for (let round = 0; round < ROUNDS; round++) for (const [scene, run] of scenes) {
    if (values.only && !scene.startsWith(values.only)) continue;
    if (["redraw 30/s", "claude", "panes"].includes(scene) && round >= 3) continue;
    for (const engine of round % 2 ? [...ENGINES].reverse() : ENGINES) await run()(engine).catch((error: unknown) => console.error(`FAILED ${scene} ${engine}:`, String(error).slice(0, 400)));
  }
} finally { await server.stop(true); }

const summary: Record<string, Record<string, Record<string, number | string>>> = {};
for (const [scene, sides] of Object.entries(samples)) for (const engine of ENGINES) {
  const list = sides[engine];
  const row: Record<string, number | string> = { runs: list.length };
  for (const key of Object.keys(list[0] ?? {})) {
    const at = list.map((sample) => sample[key]!);
    row[key] = typeof at[0] === "number" ? Math.round(median(at as number[]) * 10) / 10 : [...new Set(at)].join(",");
  }
  (summary[scene] ??= {})[engine] = row;
}
const label = `${browserName}${values.channel ? `(${values.channel})` : ""} ${form} ${renderer} on ${cpus()[0]?.model}`;
console.log(label);
for (const [scene, sides] of Object.entries(summary)) for (const engine of ENGINES) console.log(scene.padEnd(13), engine.padEnd(6), JSON.stringify(sides[engine]));
if (values.out) writeFileSync(join(root, values.out), JSON.stringify({ label, summary, samples }, null, 1));
process.exit(0);
