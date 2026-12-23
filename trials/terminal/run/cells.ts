// Does the screen match cell by cell? Every recording into every engine, in both browsers: what each engine's cells hold
// (against today's engine and against the runtime's own screen), and what is painted in each cell. Writes results/cells.json
// and a picture per recording into results/pictures/: Ovis, xterm.js and wterm side by side, below them what differs.
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright-core";
import type { CellRecord, Dump } from "../page/trial.ts";
import type { Recording } from "../page/recording.ts";
import type { EngineName } from "../page/engine.ts";
import { BROWSERS, ENGINES, launch, openPage, type BrowserName, type Form } from "./browsers.ts";
import { buildPages, servePages } from "./serve.ts";

const root = resolve(import.meta.dir, "..");
const only = process.argv[2];
// "webgl" on a computer with a GPU: only the pictures are written, their names end in -webgl
const renderer = process.argv[3] === "webgl" ? "webgl" : "dom";
const names = readdirSync(join(root, "recordings")).map((file) => file.replace(".json.gz", "")).filter((name) => !name.startsWith("flood") && (!only || name.includes(only)));
const pictures = join(root, "results/pictures");
mkdirSync(pictures, { recursive: true });
await buildPages();
const server = servePages();
const origin = `http://127.0.0.1:${server.port}`;
const recordingOf = async (name: string): Promise<Recording> => JSON.parse(gunzipSync(await Bun.file(join(root, `recordings/${name}.json.gz`)).bytes()).toString()) as Recording;

type Kind = "text" | "width" | "fg" | "bg" | "attributes";
type Candidate = Exclude<EngineName, "ovis">;
interface Painted { cells: number; differ: number; shifted: number; worst: string[] }
interface Against { differ: Record<Kind, number>; examples: string[]; painted: Painted }
interface Row { name: string; browser: BrowserName; cells: number; cursor: Record<string, [number, number]>; against: Record<Candidate, Against>; textAgainstRuntime: Record<string, { lines: number; examples: string[] }>; errors: string[] }
const CANDIDATES = ENGINES.filter((engine): engine is Candidate => engine !== "ovis");

/** a cell nobody can see: blank, its foreground means nothing */
const blank = (cell: CellRecord): boolean => cell.t === " " && !/[usov]/.test(cell.a);
function compare(a: Dump, b: Dump): { cells: number } & Pick<Against, "differ" | "examples"> {
  const differ: Record<Kind, number> = { text: 0, width: 0, fg: 0, bg: 0, attributes: 0 };
  const examples: string[] = [];
  let cells = 0;
  for (let y = 0; y < Math.max(a.cells.length, b.cells.length); y++) for (let x = 0; x < a.cols; x++) {
    const left = a.cells[y]?.[x], right = b.cells[y]?.[x];
    if (!left || !right) continue;
    cells++;
    const nothing = blank(left) && blank(right);
    const found: Kind[] = [];
    if (left.t !== right.t) found.push("text");
    if (left.w !== right.w) found.push("width");
    if (!nothing && left.w > 0 && left.f !== right.f) found.push("fg");
    if (left.w > 0 && left.b !== right.b) found.push("bg");
    if (!nothing && left.w > 0 && left.a !== right.a) found.push("attributes");
    for (const kind of found) differ[kind]++;
    if (found.length > 0 && examples.length < 12) examples.push(`${y},${x} ${found.join("+")}: ${JSON.stringify(left)} | ${JSON.stringify(right)}`);
  }
  return { cells, differ, examples };
}

const clean = (line: string): string => line.normalize("NFC").trimEnd();
/** `lines` are screen rows; hc prints a wrapped line as one, herdr 1's stream has no wrapped rows */
function againstRuntime(screen: string, lines: string[]): { lines: number; examples: string[] } {
  const wanted = screen.split("\n").map(clean), have = lines.map(clean);
  while (wanted.at(-1) === "") wanted.pop();
  while (have.at(-1) === "") have.pop();
  const examples: string[] = [];
  let bad = 0;
  for (let y = 0; y < Math.max(wanted.length, have.length); y++) if ((wanted[y] ?? "") !== (have[y] ?? "")) { bad++; if (examples.length < 6) examples.push(`${y}: runtime ${JSON.stringify(wanted[y] ?? "")} | page ${JSON.stringify(have[y] ?? "")}`); }
  return { lines: bad, examples };
}

/** two pictures of the same grid, cell by cell: how many cells look different, and how many hold the same ink at another place */
async function painted(judge: Page, shots: Buffer[], cell: { width: number; height: number }, scale: number, cols: number, rows: number): Promise<{ results: Painted[]; picture: string }> {
  return judge.evaluate(async ([shots, cellWidth, cellHeight, cols, rows]) => {
    const read = async (data: string) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext("2d", { willReadFrequently: true })!;
      context.drawImage(image, 0, 0);
      return { image, data: context.getImageData(0, 0, image.width, image.height) };
    };
    const [one, ...others] = await Promise.all(shots.map(read)) as [Awaited<ReturnType<typeof read>>, ...Awaited<ReturnType<typeof read>>[]];
    const wide = one.image.width + 20, high = one.image.height + 20;
    const all = new OffscreenCanvas(wide * shots.length - 20, high * 2 - 20);
    const sheet = all.getContext("2d")!;
    sheet.fillStyle = "#fff"; sheet.fillRect(0, 0, all.width, all.height);
    sheet.drawImage(one.image, 0, 0);
    // ink: how far a pixel is from its cell's own corner colour, so a caret or a background does not count as a glyph
    const inkOf = (source: ImageData, x0: number, y0: number, x1: number, y1: number) => {
      const at = (x: number, y: number) => (y * source.width + x) * 4;
      const corner = at(x0, y0);
      let sum = 0, sx = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = at(x, y);
        const ink = Math.abs(source.data[i]! - source.data[corner]!) + Math.abs(source.data[i + 1]! - source.data[corner + 1]!) + Math.abs(source.data[i + 2]! - source.data[corner + 2]!);
        sum += ink; sx += ink * (x - x0);
      }
      return { sum, middle: sum > 0 ? sx / sum : 0 };
    };
    const results = others.map((two, index) => {
    const width = Math.min(one.image.width, two.image.width), height = Math.min(one.image.height, two.image.height);
    const difference = new OffscreenCanvas(width, height).getContext("2d")!;
    const map = difference.createImageData(width, height);
    let cells = 0, differ = 0, shifted = 0;
    const worst: [number, string][] = [];
    for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) {
      const x0 = Math.round(col * cellWidth), x1 = Math.min(width, Math.round((col + 1) * cellWidth)), y0 = Math.round(row * cellHeight), y1 = Math.min(height, Math.round((row + 1) * cellHeight));
      if (x1 <= x0 || y1 <= y0) continue;
      let sum = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = (y * one.data.width + x) * 4, j = (y * two.data.width + x) * 4, k = (y * width + x) * 4;
        const gap = Math.abs(one.data.data[i]! - two.data.data[j]!) + Math.abs(one.data.data[i + 1]! - two.data.data[j + 1]!) + Math.abs(one.data.data[i + 2]! - two.data.data[j + 2]!);
        sum += gap;
        map.data[k] = Math.min(255, gap); map.data[k + 1] = 20; map.data[k + 2] = 30; map.data[k + 3] = 255;
      }
      cells++;
      const mean = sum / ((x1 - x0) * (y1 - y0) * 3);
      if (mean > 12) {
        differ++;
        const a = inkOf(one.data, x0, y0, x1, y1), b = inkOf(two.data, x0, y0, x1, y1);
        if (a.sum > 0 && b.sum > 0 && Math.abs(a.middle - b.middle) > 0.12 * cellWidth) shifted++;
        worst.push([mean, `${row},${col}`]);
      }
    }
    difference.putImageData(map, 0, 0);
    sheet.drawImage(two.image, wide * (index + 1), 0); sheet.drawImage(difference.canvas, wide * (index + 1), high);
    worst.sort((x, y) => y[0] - x[0]);
    return { cells, differ, shifted, worst: worst.slice(0, 10).map(([mean, at]) => `${at} (${Math.round(mean)})`) };
    });
    const bytes = new Uint8Array(await (await all.convertToBlob({ type: "image/webp", quality: 0.8 })).arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return { results, picture: btoa(binary) };
  }, [shots.map((shot) => shot.toString("base64")), cell.width * scale, cell.height * scale, cols, rows] as const);
}

const results: Row[] = [];
async function one(browser: Browser, browserName: BrowserName, judge: Page, name: string): Promise<void> {
  const recording = await recordingOf(name);
  const form: Form = recording.form;
  const errors: string[] = [];
  const shots: Buffer[] = [], dumps: Dump[] = [], texts: string[][] = [], cells: { width: number; height: number }[] = [];
  for (const engine of ENGINES) {
    const page = await openPage(browser, origin, form, errors);
    try {
      await page.setViewportSize({ width: form === "phone" ? 390 : 1280, height: 860 });
      // DOM on every side: this machine has no GPU, and a phone draws DOM rows today
      await page.evaluate(([engine, phone, size, history, renderer]) => window.trial.open(engine, { phone, ...size, scrollback: history, renderer }), [engine, form === "phone", recording.size, recording.runtime === "core" ? 10_000 : 0, renderer] as const);
      await page.evaluate((name) => window.trial.replay(name), name);
      await page.waitForTimeout(400);
      dumps.push(await page.evaluate(() => window.trial.dump()));
      texts.push(await page.evaluate((logical) => window.trial.text(false, logical), recording.runtime === "core"));
      const box = await page.evaluate(() => window.trial.box());
      cells.push({ width: box.width / recording.end.cols, height: box.height / recording.end.rows });
      // the cursor blinks: off for the picture
      await page.addStyleTag({ content: ".ghostty-cursor, .xterm-cursor, .term-cursor { animation: none !important; } .ghostty-cursor { opacity: 1 !important; }" });
      shots.push(await page.screenshot({ clip: { x: Math.max(0, box.x), y: Math.max(0, box.y), width: Math.min(box.width, form === "phone" ? 390 : 1280), height: Math.min(box.height, 860) } }));
    } finally { await page.context().close(); }
  }
  const scale = form === "phone" ? 3 : 2;
  if (cells.some((cell) => Math.abs(cells[0]!.width - cell.width) > 0.02 || Math.abs(cells[0]!.height - cell.height) > 0.02)) errors.push(`cells differ in size: ${JSON.stringify(cells)}`);
  const paint = await painted(judge, shots, cells[0]!, scale, recording.end.cols, recording.end.rows);
  await Bun.write(join(pictures, `${name}-${browserName}${renderer === "webgl" ? "-webgl" : ""}.webp`), Buffer.from(paint.picture, "base64"));
  const against = CANDIDATES.map((engine, index) => { const { differ, examples } = compare(dumps[0]!, dumps[index + 1]!); return [engine, { differ, examples, painted: paint.results[index]! }]; });
  results.push({
    name, browser: browserName, cells: compare(dumps[0]!, dumps[0]!).cells, cursor: Object.fromEntries(ENGINES.map((engine, i) => [engine, dumps[i]!.cursor])), against: Object.fromEntries(against) as Row["against"],
    textAgainstRuntime: Object.fromEntries(ENGINES.map((engine, i) => [engine, againstRuntime(recording.screen, texts[i]!)])), errors: [...new Set(errors)],
  });
}

const judgeBrowser = await launch("chromium");
await Promise.all(BROWSERS.map(async (browserName) => {
  const browser = await launch(browserName);
  const queue = [...names];
  await Promise.all(Array.from({ length: 4 }, async () => {
    const judge = await judgeBrowser.newPage();
    for (let name = queue.shift(); name; name = queue.shift()) await one(browser, browserName, judge, name).catch((error: unknown) => console.error(`FAILED ${name} ${browserName}:`, error));
  }));
  await browser.close();
}));
await judgeBrowser.close();
results.sort((a, b) => a.name.localeCompare(b.name) || a.browser.localeCompare(b.browser));
if (!only) writeFileSync(join(root, "results/cells.json"), JSON.stringify(results, null, 1));
for (const row of results) {
  const sides = CANDIDATES.map((engine) => { const { differ, painted } = row.against[engine]; return `${engine} ${Object.values(differ).join("/")} painted ${painted.differ} shifted ${painted.shifted}`; });
  console.log(`${row.name.padEnd(24)} ${row.browser.padEnd(8)} ${row.cells} | ${sides.join(" | ")} | cursor ${Object.values(row.cursor).join(" ")} | runtime ${Object.values(row.textAgainstRuntime).map(({ lines }) => lines).join(" ")}${row.errors.length ? ` ERRORS ${row.errors.join("; ").slice(0, 200)}` : ""}`);
}
await server.stop(true);
process.exit(0);
