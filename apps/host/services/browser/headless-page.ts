/**
 * The page an agent's control drives (browser-control.ts): a headless Chrome this server starts for that control alone,
 * with an empty profile in a folder of its own that is deleted when the control ends. The server speaks the Chrome
 * DevTools Protocol to it over the pipe Chrome opens on its file descriptors 3 and 4 (`--remote-debugging-pipe`), so no
 * port is opened that another program on this PC could reach. One Chrome is one page: the browser never sees the PC
 * user's own browser, profile or tabs, nor another control's.
 *
 * Chrome's sandbox stays on. Where it cannot start (a container, a distribution that restricts user namespaces), the
 * control is refused unless the person running Ovis set OVIS_BROWSER_NO_SANDBOX=1.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { browserPanelUrl } from "../../../../packages/protocol/browser-panel.ts";
import { CONTROL_VIEWPORT, type ControlFrame } from "../../../../packages/protocol/browser-control.ts";

export interface ControlledPage {
  readonly targetId: string;
  url(): string;
  title(): string;
  /** waits for the page's load, unless `signal` ends the wait first (the person took the page) */
  navigate(url: string, signal?: AbortSignal): Promise<void>;
  evaluate(script: string): Promise<unknown>;
  /** `beforePress` runs between the move and the press, and stops the click by throwing: the press is never sent */
  click(x: number, y: number, beforePress?: () => void): Promise<void>;
  type(text: string): Promise<void>;
  press(key: string): Promise<void>;
  scroll(dx: number, dy: number): Promise<void>;
  /** the viewport as a PNG, base64 */
  screenshot(): Promise<string>;
  close(): void;
}

export interface PageEvents {
  /** each frame the browser draws of the page */
  readonly onFrame: (frame: ControlFrame) => void;
  /** the browser ended without being closed */
  readonly onExit: () => void;
}

export type OpenPage = (events: PageEvents) => Promise<ControlledPage>;

const LOAD_WAIT_MS = 30_000;
/**
 * The least time between two frames of the page. Chrome sends no frame before the last one is acknowledged, so a page
 * that scrolls or animates is shown at about 10 frames a second: at its own rate (up to 60) the frames' decoding, here
 * and in the window that shows them, took turns with the terminal and doubled its slowest key echoes.
 */
const FRAME_GAP_MS = 100;
const CALL_WAIT_MS = 30_000;

/** Where Chrome, Chromium, Edge or Brave is on this PC: OVIS_CHROME_PATH when set, else the usual places. */
export function findChrome(env: NodeJS.ProcessEnv = process.env): string | null {
  const named = env["OVIS_CHROME_PATH"];
  if (named) return existsSync(named) ? named : null;
  for (const name of ["google-chrome-stable", "google-chrome", "chromium-browser", "chromium", "brave-browser", "microsoft-edge", "chrome"]) {
    const found = Bun.which(name);
    if (found) return found;
  }
  const programs = [env["ProgramFiles"], env["ProgramFiles(x86)"], env["LOCALAPPDATA"]].filter((dir): dir is string => dir !== undefined);
  const places = process.platform === "darwin"
    ? ["Google Chrome.app/Contents/MacOS/Google Chrome", "Chromium.app/Contents/MacOS/Chromium", "Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "Brave Browser.app/Contents/MacOS/Brave Browser"]
      .flatMap((app) => [join("/Applications", app), join(env["HOME"] ?? "", "Applications", app)])
    : process.platform === "win32"
      ? programs.flatMap((dir) => [join(dir, "Google", "Chrome", "Application", "chrome.exe"), join(dir, "Microsoft", "Edge", "Application", "msedge.exe")])
      : [];
  return places.find((place) => existsSync(place)) ?? null;
}

const KEYS: Record<string, { code: string; keyCode: number; text?: string }> = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" }, Tab: { code: "Tab", keyCode: 9 }, Space: { code: "Space", keyCode: 32, text: " " },
  Backspace: { code: "Backspace", keyCode: 8 }, Delete: { code: "Delete", keyCode: 46 }, Escape: { code: "Escape", keyCode: 27 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 }, ArrowUp: { code: "ArrowUp", keyCode: 38 }, ArrowRight: { code: "ArrowRight", keyCode: 39 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 }, Home: { code: "Home", keyCode: 36 }, End: { code: "End", keyCode: 35 },
  PageUp: { code: "PageUp", keyCode: 33 }, PageDown: { code: "PageDown", keyCode: 34 },
};

interface Message { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { message: string }; sessionId?: string }

/** The DevTools Protocol over Chrome's pipe: messages are JSON, each ended by a NUL byte. */
class Pipe {
  private next = 0;
  private buffer = "";
  private readonly waiting = new Map<number, { resolve(result: Record<string, unknown>): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  private readonly listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();
  /** events of sessions other than the page's and the browser's (a popup the page opened), with the session's id */
  private readonly others = new Map<string, Set<(params: Record<string, unknown>, sessionId: string) => void>>();
  private ended: Error | null = null;

  constructor(private readonly output: Writable, input: Readable, private readonly sessionId: () => string | undefined) {
    input.setEncoding("utf8");
    input.on("data", (chunk: string) => {
      this.buffer += chunk;
      for (let at = this.buffer.indexOf("\0"); at >= 0; at = this.buffer.indexOf("\0")) {
        const text = this.buffer.slice(0, at);
        this.buffer = this.buffer.slice(at + 1);
        let message: Message;
        // Chrome is trusted, but one bad message must not take the host down: it is left out
        try { message = JSON.parse(text) as Message; } catch { continue; }
        this.receive(message);
      }
    });
  }

  private receive(message: Message): void {
    if (message.id !== undefined) {
      const call = this.waiting.get(message.id);
      if (call === undefined) return;
      this.waiting.delete(message.id);
      clearTimeout(call.timer);
      if (message.error) call.reject(new Error(message.error.message));
      else call.resolve(message.result ?? {});
      return;
    }
    if (message.method === undefined) return;
    if (message.sessionId !== undefined && message.sessionId !== this.sessionId()) {
      for (const listener of this.others.get(message.method) ?? []) listener(message.params ?? {}, message.sessionId);
      return;
    }
    for (const listener of this.listeners.get(message.method) ?? []) listener(message.params ?? {});
  }

  /** On the page's session, the browser's (`browser`), or a session named (`on`). */
  call(method: string, params: Record<string, unknown> = {}, browser = false, on?: string): Promise<Record<string, unknown>> {
    if (this.ended) return Promise.reject(this.ended);
    const id = ++this.next;
    const sessionId = on ?? (browser ? undefined : this.sessionId());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`${method} got no answer`));
      }, CALL_WAIT_MS);
      this.waiting.set(id, { resolve, reject, timer });
      this.output.write(`${JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) })}\0`);
    });
  }

  on(method: string, listener: (params: Record<string, unknown>) => void): () => void {
    const set = this.listeners.get(method) ?? new Set();
    set.add(listener);
    this.listeners.set(method, set);
    return () => set.delete(listener);
  }

  onOther(method: string, listener: (params: Record<string, unknown>, sessionId: string) => void): void {
    const set = this.others.get(method) ?? new Set();
    set.add(listener);
    this.others.set(method, set);
  }

  end(error: Error): void {
    this.ended ??= error;
    for (const [id, call] of this.waiting) {
      clearTimeout(call.timer);
      call.reject(error);
      this.waiting.delete(id);
    }
  }
}

/** The page's own events for one load: resolves at its `load`, rejects when it did not load. */
function loaded(pipe: Pipe, signal?: AbortSignal): { promise: Promise<void>; stop(): void } {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const timer = setTimeout(() => reject(new Error("the page did not finish loading")), LOAD_WAIT_MS);
  const off = pipe.on("Page.loadEventFired", () => resolve());
  const abort = (): void => reject(new Error("the wait for the page was stopped"));
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  const stop = (): void => { clearTimeout(timer); off(); signal?.removeEventListener("abort", abort); };
  void promise.then(stop, stop);
  return { promise, stop };
}

export const openHeadlessPage: OpenPage = async ({ onFrame, onExit }) => {
  const chrome = findChrome();
  if (chrome === null) throw new Error("no Chrome, Chromium, Edge or Brave found (set OVIS_CHROME_PATH)");
  const profile = mkdtempSync(join(tmpdir(), "ovis-agent-browser-"));
  const args = [
    "--headless=new", "--remote-debugging-pipe", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--disable-background-networking", "--disable-sync", "--disable-component-update", "--mute-audio",
    `--window-size=${CONTROL_VIEWPORT.width},${CONTROL_VIEWPORT.height}`,
    ...(process.env["OVIS_BROWSER_NO_SANDBOX"] === "1" ? ["--no-sandbox"] : []),
    "about:blank",
  ];
  const child: ChildProcess = spawn(chrome, args, { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
  // a process that could not be started reports `error` and may never report `exit`
  let failed: (Error & { code?: string }) | undefined;
  const gone = new Promise<void>((resolve) => { child.once("exit", () => resolve()); child.once("error", (error) => { failed = error; resolve(); }); });
  const [output, input] = [child.stdio[3], child.stdio[4]];
  if (output === null || output === undefined || input === null || input === undefined) {
    await gone;
    rmSync(profile, { recursive: true, force: true });
    throw new Error(`the browser could not be started (${failed?.code ?? "no pipe"})`, { cause: failed });
  }
  let said = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => { said = (said + chunk).slice(-4_000); });
  let sessionId: string | undefined;
  const pipe = new Pipe(output as Writable, input as Readable, () => sessionId);
  let closing = false;
  /** the browser answered and the page is open: only its end after that is the control's to hear */
  let running = false;
  void gone.then(() => {
    pipe.end(new Error("the browser ended"));
    rmSync(profile, { recursive: true, force: true });
    if (!closing && running) onExit();
  });
  const close = (): void => {
    if (closing) return;
    closing = true;
    child.kill("SIGKILL");
  };
  try {
    const started = await Promise.race([pipe.call("Target.getTargets", {}, true), gone.then(() => null)]);
    if (started === null) {
      throw new Error(/No usable sandbox/.test(said)
        ? "Chrome has no usable sandbox here; set OVIS_BROWSER_NO_SANDBOX=1 to run the agent's browser without one"
        : "the browser ended as it started");
    }
    // this Chrome's own first tab: the one page it has
    const target = (started["targetInfos"] as { targetId: string; type: string }[]).find((info) => info.type === "page");
    const targetId = target?.targetId ?? (await pipe.call("Target.createTarget", { url: "about:blank" }, true))["targetId"] as string;
    sessionId = (await pipe.call("Target.attachToTarget", { targetId, flatten: true }, true))["sessionId"] as string;
    // the page stays on this PC's loopback: any other page load, by a link, a redirect or a frame, is refused here
    pipe.on("Fetch.requestPaused", (params) => {
      const requestId = params["requestId"];
      const asked = (params["request"] as { url: string }).url;
      const allowed = asked === "about:blank" || browserPanelUrl(asked) !== null;
      void pipe.call(allowed ? "Fetch.continueRequest" : "Fetch.failRequest", allowed ? { requestId } : { requestId, errorReason: "BlockedByClient" }).catch(() => undefined);
    });
    await pipe.call("Fetch.enable", { patterns: [{ urlPattern: "*", resourceType: "Document", requestStage: "Request" }] });
    // one page: every new target is attached paused, before its first request. A tab the page opens (a link to a new
    // window, window.open) is held so: every request it would send is refused, and only then is it let run, since it
    // may share the page's own process and keep the page waiting while it is held, and closed. Anything else goes on.
    const popups = new Set<string>();
    pipe.onOther("Fetch.requestPaused", (params, popup) => {
      if (popups.has(popup)) void pipe.call("Fetch.failRequest", { requestId: params["requestId"], errorReason: "BlockedByClient" }, false, popup).catch(() => undefined);
    });
    pipe.on("Target.attachedToTarget", (params) => {
      const info = params["targetInfo"] as { targetId: string; type: string };
      const attached = params["sessionId"] as string;
      if (info.targetId === targetId) return;
      if (info.type !== "page") {
        if (params["waitingForDebugger"] === true) void pipe.call("Runtime.runIfWaitingForDebugger", {}, false, attached).catch(() => undefined);
        return;
      }
      popups.add(attached);
      void pipe.call("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] }, false, attached)
        .then(() => pipe.call("Runtime.runIfWaitingForDebugger", {}, false, attached))
        .catch(() => undefined)
        .then(() => pipe.call("Target.closeTarget", { targetId: info.targetId }, true))
        .catch(() => undefined);
    });
    await pipe.call("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, true);
    await pipe.call("Page.enable");
    await pipe.call("Emulation.setDeviceMetricsOverride", { ...CONTROL_VIEWPORT, deviceScaleFactor: 1, mobile: false });
    let url = "about:blank";
    let title = "";
    const look = async (): Promise<void> => {
      const answer = await pipe.call("Runtime.evaluate", { expression: "[location.href, document.title]", returnByValue: true });
      [url, title] = (answer["result"] as { value: [string, string] }).value;
    };
    pipe.on("Page.screencastFrame", (params) => {
      const metadata = params["metadata"] as { deviceWidth: number; deviceHeight: number };
      onFrame({ data: `data:image/jpeg;base64,${params["data"] as string}`, width: metadata.deviceWidth, height: metadata.deviceHeight });
      setTimeout(() => void pipe.call("Page.screencastFrameAck", { sessionId: params["sessionId"] }).catch(() => undefined), FRAME_GAP_MS);
    });
    await pipe.call("Page.startScreencast", { format: "jpeg", quality: 60, maxWidth: CONTROL_VIEWPORT.width, maxHeight: CONTROL_VIEWPORT.height });
    running = true;
    const mouse = (type: string, x: number, y: number, extra: Record<string, unknown> = {}) => pipe.call("Input.dispatchMouseEvent", { type, x, y, ...extra });
    const key = async (pressed: string): Promise<void> => {
      const named = KEYS[pressed];
      const down = named === undefined
        ? { key: pressed, text: pressed, unmodifiedText: pressed }
        : { key: pressed === "Space" ? " " : pressed, code: named.code, windowsVirtualKeyCode: named.keyCode, ...(named.text === undefined ? {} : { text: named.text, unmodifiedText: named.text }) };
      await pipe.call("Input.dispatchKeyEvent", { type: down.text === undefined ? "rawKeyDown" : "keyDown", ...down });
      await pipe.call("Input.dispatchKeyEvent", { type: "keyUp", ...down, text: undefined, unmodifiedText: undefined });
    };
    return {
      targetId,
      url: () => url,
      title: () => title,
      async navigate(to, signal) {
        const load = loaded(pipe, signal);
        // the person took the page: the load is stopped, and its answer (a slow server's headers) is not waited for
        const stopped = new Promise<never>((_, reject) => {
          const stop = (): void => { void pipe.call("Page.stopLoading").catch(() => undefined); reject(new Error("the wait for the page was stopped")); };
          if (signal?.aborted) stop();
          else signal?.addEventListener("abort", stop, { once: true });
        });
        stopped.catch(() => undefined);
        const asked = pipe.call("Page.navigate", { url: to });
        asked.catch(() => undefined);
        const answer = await Promise.race([asked, stopped]).catch((error: unknown) => { load.stop(); throw error; });
        if (typeof answer["errorText"] === "string" && answer["errorText"] !== "") {
          load.stop();
          await look().catch(() => undefined);
          throw new Error(answer["errorText"]);
        }
        // a change of the address within the same document fires no load
        if (answer["loaderId"] === undefined) load.stop();
        else await load.promise;
        await look();
      },
      async evaluate(script) {
        const answer = await pipe.call("Runtime.evaluate", { expression: script, returnByValue: true, awaitPromise: true });
        if (answer["exceptionDetails"] !== undefined) throw new Error("the page's script failed");
        return (answer["result"] as { value?: unknown }).value;
      },
      async click(x, y, beforePress) {
        await mouse("mouseMoved", x, y);
        beforePress?.();
        await mouse("mousePressed", x, y, { button: "left", clickCount: 1 });
        await mouse("mouseReleased", x, y, { button: "left", clickCount: 1 });
        await look().catch(() => undefined);
      },
      async type(text) {
        await pipe.call("Input.insertText", { text });
      },
      async press(pressed) {
        await key(pressed);
        await look().catch(() => undefined);
      },
      async scroll(dx, dy) {
        await mouse("mouseWheel", CONTROL_VIEWPORT.width / 2, CONTROL_VIEWPORT.height / 2, { deltaX: dx, deltaY: dy });
      },
      async screenshot() {
        return (await pipe.call("Page.captureScreenshot", { format: "png" }))["data"] as string;
      },
      close,
    };
  } catch (error) {
    close();
    await gone;
    throw error;
  }
};
