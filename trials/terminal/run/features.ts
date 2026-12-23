// What a person does with a terminal besides reading it, on every engine: links, history, resizing, a lost connection,
// selection, screen readers, a hidden password prompt, pictures. Writes results/features.json.
//   bun run/features.ts [check name filter]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { crc32, deflateSync, gunzipSync } from "node:zlib";
import type { Page } from "playwright-core";
import type { EngineName } from "../page/engine.ts";
import type { Recording } from "../page/recording.ts";
import { BROWSERS, ENGINES, FORMS, launch, openPage, type BrowserName, type Form } from "./browsers.ts";
import { buildPages, servePages } from "./serve.ts";

const root = resolve(import.meta.dir, "..");
const only = process.argv[2];
await buildPages();
const server = servePages();
const recorded = (name: string): boolean => existsSync(join(root, `recordings/${name}.json.gz`));
const recordingOf = (name: string): Recording => JSON.parse(gunzipSync(readFileSync(join(root, `recordings/${name}.json.gz`))).toString()) as Recording;

interface Context { page: Page; engine: EngineName; form: Form; browser: BrowserName }
const pause = (page: Page, ms = 250) => page.waitForTimeout(ms);
const show = async ({ page, engine, form }: Context, name: string, options: { screenReader?: boolean } = {}): Promise<Recording> => {
  // plain lines recorded at a computer's size are as good on a phone's: raw bytes, wrapped where they land
  const own = recorded(`${name}-${form}-core`), recording = recordingOf(own ? `${name}-${form}-core` : `${name}-desktop-core`);
  const size = own ? recording.size : { cols: 47, rows: 40 };
  await page.evaluate(([engine, phone, size, screenReader]) => window.trial.open(engine, { phone, ...size, scrollback: 10_000, renderer: "dom", screenReader }), [engine, form === "phone", size, options.screenReader ?? false] as const);
  await page.evaluate(([name, resizes]) => window.trial.replay(name, resizes, true), [recording.name, own] as const);
  await pause(page, 300);
  return recording;
};
/** the middle of a cell on the screen, in page pixels */
const cellAt = (page: Page, text: string, inside = 3) => page.evaluate(([text, inside]) => {
  const box = window.trial.box(), rows = window.trial.text(), { cols } = window.trial.engine().term;
  const y = rows.findIndex((row) => row.includes(text));
  if (y < 0) throw new Error(`no ${text}`);
  // the column counts wide cells twice
  const before = rows[y]!.slice(0, rows[y]!.indexOf(text) + inside);
  const x = [...before].reduce((sum, char) => sum + (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/u.test(char) ? 2 : 1), 0);
  return { x: box.x + (x + 0.5) * box.width / cols, y: box.y + (y + 0.5) * box.height / window.trial.engine().term.rows };
}, [text, inside] as const);
const verdict = (good: boolean, detail: unknown): string => `${good ? "yes" : "NO"} ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;

const CHECKS: Record<string, (context: Context) => Promise<Record<string, string>>> = {
  async links(context) {
    const { page, form, engine } = context;
    await show(context, "links");
    const found: Record<string, string> = {};
    for (const [name, text, wanted] of [
      ["a program's link (OSC 8)", "label of a link", "https://example.com/osc8"], ["an address in the text", "https://example.com/path", "https://example.com/path?q=1&x=한글"],
      ["an address over several rows", "https://example.com/wrapped", `https://example.com/${"wrapped-address/".repeat(9)}end`], ["a file path", "src/lib/terminal.ts", "src/lib/terminal.ts"],
    ] as const) {
      const at = await cellAt(page, text);
      const clicked = async (modifiers: "ControlOrMeta"[]): Promise<[string, string] | undefined> => {
        await page.evaluate(() => { window.trial.links.length = 0; });
        if (form === "phone") await page.touchscreen.tap(at.x, at.y);
        else { await page.mouse.move(at.x - 2, at.y); await page.mouse.move(at.x, at.y); await pause(page, 80); for (const key of modifiers) await page.keyboard.down(key); await page.mouse.click(at.x, at.y); for (const key of modifiers) await page.keyboard.up(key); }
        await pause(page, 150);
        return page.evaluate(() => window.trial.links[0]);
      };
      let link = await clicked([]);
      let how = form === "phone" ? "tap" : "click";
      if (!link && form === "desktop") { link = await clicked(["ControlOrMeta"]); how = "Ctrl+click"; }
      const same = link !== undefined && decodeURI(link[1]) === wanted || (engine === "ovis" && link?.[1].startsWith(wanted) === true) || link?.[1].startsWith(wanted) === true;
      found[name] = verdict(same, link ? `${how}: ${link[1].slice(0, 60)}` : "nothing opens");
    }
    return found;
  },
  async history(context) {
    const { page, form, browser } = context;
    await show(context, "history");
    const { length, first } = await page.evaluate(() => { const all = window.trial.text(true); return { length: all.length, first: all.find((line) => line.startsWith("0"))?.slice(0, 18) }; });
    const found: Record<string, string> = { "5,000 lines kept": verdict(length >= 5000 && first?.startsWith("00001") === true, `${length} rows from ${first}`) };
    const box = await page.evaluate(() => window.trial.box());
    const bottom = await page.evaluate(() => window.trial.engine().viewTop());
    if (form === "desktop") {
      await page.mouse.move(box.x + 100, box.y + 200);
      for (let i = 0; i < 10; i++) { await page.mouse.wheel(0, -120); await pause(page, 16); }
    } else if (browser === "chromium") {
      const cdp = await page.context().newCDPSession(page);
      const finger = (type: "touchStart" | "touchMove" | "touchEnd", y: number) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: 150, y }] });
      await finger("touchStart", 200);
      for (let y = 210; y <= 600; y += 15) { await finger("touchMove", y); await pause(page, 16); }
      await finger("touchEnd", 600);
    } else {
      const native = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("#host, #host *")].some((element) => element.scrollHeight > element.clientHeight * 5 && /auto|scroll/.test(getComputedStyle(element).overflowY)));
      found["a swipe scrolls back"] = verdict(native, native ? "the browser's own scroller holds the rows (no swipe can be made in a script here)" : "no element the browser itself can scroll");
      return found;
    }
    await pause(page, 500);
    const top = await page.evaluate(() => window.trial.engine().viewTop());
    found[form === "desktop" ? "the wheel scrolls back" : "a swipe scrolls back"] = verdict(top < bottom - 5, `${bottom - top} rows`);
    // new output must not move what a person reads
    const seen = await page.evaluate(() => { const e = window.trial.engine(); return e.rows().getLine(e.viewTop())?.translateToString(true) ?? ""; });
    await page.evaluate(() => window.trial.write(Array.from({ length: 200 }, (_, i) => `new line ${i}\r\n`).join("")));
    await pause(page);
    const after = await page.evaluate(() => { const e = window.trial.engine(); return e.rows().getLine(e.viewTop())?.translateToString(true) ?? ""; });
    if (top < bottom - 5) found["scrolled back, new output leaves the view"] = verdict(seen === after, `${seen.slice(0, 20)} then ${after.slice(0, 20)}`);
    return found;
  },
  async resize(context) {
    const { page } = context;
    await show(context, "wrap");
    const read = () => page.evaluate(() => window.trial.text(true, true).map((line) => line.trimEnd()).filter(Boolean));
    const before = await read();
    const size = await page.evaluate(() => { const { cols, rows } = window.trial.engine().term; return { cols, rows }; });
    for (const [cols, rows] of [[Math.round(size.cols / 2), size.rows], [size.cols - 7, size.rows - 12], [size.cols, size.rows]] as const) { await page.evaluate(([cols, rows]) => window.trial.engine().resize(cols, rows), [cols, rows] as const); await pause(page, 120); }
    const after = await read();
    const found: Record<string, string> = { "narrower and back keeps every line": verdict(JSON.stringify(before) === JSON.stringify(after), `${before.length} lines, then ${after.length}`) };
    // a keyboard opens over the bottom rows: fewer rows, the prompt still in view
    await page.evaluate((rows) => window.trial.engine().resize(window.trial.engine().term.cols, rows), Math.round(size.rows / 2));
    await pause(page);
    const { bottom, top, prompt } = await page.evaluate(() => { const box = window.trial.box(); const rows = window.trial.text(); return { bottom: Math.round(box.y + box.height), top: Math.round(box.y), prompt: rows.findLastIndex((row) => row.trim() !== ""), rows: rows.length }; });
    const cell = await page.evaluate(() => window.trial.box().height / window.trial.engine().term.rows);
    found["the prompt stays in view with half the rows"] = verdict(prompt >= 0 && top + (prompt + 1) * cell <= (Math.round(size.rows / 2) + 1) * cell, `prompt on row ${prompt}, grid ${top} to ${bottom}px of ${Math.round(size.rows / 2 * cell)}px`);
    return found;
  },
  async resume(context) {
    const { page } = context;
    const recording = await show(context, "history");
    const before = await page.evaluate(() => window.trial.text(true).map((line) => line.trimEnd()));
    // what the page gets when herdr-core takes it back: history cleared, then all of it again (apps/host/herdr-core/attach-session.ts)
    await page.evaluate(async (name) => { await window.trial.write("\x1b[?1049l\x1b[3J\x1b[H\x1b[2J"); await window.trial.replay(name, false, true); }, recording.name);
    await pause(page, 300);
    const after = await page.evaluate(() => window.trial.text(true).map((line) => line.trimEnd()));
    const text = (lines: string[]) => lines.filter(Boolean).join("\n");
    return { "taken back, every line once": verdict(text(before) === text(after), `${before.length} rows, then ${after.length}`) };
  },
  async selection(context) {
    const { page, form } = context;
    await show(context, "wrap");
    // on the sixth row: a drag that starts at the edge of a list the browser scrolls also scrolls it
    await page.evaluate(() => window.trial.write("\x1b[2J\x1b[6;1H한글 단어 하나 word\r\nsecond line\r\n"));
    await pause(page);
    const found: Record<string, string> = {};
    const from = await cellAt(page, "단어", 0), to = await cellAt(page, "second line", 6);
    if (form === "phone") return { "by touch": "see the phone run: no script here can press long" };
    await page.mouse.move(from.x - 3, from.y); await page.mouse.down(); await page.mouse.move(from.x + 60, from.y, { steps: 4 }); await page.mouse.move(to.x - 2, to.y, { steps: 4 }); await page.mouse.up();
    await pause(page, 100);
    const dragged = await page.evaluate(() => window.trial.engine().selected());
    found["a drag over two lines"] = verdict(dragged.replaceAll("\r", "") === "단어 하나 word\nsecond", dragged);
    const word = await cellAt(page, "하나", 1);
    await page.mouse.click(5, word.y + 200); await page.mouse.dblclick(word.x, word.y);
    await pause(page, 100);
    const double = await page.evaluate(() => window.trial.engine().selected());
    found["a double click takes a word"] = verdict(double.trim() === "하나", double);
    return found;
  },
  async "screen reader"(context) {
    const { page } = context;
    await show(context, "links", { screenReader: true });
    await page.evaluate(() => window.trial.engine().textarea.focus());
    await pause(page, 600);
    await page.evaluate(() => {
      const said: string[] = [];
      Object.assign(window, { said });
      new MutationObserver(() => { for (const region of document.querySelectorAll("[aria-live]")) said.push(region.textContent ?? ""); }).observe(document.body, { subtree: true, childList: true, characterData: true });
      return window.trial.write("\r\n빌드가 끝났습니다 build finished\r\n");
    });
    await pause(page, 1500);
    const said = await page.evaluate(() => (window as unknown as { said: string[] }).said.join("|"));
    const field = await page.evaluate(() => { const box = window.trial.engine().textarea; return `${box.tagName.toLowerCase()} ${box.getAttribute("aria-label") ?? "(no name)"}`; });
    return { "new output is said": verdict(said.includes("빌드가 끝났습니다"), said.includes("빌드가 끝났습니다") ? "the line" : said.slice(0, 80)), "the field has a name": verdict(!field.includes("no name"), field) };
  },
  async password(context) {
    await show(context, "password");
    const prompt = await context.page.evaluate(() => window.trial.secret());
    return { "Ovis's reader finds the hidden prompt": verdict(prompt !== null, String(prompt)) };
  },
  async pictures(context) {
    const { page } = context;
    const found: Record<string, string> = {};
    const red = redPng(60), png = red.toString("base64");
    for (const [name, data] of [
      ["Kitty", `\x1b_Ga=T,f=100,t=d,c=10,r=4,q=2;${png}\x1b\\`], ["iTerm2, with its size", `\x1b]1337;File=inline=1;size=${red.length};width=10;height=4;preserveAspectRatio=0:${png}\x07`],
      ["iTerm2, without", `\x1b]1337;File=inline=1;width=10;height=4;preserveAspectRatio=0:${png}\x07`], ["Sixel", `\x1bPq"1;1;60;60#0;2;100;0;0${"#0!60~-".repeat(10)}\x1b\\`],
    ] as const) {
      await page.evaluate(([engine, phone]) => window.trial.open(engine, { phone, cols: 40, rows: 12, scrollback: 100, renderer: "dom" }), [context.engine, context.form === "phone"] as const);
      await page.evaluate((data) => window.trial.write(`\x1b[2;1H${data}`), data);
      await pause(page, 400);
      const shot = await page.screenshot({ clip: { x: 0, y: 0, width: 200, height: 160 } });
      const share = await page.evaluate(async (data) => { const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob()); const context = new OffscreenCanvas(image.width, image.height).getContext("2d")!; context.drawImage(image, 0, 0); const { data: pixels } = context.getImageData(0, 0, image.width, image.height); let red = 0; for (let i = 0; i < pixels.length; i += 4) if (pixels[i]! > 200 && pixels[i + 1]! < 60 && pixels[i + 2]! < 60) red++; return red / (pixels.length / 4); }, shot.toString("base64"));
      found[name] = verdict(share > 0.005, `${Math.round(share * 100)}% of the corner is the picture`);
    }
    return found;
  },
};

function redPng(size: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => { const body = Buffer.concat([Buffer.from(type), data]), head = Buffer.alloc(4), sum = Buffer.alloc(4); head.writeUInt32BE(data.length); sum.writeUInt32BE(crc32(body)); return Buffer.concat([head, body, sum]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: size }, () => Buffer.from([255, 0, 0])))]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))), chunk("IEND", Buffer.alloc(0))]);
}

type Results = Record<string, Record<string, Record<string, string>>>;
const results: Results = {};
const times: [number, string][] = [];
const jobs = Object.entries(CHECKS).filter(([name]) => !only || name.includes(only)).flatMap(([name, check]) => FORMS.map((form) => ({ name, check, form })));
await Promise.all(BROWSERS.map(async (browserName) => {
  const browser = await launch(browserName);
  const queue = [...jobs];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) for (const engine of ENGINES) {
      const errors: string[] = [];
      const page = await openPage(browser, `http://127.0.0.1:${server.port}`, job.form, errors);
      const where = `${browserName} ${job.form}`;
      const from = performance.now();
      try { for (const [what, said] of Object.entries(await job.check({ page, engine, form: job.form, browser: browserName }))) ((results[`${job.name}: ${what}`] ??= {})[where] ??= {})[engine] = said; }
      catch (error) { ((results[job.name] ??= {})[where] ??= {})[engine] = `FAILED ${String(error).slice(0, 200)}`; }
      times.push([Math.round(performance.now() - from), `${job.name} ${where} ${engine}`]);
      if (errors.length) ((results[`${job.name}: page errors`] ??= {})[where] ??= {})[engine] = errors.join("; ").slice(0, 200);
      await page.context().close();
    }
  }));
  await browser.close();
}));
if (!only) writeFileSync(join(root, process.env["ENGINES"] ? "results/features-others.json" : "results/features.json"), JSON.stringify(results, null, 1));
for (const [what, places] of Object.entries(results).sort(([a], [b]) => a.localeCompare(b))) { console.log(what); for (const [where, sides] of Object.entries(places)) for (const engine of ENGINES) console.log(`   ${where.padEnd(17)} ${engine.padEnd(6)} ${sides[engine] ?? "-"}`); }
console.log("slowest:", times.sort(([a], [b]) => b - a).slice(0, 8).map(([ms, what]) => `${what} ${ms} ms`).join(", "));
await server.stop(true);
process.exit(0);
