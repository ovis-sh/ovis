import { availableParallelism } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { type Browser, chromium, type Page, webkit } from "playwright-core";
import { type ScriptedPc, serve } from "./server.ts";
import { shop } from "./shop.ts";
import { MENU_WAYS } from "./ways.menus.ts";
import { RECORDED_WAYS } from "./ways.recorded.ts";
import { TERMINAL_WAYS } from "./ways.terminal.ts";
import { THUMB_WAYS } from "./ways.thumb.ts";
import { type Ways, WAYS } from "./ways.ts";
import { TYPING_WAYS } from "./ways.typing.ts";

/**
 * `bun next/ways/run.ts [word…]`: every way of ways.ts whose name has the words, on Chromium and WebKit at the size of a
 * phone, against the built client (`bun run build`) and scripted PCs, once with these screens beside today's and once
 * with a PC that opens them first (next/protocol/first.ts). OVIS_WAYS_BROWSER names one of the two browsers,
 * and OVIS_WAYS_PART=1/2 is the first half of the ways.
 */
export interface Way {
  page: Page;
  /** The PC the page comes from; `pcs` has the others. */
  pc: ScriptedPc;
  pcs: Map<string, ScriptedPc>;
  /** The PC opens these screens first. */
  first: boolean;
  open: (path?: string) => Promise<void>;
}

const DIST = join(import.meta.dirname, "../../dist");
const LIMIT_MS = 20_000;
/** What WebKit reports though the page did nothing wrong: a request that a reload ended, and heights that settle a frame later. */
const NOISE = /access control checks|ResizeObserver loop/;
/**
 * So many bytes (gzip) may come before the page shows anything: the page, what it starts with, and its style. What only
 * some screens need is fetched later (next/client/later.ts); 154,500 on 24 December 2026.
 */
const FIRST_LOAD_MOST = 164_000;
async function firstLoad(): Promise<number> {
  const page = await Bun.file(join(DIST, "next/index.html")).text();
  const sizes = (links: RegExp): Promise<number[]> => Promise.all([...page.matchAll(links)].map(async ([, path]) => gzipSync(await Bun.file(join(DIST, path!)).bytes()).length));
  // a page fetches the words of one language
  const files = await sizes(/<(?:script|link rel="(?:stylesheet|modulepreload)")[^>]*(?:src|href)="([^"]+)"/g), words = Math.max(...await sizes(/<link rel="words"[^>]*href="([^"]+)"/g));
  return [...files, words].reduce((sum, size) => sum + size, gzipSync(page).length);
}
const words = process.argv.slice(2);
const ways = Object.entries({ ...WAYS, ...TERMINAL_WAYS, ...TYPING_WAYS, ...MENU_WAYS, ...THUMB_WAYS, ...RECORDED_WAYS }).flatMap(([name, way]) => [{ name, way, first: false }, { name: `${name}, these screens first`, way, first: true }])
  .filter(({ name }) => words.every((word) => name.includes(word)));
const only = process.env["OVIS_WAYS_BROWSER"];
if (!["chromium", "webkit", undefined].includes(only)) throw new Error("OVIS_WAYS_BROWSER is chromium, webkit, or both without it");
const browsers = ([["chromium", chromium], ["webkit", webkit]] as const).filter(([name]) => (only ?? name) === name);
const [part, parts] = /^([1-9]\d*)\/([1-9]\d*)$/.exec(process.env["OVIS_WAYS_PART"] ?? "1/1")?.slice(1).map(Number) ?? [];
if (!part || !parts || part > parts) throw new Error("OVIS_WAYS_PART is 1/2, 2/2 and the like, or all of them without it");
/** Of each engine; more than the processor has room for, and taps come late. */
const AT_ONCE = Math.min(6, Math.ceil(availableParallelism() / browsers.length));

async function walk(browser: Browser, way: Ways[string], first: boolean): Promise<void> {
  const pcs = shop(), server = serve(() => pcs, DIST, 0, first);
  const { device } = way, touch = device?.touch !== 0;
  const context = await browser.newContext({ viewport: way.size ?? { width: 390, height: 844 }, hasTouch: touch, isMobile: touch, locale: "en-US", ...device?.userAgent ? { userAgent: device.userAgent } : {} });
  if (device) await context.addInitScript(({ platform, touch }) => {
    Object.defineProperty(navigator, "platform", { get: () => platform });
    Object.defineProperty(navigator, "maxTouchPoints", { get: () => touch });
  }, device);
  const faults: string[] = [];
  try {
    const page = await context.newPage();
    // a CI runner opens a dozen pages at once, and then a tap alone can take five seconds
    page.setDefaultTimeout(10_000);
    page.on("pageerror", (error) => { if (!NOISE.test(error.message)) faults.push(String(error)); });
    const walked = way.walk({ page, first, pc: pcs.get("")!, pcs, open: async (path = "/next/pane/pay") => { await page.goto(server.url.origin + path); } });
    await Promise.race([walked, Bun.sleep(LIMIT_MS).then(() => { throw new Error(`Took more than ${LIMIT_MS / 1000} s`); })]);
    if (faults.length > 0) throw new Error(faults.join("\n"));
  } finally {
    await context.close();
    await server.stop(true);
  }
}

let failed = 0, walked = 0;
const began = performance.now();
await Promise.all(browsers.map(async ([engine, type]) => {
  const browser = await type.launch(engine === "chromium" && process.env["CHROME_PATH"] ? { executablePath: process.env["CHROME_PATH"] } : {});
  const queue = ways.filter(({ way: { on } }) => (on ?? engine) === engine).filter((_, i) => i % parts === part - 1);
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { name, way, first } = next, start = performance.now();
      const fault = await walk(browser, way, first).then(() => null, (error: unknown) => error instanceof Error ? error : new Error(JSON.stringify(error)));
      walked += 1;
      if (fault) failed += 1;
      console.log(`${fault ? "FAIL" : "ok  "} ${engine.padEnd(8)} ${name} (${((performance.now() - start) / 1000).toFixed(1)} s)${fault ? `\n${fault.stack}` : ""}`);
    }
  }));
  await browser.close();
}));
const loads = await firstLoad();
if (loads > FIRST_LOAD_MOST) failed += 1;
console.log(`${loads > FIRST_LOAD_MOST ? "FAIL" : "ok  "} the first load is ${loads} bytes, at most ${FIRST_LOAD_MOST}`);
console.log(`${walked} walked, ${failed} failed, ${((performance.now() - began) / 1000).toFixed(1)} s`);
process.exit(failed > 0 || walked === 0 ? 1 : 0);
