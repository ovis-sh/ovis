/**
 * A pane open on a desktop and a phone: coming back to the desktop sends its size, and the program's redraw is drawn
 * whole. The program here redraws as agy 1.5.25 does after a resize: a synchronized update that erases its screen and
 * closes, then a clear and the redraw. Everything the desktop page receives comes 80 ms late, and the redraw reaches the
 * page GAP_MS after the erase. Every animation frame of the desktop from its return on shows the program's 13 rows;
 * before, it showed the erased screen until the redraw came.
 *
 * The hold that keeps the erased screen back is capped (REDRAW_HOLD_MS in lib/ghostty/terminal.ts): a redraw that comes
 * later is drawn after the erased screen, by design. So the gap is not left to the program's sleep, which a loaded
 * runner stretched past the cap (an erase at 175 ms, the redraw at 375 ms): the page holds the program's output until
 * the whole redraw has reached it, then hands the parts on with the gap timed on the page's own clock.
 */
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { herdrRpc } from "../apps/host/herdr/client.ts";
import { delayInbound } from "./delay-inbound.ts";
import { withLiveBrowser } from "./live-browser-harness.ts";
import { shownRow, shownRows } from "./shown-rows.ts";

const DELAY_MS = 80;
const ROWS = 13;
/** between the erase and the redraw on the page: six 60 Hz frames of quiet on the erased screen, half the hold's cap */
const GAP_MS = 100;

/**
 * agy's redraw after a resize, in its parts (term-input-flicker lane, evidence/resize-flash.json). While `armed` exists,
 * it writes the rest only once the test opens `redraw-gate`, so the erase reaches the page alone.
 */
const PROGRAM = String.raw`
import os, signal
def screen(label):
    return "\r\n".join(f"{label} row {i}" for i in range(${ROWS})).encode()
os.mkfifo("redraw-gate")
os.write(1, b"\x1b[2J\x1b[3J\x1b[H" + screen("start"))
pending = 0
def winch(*_):
    global pending
    pending += 1
signal.signal(signal.SIGWINCH, winch)
done = 0
while True:
    if pending == done:
        signal.pause()
        continue
    done = pending
    os.write(1, b"\x1b[?2026h\x1b[?25l\r\x1b[12A\x1b[J\x1b[A\x1b[20Cstatus\r\x1b[?2026l")
    if os.path.exists("armed"):
        with open("redraw-gate") as gate:
            gate.read()
    os.write(1, b"\x1b[2J\x1b[3J\x1b[H")
    os.write(1, screen(f"redraw-{done}"))
`;

interface Frame { t: number; filled: number; first: string }
interface Arrival { t: number; size: number; zstd: boolean }
interface RedrawGate { arm(lastRow: string): void; erased: boolean }
declare global { interface Window { redrawFrames: { frames: Frame[]; recording: boolean }; sentSizes: [number, number][]; ptyArrivals: Arrival[]; redrawGate: RedrawGate } }

/**
 * An init script, before delayInbound: once armed, the sockets' pane output is held until the program's redraw has
 * reached the page (`lastRow`), then herdr's frames up to the erased one are handed on, and the rest `gap` ms later, so
 * the parts reach the terminal with that gap whatever the runner's load did to them on the way. herdr draws the program
 * as frames of its own, each a synchronized update that moves to each changed row's first cell: the erased one shows
 * "status" and none of the program's rows, and the redraw's last row comes whole after it, the screen there blank.
 * `erased` says it is here. The page's attach offers no zstd, so the frames come as text the gate can read. A held
 * message is stopped before any listener sees it and dispatched again when handed on.
 */
function gateRedraw(gap: number): void {
  let state: "open" | "holding" | "erased" | "releasing" = "open";
  let lastRow = "";
  let now: MessageEvent[] = [];
  let later: MessageEvent[] = [];
  const handedOn = new WeakSet<Event>();
  const gate: RedrawGate = window.redrawGate = { arm: (row) => { state = "holding"; lastRow = row; }, erased: false };
  const hold = (socket: WebSocket, event: MessageEvent): void => {
    const again = (held: MessageEvent): void => {
      const copy = new MessageEvent("message", { data: held.data });
      handedOn.add(copy);
      socket.dispatchEvent(copy);
    };
    const text = (JSON.parse(event.data as string) as { data: string }).data;
    if (state === "holding") {
      now.push(event);
      if (gate.erased || (text.includes("status") && !text.includes(" row "))) gate.erased = true;
      if (gate.erased && text.includes("\x1b[?2026l")) state = "erased";
      return;
    }
    later.push(event);
    if (state === "erased" && text.includes(lastRow)) {
      state = "releasing";
      for (const held of now) again(held);
      setTimeout(() => {
        for (const held of later) again(held);
        state = "open";
        now = [];
        later = [];
      }, gap);
    }
  };
  const Base = window.WebSocket;
  window.WebSocket = class extends Base {
    constructor(...args: ConstructorParameters<typeof WebSocket>) {
      super(...args);
      // registered before any other listener (and the onmessage handler), on the socket itself, not through a subclass
      EventTarget.prototype.addEventListener.call(this, "message", (event: Event) => {
        const data = (event as MessageEvent).data;
        if (state === "open" || handedOn.has(event) || typeof data !== "string" || !data.startsWith('{"type":"pty-data"')) return;
        event.stopImmediatePropagation();
        hold(this, event as MessageEvent);
      });
    }
    override send(data: Parameters<WebSocket["send"]>[0]): void {
      if (typeof data === "string" && data.startsWith("{") && data.includes('"compress"')) {
        const message = JSON.parse(data) as { type?: string; compress?: string };
        if (message.type === "attach") { delete message.compress; data = JSON.stringify(message); }
      }
      super.send(data);
    }
  };
}

/**
 * An init script, after delayInbound: when each pane output message reaches the page's handlers (its size and whether it
 * came compressed), for a failure to say whether the program's output paused longer than the redraw hold (#5454).
 */
function recordPtyArrivals(): void {
  const arrivals: Arrival[] = window.ptyArrivals = [];
  const Base = window.WebSocket;
  window.WebSocket = class extends Base {
    constructor(...args: ConstructorParameters<typeof WebSocket>) {
      super(...args);
      this.addEventListener("message", (event) => {
        const data = (event as MessageEvent).data;
        if (typeof data === "string" && data.startsWith('{"type":"pty-data"')) arrivals.push({ t: performance.now(), size: data.length, zstd: data.includes('"zstd":') });
      });
    }
  };
}

/** An init script: the sizes the page's sockets send for a pane (an attach's or a resize's), in order. */
function recordSentSizes(): void {
  const sizes: [number, number][] = window.sentSizes = [];
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (this: WebSocket, data: Parameters<WebSocket["send"]>[0]) {
    if (typeof data === "string" && /"type":"(attach|resize)"/.test(data)) {
      const { cols, rows } = JSON.parse(data) as { cols: number; rows: number };
      sizes.push([cols, rows]);
    }
    send.call(this, data);
  };
}

/** Records, at the start of every animation frame, how many of the pane's rows show text, and its first row. */
function startRecording(rowSelector: string): void {
  const state = window.redrawFrames = { frames: [] as Frame[], recording: true };
  const frame = (): void => {
    if (!state.recording) return;
    const rows = [...document.querySelectorAll(rowSelector)].map((row) => row.textContent ?? "").filter((text) => /\S/.test(text));
    state.frames.push({ t: performance.now(), filled: rows.length, first: rows[0]?.trim() ?? "" });
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

const rowsInclude = (page: Page, rows: string, text: string) => page.waitForFunction(
  ([rows, text]) => document.querySelector(rows)?.textContent?.includes(text) ?? false, [rows, text] as const, { timeout: 30_000 },
).catch(async (error: unknown) => {
  const now = await page.evaluate((rows) => document.querySelector(rows)?.textContent?.replace(/\s+/g, " ") ?? "(no rows)", rows);
  throw new Error(`the rows never showed ${JSON.stringify(text)}; they show ${JSON.stringify(now.slice(-300))}`, { cause: error });
});

/** the program's screen once it has not changed for half a second: which redraw it shows (0 before any) */
async function settledRedraw(page: Page, rows: string): Promise<number> {
  await rowsInclude(page, rows, ` row ${ROWS - 1}`);
  const label = await page.evaluate((rows) => new Promise<string>((done) => {
    const read = () => document.querySelector(rows)?.textContent?.match(/(start|redraw-\d+) row 0/)?.[1] ?? "";
    let last = read();
    let since = performance.now();
    const frame = (): void => {
      const now = read();
      if (now !== last) { last = now; since = performance.now(); }
      if (last && performance.now() - since >= 500) done(last);
      else requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }), rows);
  return label === "start" ? 0 : Number(label.slice("redraw-".length));
}

await withLiveBrowser({ tempPrefix: "ovis-resize-redraw-" }, async ({ root, origin, createWorkspace, openPage, evidence }) => {
  writeFileSync(join(root, "agy-like.py"), PROGRAM);
  const ws = await createWorkspace({ cwd: root, label: "ovis-test-resize-redraw" });
  const pane = ws.root_pane.pane_id;
  const url = `${origin}/?pane=${encodeURIComponent(pane)}`;
  const rows = shownRows();
  await openPage({
    viewport: { width: 1280, height: 900 },
    settings: { language: "en" },
    url,
    beforeGoto: async (_page, context) => {
      await context.addInitScript(gateRedraw, GAP_MS);
      await context.addInitScript(delayInbound, DELAY_MS);
      await context.addInitScript(recordSentSizes);
      await context.addInitScript(recordPtyArrivals);
    },
  }, async ({ page: desktop }) => {
    await desktop.locator(rows).first().waitFor({ timeout: 30_000 });
    // the program starts once the pty has the desktop's size: herdr's own repaint of the old screen then comes
    // before the program's erase on the resize below, as on a slow runner (it once opened the hold and spent it)
    const sent = await desktop.waitForFunction(() => window.sentSizes.at(-1) ?? null, null, { timeout: 30_000 });
    const [cols, height] = await sent.jsonValue() as [number, number];
    await herdrRpc("pane.send_text", { pane_id: pane, text: `until [ "$(stty size)" = "${height} ${cols}" ]; do sleep 0.05; done; python3 -u agy-like.py\r` });
    const first = await settledRedraw(desktop, rows);

    // the phone opens the pane: the pty takes its size, and the program redraws for it
    await openPage({ phone: true, settings: { language: "en" }, url }, async ({ page: phone }) => {
      await rowsInclude(desktop, rows, `redraw-${first + 1} row ${ROWS - 1}`);
      const before = await settledRedraw(desktop, rows);
      if (evidence) await desktop.screenshot({ path: join(evidence, "resize-redraw-desktop-before.png") });

      // back on the desktop: its window takes the focus, it sends its size, the program redraws in parts
      await desktop.evaluate(startRecording, shownRow());
      writeFileSync(join(root, "armed"), "");
      await desktop.evaluate((row) => window.redrawGate.arm(row), `\x1b[${ROWS};1Hredraw-${before + 1}`);
      await desktop.bringToFront();
      await desktop.evaluate(() => window.dispatchEvent(new Event("focus")));
      await desktop.waitForFunction(() => window.redrawGate.erased, null, { timeout: 30_000 });
      // the erase is on the page: the program writes the rest now, once (a later resize redraws ungated)
      rmSync(join(root, "armed"));
      writeFileSync(join(root, "redraw-gate"), "go");
      await rowsInclude(desktop, rows, `redraw-${before + 1} row ${ROWS - 1}`);
      await desktop.evaluate(() => new Promise<void>((done) => { let left = 10; const next = () => (--left <= 0 ? done() : requestAnimationFrame(next)); requestAnimationFrame(next); }));
      const frames = await desktop.evaluate(() => { window.redrawFrames.recording = false; return window.redrawFrames.frames; });
      if (evidence) {
        writeFileSync(join(evidence, "resize-redraw-frames.json"), JSON.stringify(frames, null, 1));
        await desktop.screenshot({ path: join(evidence, "resize-redraw-desktop-after.png") });
        await phone.screenshot({ path: join(evidence, "resize-redraw-phone.png") });
      }
      const partial = frames.filter((frame) => frame.filled < ROWS);
      assert.ok(frames.length >= 10, `frames were recorded (${frames.length})`);
      assert.ok(frames.some((frame) => frame.first.startsWith(`redraw-${before + 1}`)), "the redraw was drawn");
      const start = frames[0]!.t;
      const arrivals = partial.length === 0 ? [] : (await desktop.evaluate(() => window.ptyArrivals))
        .filter((arrival) => arrival.t >= start - 100 && arrival.t <= partial.at(-1)!.t + 300)
        .map((arrival) => `${Math.round(arrival.t - start)}ms ${arrival.size}${arrival.zstd ? " zstd" : ""}`);
      assert.deepEqual(partial.map((frame) => `${Math.round(frame.t - start)}ms: ${frame.filled} rows, ${JSON.stringify(frame.first)}`), [],
        `the desktop showed the program's erased screen in ${partial.length} of ${frames.length} frames at an ${DELAY_MS} ms delay and a ${GAP_MS} ms gap; pane output reached the page at ${JSON.stringify(arrivals)}`);
      console.log(`ok ${frames.length} frames, every one with the program's ${ROWS} rows`);
    });
  });
  console.log(`PASS a redraw after a resize this viewer sent is drawn whole, never the screen the program erased first (${DELAY_MS} ms delay, ${GAP_MS} ms gap)`);
});
