// The same terminals under a real Gboard, real touches and real Chrome, on an emulator of one's own (1080x2400, 420 dpi,
// Korean first, Gboard on two-bulsik). Keys are tapped over adb; the shell on the page keeps what arrived.
//   ANDROID_SERIAL=emulator-5594 bun run/android.ts   writes results/android.json and results/pictures/android-*.png
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { _android, type Page } from "playwright-core";
import type { EngineName } from "../page/engine.ts";
import { buildPages, servePages } from "./serve.ts";

const serial = process.env["ANDROID_SERIAL"];
if (!serial?.startsWith("emulator-")) throw new Error("ANDROID_SERIAL: an emulator of your own");
const adbPath = process.env["ANDROID_ADB"] ?? `${process.env["HOME"]}/Android/Sdk/platform-tools/adb`;
const root = resolve(import.meta.dir, "..");
const only = process.argv[2];
const adb = async (...args: string[]): Promise<string> => { const run = Bun.spawn([adbPath, "-s", serial, ...args], { stdout: "pipe", stderr: "pipe" }); const out = await new Response(run.stdout).text(); await run.exited; return out; };
const ENGINES = (process.env["ENGINES"]?.split(",") ?? ["ovis", "xterm", "wterm", "xterm+input", "wterm+input"]) as EngineName[];

await buildPages();
const server = servePages();
await adb("reverse", `tcp:${server.port}`, `tcp:${server.port}`);
const device = (await _android.devices()).find((one) => one.serial() === serial);
if (!device) throw new Error("no such emulator");
const context = await device.launchBrowser({ hasTouch: true, viewport: null, args: ["--no-first-run", "--disable-fre"] });
const page: Page = await context.newPage();
page.on("pageerror", (error) => console.log("page error:", String(error).slice(0, 200)));

// Gboard's two-bulsik keys on this screen, in device pixels
const keys: Record<string, [number, number]> = {};
const row = (letters: string, x0: number, step: number, y: number): void => { [...letters].forEach((letter, at) => { keys[letter] = [Math.round(x0 + at * step), y]; }); };
row("ㅂㅈㄷㄱㅅㅛㅕㅑㅐㅔ", 59, 107, 1778); row("ㅁㄴㅇㄹㅎㅗㅓㅏㅣ", 112, 107, 1932); row("ㅋㅌㅊㅍㅠㅜㅡ", 218, 107, 2088);
Object.assign(keys, { " ": [593, 2243], "⌫": [994, 2088], "⏎": [994, 2243] });
async function type(sequence: string): Promise<void> {
  for (const key of sequence) { const [x, y] = keys[key]!; await adb("shell", "input", "tap", String(x), String(y)); await Bun.sleep(90); }
  await Bun.sleep(500);
}
const shot = async (name: string): Promise<void> => { await Bun.write(join(root, `results/pictures/android-${name}.png`), await device.screenshot()); };
const keyboardUp = async (): Promise<void> => { for (let i = 0; i < 40; i++) { if (await page.evaluate(() => (visualViewport?.height ?? innerHeight) < 560)) break; await Bun.sleep(100); } await Bun.sleep(500); };
async function open(engine: EngineName): Promise<void> {
  await page.goto(`http://localhost:${server.port}/trial.html`);
  await page.waitForFunction(() => document.documentElement.dataset["ready"] !== undefined);
  await page.evaluate(async (engine) => { await window.trial.open(engine, { phone: true, cols: 47, rows: 20, scrollback: 5000, renderer: "dom" }); Object.assign(window, { shell: window.trial.shell() }); await window.trial.write("한글 프롬프트\r\n$ "); }, engine);
}
const line = () => page.evaluate(() => { const { lines, line } = (window as unknown as { shell: { lines: string[]; line: string } }).shell; return lines.map((text) => `${text}⏎`).join("") + line; });

const TYPED: [name: string, keys: string][] = [
  ["한글, space", "ㅎㅏㄴㄱㅡㄹ "], ["값 becomes 갑사", "ㄱㅏㅂㅅㅏ "], ["Backspace inside a syllable", "ㅎㅏㄴ⌫ㄴㄱㅡㄹ "],
  ["한글, Enter with the syllable open", "ㅎㅏㄴㄱㅡㄹ⏎"], ["Backspace into a sent word", "ㄱㅏㄴㅏㄷㅏ ⌫⌫ㄷㅏ "],
];
/** what the same taps leave in a plain field: Gboard's own corrections are no fault of a terminal */
const plain: Record<string, string> = {};
const results: Record<string, Record<string, string>> = {};
const note = (what: string, engine: string, said: string): void => { (results[what] ??= {})[engine] = said; console.log(`${what.padEnd(40)} ${engine.padEnd(12)} ${said}`); };

{
  // a plain field first: a keyboard that is not set up must not be blamed on a terminal
  await page.goto(`http://localhost:${server.port}/trial.html`);
  await page.evaluate(() => { const box = document.createElement("textarea"); box.id = "control"; box.style.cssText = "position:fixed;top:40px;left:10px;width:300px;height:80px;z-index:9;font-size:16px"; document.body.append(box); });
  await page.locator("#control").tap(); await keyboardUp();
  for (const [name, sequence] of TYPED) {
    await page.evaluate(() => { const box = document.querySelector<HTMLTextAreaElement>("#control")!; box.blur(); box.value = ""; box.focus(); }); await Bun.sleep(400);
    await type(sequence);
    plain[name] = (await page.locator("#control").inputValue()).replaceAll("\n", "⏎");
    note(`types ${name}`, "plain field", JSON.stringify(plain[name]));
  }
  await shot("control");
}
if (!only || only === "type") for (const engine of ENGINES) for (const [name, sequence] of TYPED) {
  await open(engine);
  const box = await page.evaluate(() => window.trial.box());
  await page.touchscreen.tap(box.x + 120, box.y + 60);
  await page.evaluate(() => window.trial.engine().textarea.focus());
  await keyboardUp();
  if (name === TYPED[0]![0]) { await type(sequence.slice(0, 5)); await shot(`typing-${engine.replace("+", "-with-")}`); await type(sequence.slice(5)); } else await type(sequence);
  const got = await line();
  note(`types ${name}`, engine, `${got === plain[name] ? "yes" : "NO"} ${JSON.stringify(got)}`);
}
if (!only || only === "touch") for (const engine of ENGINES.filter((name) => !name.includes("+"))) {
  await open(engine);
  await page.evaluate(async () => { for (let i = 0; i < 300; i++) await window.trial.write(`${i} 줄 word-${i} 한글 단어 more text\r\n`); (document.activeElement as HTMLElement | null)?.blur(); });
  await Bun.sleep(600);
  const ratio = await page.evaluate(() => devicePixelRatio);
  // where the page starts under Chrome's bar
  const top = Number(/statusBars.*?\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(await adb("shell", "dumpsys", "window"))?.[4] ?? 0);
  const box = await page.evaluate(() => ({ ...window.trial.box(), bar: outerHeight - innerHeight }));
  const y = (at: number): string => String(Math.round(top + (box.bar + at) * ratio));
  const from = await page.evaluate(() => window.trial.engine().viewTop());
  await adb("shell", "input", "swipe", "500", y(80), "500", y(280), "250");
  await Bun.sleep(1500);
  const to = await page.evaluate(() => window.trial.engine().viewTop());
  note("a swipe scrolls back", engine, `${to < from - 3 ? "yes" : "NO"} ${from - to} rows`);
  await adb("shell", "input", "swipe", "400", y(150), "400", y(150), "900");
  await Bun.sleep(700);
  const chosen = await page.evaluate(() => ({ own: window.trial.engine().selected(), native: String(getSelection()) }));
  note("a long press selects", engine, `${chosen.own || chosen.native ? "yes" : "NO"} ${JSON.stringify(chosen)}`);
  await shot(`select-${engine}`);
}
if (!only && !process.env["ENGINES"]) {
  const version = async (name: string) => /versionName=(\S+)/.exec(await adb("shell", "dumpsys", "package", name))?.[1];
  writeFileSync(join(root, "results/android.json"), JSON.stringify({ android: (await adb("shell", "getprop", "ro.build.version.release")).trim(), chrome: await version("com.android.chrome"), gboard: await version("com.google.android.inputmethod.latin"), results }, null, 1));
}
await context.close(); await device.close();
await adb("reverse", "--remove", `tcp:${server.port}`);
await server.stop(true);
process.exit(0);
