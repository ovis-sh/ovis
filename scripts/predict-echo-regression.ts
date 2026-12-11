/**
 * Typing drawn ahead of its echo (apps/web/src/lib/terminalInput/predict.ts), on a real herdr-core pane and a real bash,
 * with every message from the PC held back 150 ms in the page (one delay for all keeps their order), the setting left at
 * its default, Auto. At 1440x900 and 390x844 (the phone draws through the native scroller):
 * - a key typed after the line's first echo is drawn in the first frame after its keydown, underlined, before any echo;
 * - `read -s` and a getpass prompt (sudo's kind: echo off) show no typed character in any frame until Enter;
 * - less (the alternate screen) and vim, where installed, never get a guess;
 * - `stty -echo` set from outside while a line is being typed: the guess that never comes back is erased by a frame of
 *   its own, and nothing is guessed again until the next prompt;
 * - a paste is never guessed;
 * - on the desktop, a view scrolled back hides a guess still waiting for its echo.
 * Screenshots of each state go to UI_EVIDENCE_DIR. Needs `bun run build` first, and hc (OVIS_HC_BIN, else `hc` or
 * `herdr-core` on PATH, else ~/ovis-remote/bin/herdr-core).
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { ensureEvidenceDir, launchBrowser, saveEvidence, withBrowserPage } from "./browser-page.ts";
import { IsolatedCore, coreFolder, corePids, stoppedCleanly } from "./test-hc.ts";

const PROMPT = "PE> ";
const ROWS = ".pane-terminal[data-renderer='ghostty'] .ghostty-row";
const WAIT = { timeout: 15_000 } as const;
const evidence = ensureEvidenceDir();

function hcBin(): string {
  const found = process.env["OVIS_HC_BIN"] || Bun.which("hc") || Bun.which("herdr-core") || join(homedir(), "ovis-remote", "bin", "herdr-core");
  assert.ok(existsSync(found), `no herdr-core executable (${found})`);
  return found;
}

interface Frame { readonly rows: string[]; readonly predicted: string[] }
interface Probe {
  frames: Frame[];
  inputs: number;
  hold(): void;
  release(): void;
}
declare global { interface Window { __pe: Probe } }

/** In the page before it loads: messages from the PC arrive 150 ms late, and every drawn frame is kept. */
function probe(rows: string): void {
  const DELAY_MS = 150;
  const Native = WebSocket;
  const late = new WeakSet<Event>();
  const held: [WebSocket, MessageEvent][] = [];
  let holding = false;
  const state: Probe = {
    frames: [], inputs: 0,
    hold() { holding = true; },
    release() {
      holding = false;
      for (const [socket, event] of held.splice(0)) socket.dispatchEvent(event);
    },
  };
  window.__pe = state;
  class LateSocket extends Native {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      this.addEventListener("message", (event) => {
        if (late.has(event)) return;
        event.stopImmediatePropagation();
        const copy = new MessageEvent("message", { data: event.data, origin: event.origin, lastEventId: event.lastEventId });
        late.add(copy);
        // the network's delay, injected: not a wait of the test's
        setTimeout(() => { if (holding) held.push([this, copy]); else this.dispatchEvent(copy); }, DELAY_MS);
      });
    }

    override send(data: Parameters<WebSocket["send"]>[0]): void {
      if (typeof data === "string" && data.startsWith('{"type":"input"')) state.inputs++;
      super.send(data);
    }
  }
  window.WebSocket = LateSocket;
  document.addEventListener("ovis-ghostty-drew", () => {
    state.frames.push({
      rows: [...document.querySelectorAll(rows)].map((row) => row.textContent ?? ""),
      predicted: [...document.querySelectorAll(".ghostty-predicted")].map((span) => span.textContent ?? ""),
    });
  }, true);
}

const frames = (page: Page): Promise<number> => page.evaluate(() => window.__pe.frames.length);
const framesSince = (page: Page, mark: number): Promise<Frame[]> => page.evaluate((from) => window.__pe.frames.slice(from), mark);
const showing = (page: Page, text: string): Promise<unknown> =>
  page.waitForFunction(([selector, wanted]) => [...document.querySelectorAll(selector)].some((row) => row.textContent?.includes(wanted)), [ROWS, text] as const, WAIT);
/** the echo caught up: no guess is drawn and the last frame shows `text` */
const settled = (page: Page, text: string): Promise<unknown> => page.waitForFunction(([selector, wanted]) => {
  const last = window.__pe.frames.at(-1);
  return document.querySelectorAll(".ghostty-predicted").length === 0 && last !== undefined && last.predicted.length === 0
    && [...document.querySelectorAll(selector)].some((row) => row.textContent?.includes(wanted));
}, [ROWS, text] as const, WAIT);
const nextFrame = async (page: Page, mark: number): Promise<Frame> => {
  await page.waitForFunction((from) => window.__pe.frames.length > from, mark, WAIT);
  return (await framesSince(page, mark))[0]!;
};
const inputsSent = (page: Page, count: number): Promise<unknown> => page.waitForFunction((n) => window.__pe.inputs >= n, count, WAIT);
const noGuess = (seen: Frame[], label: string): void => {
  const guessed = seen.filter((frame) => frame.predicted.length > 0);
  assert.deepEqual(guessed, [], `${label}: no frame draws a guess`);
};

/** a fresh prompt line: Ctrl+U, then the echo of a first key, which confirms the line's epoch */
async function freshLine(page: Page, first: string): Promise<void> {
  await page.keyboard.press("Control+U");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+L");
  await page.waitForFunction(([selector, prompt]) => document.querySelector(selector)?.textContent?.trimEnd() === prompt.trimEnd(), [ROWS, PROMPT] as const, WAIT);
  await page.keyboard.type(first);
  await settled(page, PROMPT + first);
}

async function flow(page: Page, label: string, desktop: boolean): Promise<void> {
  const shot = (name: string) => saveEvidence(page, evidence, `predict-echo-${label}-${name}.png`);
  await showing(page, PROMPT);
  await page.locator(".xterm-helper-textarea").focus();

  // a confirmed line: every key after the first is drawn in the first frame after its keydown, before its echo
  await freshLine(page, "e");
  let line = PROMPT + "e";
  for (const key of "cho") {
    const mark = await frames(page);
    await page.keyboard.press(key);
    const first = await nextFrame(page, mark);
    line += key;
    assert.ok(first.rows.some((row) => row.startsWith(line)) && first.predicted.join("").includes(key),
      `${label}: "${key}" is drawn in the first frame after its keydown (${JSON.stringify(first)})`);
    await settled(page, line);
  }
  await page.evaluate(() => window.__pe.hold());
  const held = await frames(page);
  await page.keyboard.press("x");
  assert.ok((await nextFrame(page, held)).predicted.includes("x"), `${label}: a key waiting for its echo is drawn underlined`);
  await shot("guess-underlined");
  await page.evaluate(() => window.__pe.release());
  await settled(page, line + "x");
  console.log("ok", label, "keys after the line's first are drawn before their echo");

  // echo off: nothing typed is drawn, in any frame, until Enter
  for (const [command, prompt, name] of [
    [`read -s -p 'Secret: ' s; echo "[$s]"`, "Secret: ", "read-s"],
    [`python3 -c 'import getpass; print("[" + getpass.getpass("Pw: ") + "]")'`, "Pw: ", "getpass"],
  ] as const) {
    await freshLine(page, "e");
    await page.keyboard.press("Backspace");
    await page.keyboard.type(command);
    await page.keyboard.press("Enter");
    // the program's own prompt, at a row's start: the command line typed above holds the same words
    await page.waitForFunction(([selector, wanted]) => [...document.querySelectorAll(selector)].some((row) => row.textContent?.startsWith(wanted)), [ROWS, prompt] as const, WAIT);
    const mark = await frames(page);
    const sent = await page.evaluate(() => window.__pe.inputs);
    await page.keyboard.type("hunter2");
    await inputsSent(page, sent + 7);
    await shot(`${name}-typed`);
    await page.keyboard.press("Enter");
    await showing(page, "[hunter2]");
    const seen = await framesSince(page, mark);
    const before = seen.slice(0, seen.findIndex((frame) => frame.rows.some((row) => row.includes("[hunter2]"))));
    noGuess(before, `${label} ${name}`);
    assert.deepEqual(before.filter((frame) => frame.rows.some((row) => row.startsWith(prompt) && row.slice(prompt.length).trim() !== "")), [],
      `${label} ${name}: no frame shows a typed character after the prompt`);
    console.log("ok", label, name, "shows nothing typed");
  }

  // the alternate screen: less and vim, each where installed (the pen-cc VMs carry vim alone)
  const pagers = { less: Bun.which("less") !== null, vim: Bun.which("vim") !== null };
  assert.ok(pagers.less || pagers.vim, "less or vim to draw the alternate screen");
  let mark = 0;
  if (pagers.less) {
    await freshLine(page, "e");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("seq 1 300 | less");
    await page.keyboard.press("Enter");
    await page.waitForFunction((selector) => document.querySelector(selector)?.textContent?.trim() === "1", ROWS, WAIT);
    mark = await frames(page);
    await page.keyboard.type("/150");
    await page.keyboard.press("Enter");
    await page.waitForFunction((selector) => document.querySelector(selector)?.textContent?.startsWith("150") ?? false, ROWS, WAIT);
    await shot("less");
    await page.keyboard.press("q");
    await showing(page, PROMPT);
    noGuess(await framesSince(page, mark), `${label} less`);
  }
  if (pagers.vim) {
    await freshLine(page, "e");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("vim -u NONE -N");
    await page.keyboard.press("Enter");
    await showing(page, "~");
    mark = await frames(page);
    await page.keyboard.type("ihello");
    await showing(page, "hello");
    await shot("vim");
    await page.keyboard.press("Escape");
    await page.keyboard.type(":q!");
    await page.keyboard.press("Enter");
    await showing(page, PROMPT);
    noGuess(await framesSince(page, mark), `${label} vim`);
  }
  console.log("ok", label, "the alternate screen is never guessed", JSON.stringify(pagers));

  // stty -echo from outside, mid-line
  await freshLine(page, "e");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("tty");
  await page.keyboard.press("Enter");
  await showing(page, "/dev/pts/");
  const tty = await page.evaluate((selector) => [...document.querySelectorAll(selector)].map((row) => /\/dev\/pts\/\d+/.exec(row.textContent ?? "")?.[0]).find(Boolean), ROWS);
  assert.ok(tty, `${label}: the pane's tty`);
  await page.keyboard.type("cat");
  await page.keyboard.press("Enter");
  await page.keyboard.type("a");
  await settled(page, "a");
  await page.keyboard.type("b");
  await settled(page, "ab");
  const stty = Bun.spawn(["stty", "-F", tty, "-echo"], { stdout: "inherit", stderr: "inherit" });
  console.log("PROCESS stty pid", stty.pid);
  assert.equal(await stty.exited, 0, "stty -echo");
  mark = await frames(page);
  await page.keyboard.press("x");
  assert.ok((await nextFrame(page, mark)).predicted.includes("x"), `${label}: a key of the confirmed line is drawn at once`);
  await page.waitForFunction((from) => window.__pe.frames.slice(from).some((frame) => frame.predicted.length === 0), mark, WAIT);
  const erased = (await framesSince(page, mark)).find((frame) => frame.predicted.length === 0)!;
  assert.ok(!erased.rows.some((row) => /^abx/.test(row)), `${label}: the guess that never came back is erased (${JSON.stringify(erased.rows)})`);
  await shot("stty-echo-off-erased");
  const after = await frames(page);
  const sent = await page.evaluate(() => window.__pe.inputs);
  await page.keyboard.press("y");
  await inputsSent(page, sent + 1);
  await page.keyboard.press("Enter");
  await showing(page, "ababxy");
  noGuess(await framesSince(page, after), `${label} after the wrong guess`);
  await page.keyboard.press("Control+C");
  const restore = Bun.spawn(["stty", "-F", tty, "echo"], { stdout: "inherit", stderr: "inherit" });
  assert.equal(await restore.exited, 0, "stty echo");
  console.log("ok", label, "echo turned off mid-line erases the guess and guessing stops until the next prompt");

  // a paste
  await freshLine(page, "e");
  await page.keyboard.type("cho ");
  await settled(page, PROMPT + "echo ");
  mark = await frames(page);
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData("text/plain", "pasted-words");
    document.querySelector(".xterm-helper-textarea")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await showing(page, "echo pasted-words");
  await shot("paste");
  noGuess(await framesSince(page, mark), `${label} paste`);
  console.log("ok", label, "a paste is never guessed");

  if (!desktop) return;
  // a view scrolled back hides a guess still waiting for its echo
  await freshLine(page, "e");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("seq 1 120");
  await page.keyboard.press("Enter");
  await showing(page, "120");
  await page.keyboard.type("e");
  await settled(page, PROMPT + "e");
  await page.evaluate(() => window.__pe.hold());
  mark = await frames(page);
  await page.keyboard.press("z");
  assert.ok((await nextFrame(page, mark)).predicted.includes("z"), `${label}: the guess is drawn before scrolling back`);
  const box = (await page.locator(".pane-terminal .xterm-screen").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  mark = await frames(page);
  await page.mouse.wheel(0, -800);
  const back = await nextFrame(page, mark);
  assert.deepEqual(back.predicted, [], `${label}: scrolled back, the guess is not drawn`);
  assert.ok(!back.rows.some((row) => row.startsWith(PROMPT)), `${label}: the view is in the history`);
  await shot("scrolled-back");
  await page.evaluate(() => window.__pe.release());
  await page.keyboard.press("Control+U");
  console.log("ok", label, "a view scrolled back hides the guess");
}

type Child = Bun.Subprocess<"ignore", "pipe", "pipe">;
async function main(): Promise<void> {
  const bin = hcBin();
  const scratch = mkdtempSync(join(process.env["TMPDIR"] || tmpdir(), "ovis-predict-echo-"));
  const core = new IsolatedCore(bin, coreFolder(scratch));
  let host: Child | null = null;
  let browser: Browser | null = null;
  try {
    await core.start();
    const env = {
      ...core.env, USER: process.env["USER"] ?? "ovis", SHELL: "/bin/bash", TMPDIR: scratch,
      XDG_CACHE_HOME: join(core.root, "cache"), OVIS_STATE_DIR: join(core.env["HOME"] ?? core.root, "ovis"), OVIS_HC_BIN: bin,
      OVIS_RUNTIME: "herdr-core", OVIS_ACCOUNT_SERVICE_URL: "off", OVIS_TELEMETRY: "0", HERDR_TEST_SESSION: `predict-echo-${process.pid}`,
      HOST: "127.0.0.1", PORT: "0",
    };
    const child: Child = Bun.spawn([process.execPath, "apps/host/index.ts"], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    host = child;
    console.log("PROCESS host pid", child.pid, "core pids", JSON.stringify(core.pids));
    const origin = await new Promise<string>((resolve, reject) => {
      let text = "";
      const decoder = new TextDecoder();
      void (async () => {
        for await (const bytes of child.stdout) {
          text += decoder.decode(bytes, { stream: true });
          const found = /Ovis listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(text);
          if (found) { resolve(found[1]!); return; }
        }
        reject(new Error(`the host ended before listening: ${text}`));
      })();
      void (async () => { for await (const bytes of child.stderr) process.stderr.write(bytes); })();
    });
    const run = await core.hc(["run", "--bg", "--", "env", `PS1=${PROMPT}`, "bash", "--noprofile", "--norc", "-i"]);
    assert.equal(run.exit, 0, run.err);
    core.pids.push(...(await corePids(bin, core.env)).filter((pid) => !core.pids.includes(pid)));
    const session = await (await fetch(`${origin}/api/session`, { headers: { origin, "x-herdr-machine": "1" }, signal: AbortSignal.timeout(5_000) })).json() as { snapshot: { panes: { pane_id: string }[] } };
    const pane = session.snapshot.panes[0]?.pane_id;
    assert.ok(pane, "the isolated pane");
    browser = await launchBrowser();
    for (const [label, desktop] of [["1440x900", true], ["390x844", false]] as const) {
      await withBrowserPage(browser, {
        ...(desktop ? { viewport: { width: 1440, height: 900 } } : { phone: true }),
        settings: { language: "en" },
        url: `${origin}/?pane=${encodeURIComponent(pane)}&view=terminal`,
        timeoutMs: 120_000,
        beforeGoto: async (page) => { await page.addInitScript(probe, ROWS); },
      }, async ({ page }) => {
        try { await flow(page, label, desktop); } catch (error) {
          await saveEvidence(page, evidence, `predict-echo-${label}-failed.png`);
          console.log("FAILED_ROWS", JSON.stringify(await page.evaluate((selector) => [...document.querySelectorAll(selector)].map((row) => row.textContent), ROWS)));
          throw error;
        }
      });
    }
    console.log("PASS typing is drawn before its echo on a confirmed line, never at an echo-off prompt, in the alternate screen or for a paste, is erased when echo stops mid-line, and is hidden in a view scrolled back");
  } finally {
    await browser?.close();
    if (host !== null && host.exitCode === null) host.kill("SIGTERM");
    if (host !== null) console.log("CLEANUP host pid", host.pid, "exited", await host.exited);
    const report = await core.stop();
    console.log("CLEANUP core", JSON.stringify(report));
    rmSync(scratch, { recursive: true, force: true });
    assert.ok(stoppedCleanly(report), "the core stopped cleanly");
  }
}

await main();
