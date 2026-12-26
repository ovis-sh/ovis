// What reaches the shell when a person types with each device's input method. The Safari, iPad, iPhone, SwiftKey and Linux
// sequences were recorded on real devices (scripts/terminal-*-ime-regression.ts name them) and are replayed as events; the
// Chromium ones go through the browser's own composition (CDP). The shell on the page keeps the line, so a terminal may
// correct itself with DEL. Writes results/typing.json and a picture of a syllable while it is composed.
//   bun run/typing.ts [name filter]
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { BrowserContextOptions, CDPSession, Page } from "playwright-core";
import type { EngineName } from "../page/engine.ts";
import { launch, type BrowserName } from "./browsers.ts";
import { buildPages, servePages } from "./serve.ts";

const root = resolve(import.meta.dir, "..");
const only = process.argv[2];
const ENGINES: EngineName[] = ["ovis", "xterm", "wterm", "xterm-beta", "xterm+input", "wterm+input"];

/** an edit the browser makes: its type, the text it puts in, and how many characters before the caret that text replaces */
type Edit = [type: string, data: string, back: number];
interface Key { key: string; keyCode: number; press?: string | false; edits: Edit[]; order?: "edits first" | "keydown first" }
type Step = Key | { real: string } | { compose: string[]; commit: string | null } | { edits: Edit[] } | { again: string };
const real = (key: string): Step => ({ real: key });

// Safari on a Mac: the edit first, then its keydown 229; no composition events
const safari = (...parts: string[]): Step[] => parts.map((part, at) => ({ key: part, keyCode: 229, order: "edits first", edits: [[at === 0 ? "insertText" : "insertReplacementText", part, at === 0 ? 0 : 1]] }));
const safariBack = (left: string): Step => ({ key: "Backspace", keyCode: 229, order: "edits first", edits: [left ? ["insertReplacementText", left, 1] : ["deleteContentBackward", "", 1]] });
// iPadOS and iOS: a printable keydown and keypress for each jamo, then delete and insert; no composition events
const CODES: Record<string, number> = { "ㅎ": 71, "ㅏ": 75, "ㄴ": 83, "ㄱ": 82, "ㅡ": 77, "ㄹ": 70, "ㅇ": 68, "ㅁ": 65 };
const jamo = (keys: string, results: string[], phone: boolean): Step[] => [...keys].map((key, at) => ({ key, keyCode: phone ? 0 : CODES[key] ?? 65, press: key, order: "keydown first",
  edits: at === 0 ? [["insertText", results[0]!, 0]] : [["deleteContentBackward", "", 1], ["insertText", results[at]!, 0]] }));
const dictated = ["thi", "this", "this is", "this is a test", "This is a test."];
const dictation = (withKey: boolean): Step[] => dictated.map((text, at) => { const edits: Edit[] = [["insertReplacementText", text, at === 0 ? 0 : dictated[at - 1]!.length]]; return withKey ? { key: "Unidentified", keyCode: 229, order: "edits first", edits } : { edits }; });
const whole = (text: string): Step => ({ key: text, keyCode: 0, press: text, order: "keydown first", edits: [["insertText", text, 0]] });
// SwiftKey: letters as plain edits, then a composition over the word before the caret
const letters = (text: string): Step => ({ edits: [...text].map((letter): Edit => ["insertText", letter, 0]) });
const pick = (key: string, keyCode: number, candidate: string): Step => ({ key, keyCode, press: candidate, order: "keydown first", edits: [["insertText", candidate, 0]] });

interface Device { browser: BrowserName; context: BrowserContextOptions; platform: string; touch: number }
const desktop = { viewport: { width: 1000, height: 640 }, deviceScaleFactor: 2 }, phone = { viewport: { width: 390, height: 760 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true };
const DEVICES: Record<string, Device> = {
  "Mac Safari": { browser: "webkit", platform: "MacIntel", touch: 0, context: { ...desktop, userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6.2 Safari/605.1.15" } },
  "iPad Safari": { browser: "webkit", platform: "MacIntel", touch: 5, context: { ...phone, viewport: { width: 1000, height: 700 }, userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15" } },
  "iPhone Safari": { browser: "webkit", platform: "iPhone", touch: 5, context: { ...phone, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1" } },
  "Android Chrome": { browser: "chromium", platform: "Linux armv81", touch: 5, context: { ...phone, userAgent: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36" } },
  "Desktop Chrome": { browser: "chromium", platform: "Linux x86_64", touch: 0, context: desktop },
};
interface Case { device: string; name: string; steps: Step[]; expected: string }
const CASES: Case[] = [
  { device: "Mac Safari", name: "한글, space", steps: [...safari("ㅎ", "하", "한"), ...safari("ㄱ", "그", "글"), real("Space")], expected: "한글 " },
  { device: "Mac Safari", name: "값 becomes 갑사", steps: [...safari("ㄱ", "가", "갑", "값"), safariBack("갑"), ...safari("사"), real("Space")], expected: "갑사 " },
  { device: "Mac Safari", name: "한, Enter", steps: [...safari("ㅎ", "하", "한"), real("Enter")], expected: "한⏎" },
  { device: "Mac Safari", name: "Backspace inside a syllable", steps: [...safari("ㅎ", "하", "한"), safariBack("하"), safariBack("ㅎ"), safariBack(""), real("a")], expected: "a" },
  { device: "Mac Safari", name: "dictation corrects itself", steps: [...dictation(true), real("Enter")], expected: "This is a test.⏎" },
  { device: "iPad Safari", name: "abc한글, space", steps: [real("a"), real("b"), real("c"), ...jamo("ㅎㅏㄴ", ["ㅎ", "하", "한"], false), ...jamo("ㄱㅡㄹ", ["ㄱ", "그", "글"], false), real("Space")], expected: "abc한글 " },
  { device: "iPad Safari", name: "한, Enter", steps: [...jamo("ㅎㅏㄴ", ["ㅎ", "하", "한"], false), real("Enter")], expected: "한⏎" },
  { device: "iPad Safari", name: "dictation corrects itself", steps: [...dictation(false), real("Enter")], expected: "This is a test.⏎" },
  { device: "iPhone Safari", name: "한글, space", steps: [...jamo("ㅎㅏㄴ", ["ㅎ", "하", "한"], true), ...jamo("ㄱㅡㄹ", ["ㄱ", "그", "글"], true), real("Space")], expected: "한글 " },
  { device: "iPhone Safari", name: "한, Enter", steps: [...jamo("ㅎㅏㄴ", ["ㅎ", "하", "한"], true), real("Enter")], expected: "한⏎" },
  { device: "iPhone Safari", name: "dictation corrects itself", steps: [...dictation(false), real("Enter")], expected: "This is a test.⏎" },
  { device: "iPhone Safari", name: "a keyboard puts in a whole sentence", steps: [whole("안녕하세요"), real("Enter")], expected: "안녕하세요⏎" },
  { device: "Android Chrome", name: "한글, space", steps: [{ compose: ["ㅎ", "하", "한"], commit: "한" }, { compose: ["ㄱ", "그", "글"], commit: "글" }, real("Space")], expected: "한글 " },
  { device: "Android Chrome", name: "한글, Enter with the syllable open", steps: [{ compose: ["ㅎ", "하", "한"], commit: "한" }, { compose: ["ㄱ", "그", "글"], commit: "글" }, real("Enter")], expected: "한글⏎" },
  { device: "Android Chrome", name: "a suggestion replaces the word typed", steps: [{ compose: ["t", "te", "teh"], commit: "the" }, real("Space")], expected: "the " },
  { device: "Android Chrome", name: "SwiftKey: tes, test, test, space", steps: [letters("tes"), { again: "test" }, { again: "test" }, letters(" ")], expected: "test " },
  { device: "Desktop Chrome", name: "한글, Enter with the syllable open", steps: [{ compose: ["ㅎ", "하", "한"], commit: "한" }, { compose: ["ㄱ", "그", "글"], commit: "글" }, real("Enter")], expected: "한글⏎" },
  { device: "Desktop Chrome", name: "Japanese: にほんご to 日本語", steps: [{ compose: ["に", "にほ", "にほんご", "日本語"], commit: "日本語" }, real("Enter")], expected: "日本語⏎" },
  { device: "Desktop Chrome", name: "Chinese: nihao to 你好", steps: [{ compose: ["n", "ni", "ni h", "ni hao"], commit: "你好" }, real("Enter")], expected: "你好⏎" },
  { device: "Desktop Chrome", name: "a composition given up", steps: [{ compose: ["ㅎ", "하"], commit: null }, real("a")], expected: "a" },
  { device: "Desktop Chrome", name: "Linux: a digit picks a candidate", steps: [pick("2", 50, "地"), pick("1", 49, "的")], expected: "地的" },
];

/** in the page: the events of one recorded key, in their order. A keydown the terminal cancels makes no edit, as in a browser */
async function replayKey(step: Key | { edits: Edit[] }): Promise<void> {
  const box = window.trial.engine().textarea;
  const change = ([inputType, data, back]: Edit): void => {
    const end = box.selectionEnd, start = Math.max(0, box.selectionStart - back);
    if (back > 0) box.setSelectionRange(start, end);
    if (!box.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, composed: true, inputType, data: data || null, isComposing: false }))) return;
    box.setRangeText(data, start, end, "end");
    box.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType, data: data || null, isComposing: false }));
  };
  if (!("key" in step)) { for (const edit of step.edits) { change(edit); await new Promise((resolve) => requestAnimationFrame(resolve)); } return; }
  const { key, keyCode, press } = step;
  const down = (): boolean => box.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, composed: true, key, keyCode, isComposing: false }));
  const pressed = (): boolean => !press || box.dispatchEvent(new KeyboardEvent("keypress", { bubbles: true, cancelable: true, composed: true, key: press, keyCode: press.codePointAt(0)!, charCode: press.codePointAt(0)! }));
  if (step.order === "edits first") { step.edits.forEach(change); down(); }
  else if (down() && pressed()) step.edits.forEach(change);
  box.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, composed: true, key, keyCode, isComposing: false }));
  await new Promise((resolve) => requestAnimationFrame(resolve));
}

/** in the page: SwiftKey composes the word before the caret again, over what it already put in */
async function composeAgain(data: string): Promise<void> {
  const box = window.trial.engine().textarea;
  const from = box.value.length - (/\S*$/.exec(box.value)?.[0].length ?? 0);
  box.setSelectionRange(from, box.value.length);
  box.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
  box.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, composed: true, inputType: "insertCompositionText", data, isComposing: true }));
  box.setRangeText(data, from, box.value.length, "end");
  box.dispatchEvent(new CompositionEvent("compositionupdate", { bubbles: true, data }));
  box.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertCompositionText", data, isComposing: true }));
  await new Promise((resolve) => requestAnimationFrame(resolve));
  box.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data }));
  await new Promise((resolve) => requestAnimationFrame(resolve));
}

const DEVICE_NAMES = Object.keys(DEVICES).filter((name) => !only || name.includes(only) || CASES.some((one) => one.device === name && one.name.includes(only)));
interface Result { device: string; name: string; expected: string; got: Record<EngineName, string>; composing: Record<EngineName, string> }
const results: Result[] = [];
const pictures = join(root, "results/pictures");
mkdirSync(pictures, { recursive: true });
await buildPages();
const server = servePages();

async function run(page: Page, cdp: CDPSession | null, engine: EngineName, one: Case, isPhone: boolean, picture: string | null): Promise<{ got: string; shown: string }> {
  await page.evaluate(async ([engine, isPhone]) => {
    await window.trial.open(engine, { phone: isPhone, cols: isPhone ? 47 : 100, rows: 12, scrollback: 1000, renderer: "dom" });
    const shell = window.trial.shell();
    Object.assign(window, { shell });
    await window.trial.write("한글 프롬프트\r\n$ ");
    window.trial.engine().textarea.focus();
  }, [engine, isPhone] as const);
  await page.waitForTimeout(80);
  let shown = "";
  for (const step of one.steps) {
    if ("real" in step) await page.keyboard.press(step.real);
    else if ("compose" in step) {
      for (const text of step.compose) {
        // the key itself: an input method's keydown carries 229
        await cdp!.send("Input.dispatchKeyEvent", { type: "rawKeyDown", windowsVirtualKeyCode: 229, key: "Process" });
        await cdp!.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
        await page.waitForTimeout(20);
      }
      const seen = await page.evaluate(() => { const view = document.querySelector(".composition-view.active"); const box = window.trial.engine().textarea; const style = getComputedStyle(box); return view?.textContent ?? (Number(style.opacity) > 0 && style.color !== "rgba(0, 0, 0, 0)" ? box.value.replace("\u200b", "") : ""); });
      shown ||= seen;
      if (picture && step === one.steps[0]) await page.screenshot({ path: picture, clip: { x: 0, y: 0, width: isPhone ? 390 : 500, height: 70 } });
      if (step.commit === null) await cdp!.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
      else await cdp!.send("Input.insertText", { text: step.commit });
      await page.waitForTimeout(20);
    } else if ("again" in step) await page.evaluate(composeAgain, step.again);
    else {
      await page.evaluate(replayKey, step);
      const at = one.steps.indexOf(step);
      if (at === 2 && step !== one.steps.at(-1)) {
        shown = await page.evaluate(() => document.querySelector(".composition-view.active")?.textContent ?? "");
        if (picture) await page.screenshot({ path: picture, clip: { x: 0, y: 0, width: isPhone ? 390 : 500, height: 70 } });
      }
    }
  }
  await page.waitForTimeout(300);
  const got = await page.evaluate(() => { const { lines, line } = (window as unknown as { shell: { lines: string[]; line: string } }).shell; return lines.map((text) => `${text}⏎`).join("") + line; });
  return { got, shown };
}

const browsers = { chromium: await launch("chromium"), webkit: await launch("webkit") };
await Promise.all(DEVICE_NAMES.flatMap((name) => ENGINES.map(async (engine) => {
  const device = DEVICES[name]!;
  const context = await browsers[device.browser].newContext(device.context);
  await context.addInitScript(([platform, touch]) => {
    Object.defineProperty(navigator, "platform", { get: () => platform });
    Object.defineProperty(navigator, "maxTouchPoints", { get: () => touch });
  }, [device.platform, device.touch] as const);
  const page = await context.newPage();
  page.on("pageerror", (error) => console.log(`${name} ${engine}: ${error}`));
  await page.goto(`http://127.0.0.1:${server.port}/trial.html`);
  await page.waitForFunction(() => document.documentElement.dataset["ready"] !== undefined);
  const cdp = device.browser === "chromium" ? await context.newCDPSession(page) : null;
  for (const [at, one] of CASES.filter((one) => one.device === name).entries()) {
    const { got, shown } = await run(page, cdp, engine, one, device.context.isMobile === true && name !== "iPad Safari", at === 0 ? join(pictures, `typing-${name.toLowerCase().replaceAll(" ", "-")}-${engine}.png`) : null);
    let row = results.find((result) => result.device === name && result.name === one.name);
    if (!row) results.push(row = { device: name, name: one.name, expected: one.expected, got: {} as Result["got"], composing: {} as Result["composing"] });
    row.got[engine] = got;
    row.composing[engine] = shown;
  }
  await context.close();
})));
await Promise.all(Object.values(browsers).map((browser) => browser.close()));
results.sort((a, b) => CASES.findIndex((one) => one.device === a.device && one.name === a.name) - CASES.findIndex((one) => one.device === b.device && one.name === b.name));
if (!only) writeFileSync(join(root, "results/typing.json"), JSON.stringify(results, null, 1));
for (const row of results) console.log(`${row.device.padEnd(15)} ${row.name}: want ${JSON.stringify(row.expected)}\n${ENGINES.map((engine) => `    ${row.got[engine] === row.expected ? "ok  " : "FAIL"} ${engine.padEnd(6)} ${JSON.stringify(row.got[engine])} composing ${JSON.stringify(row.composing[engine])}`).join("\n")}`);
for (const engine of ENGINES) console.log(engine, results.filter((row) => row.got[engine] === row.expected).length, "of", results.length);
await server.stop(true);
process.exit(0);
