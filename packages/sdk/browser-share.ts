import { MAX_SHARED_JPEG, type BrowserPublisher } from "../protocol/browser-panel.ts";
import { displayIdentity, FAP_VIEWS_PATH } from "../protocol/fap-views.ts";
import type { SessionSnapshot } from "../protocol/protocol.ts";
import { createHttpTransport } from "./transport.ts";

/** A caller-owned page, such as a Playwright Page. This is the whole interface.
 * No access to the browser, context, navigation, cookies, titles, URLs or input. */
export interface BrowserPageSource {
  screenshot(options: { type: "jpeg"; quality: number; scale: "css"; timeout: number }): Promise<Uint8Array>;
  isClosed(): boolean;
}

export interface BrowserPageOptions {
  /** The local Ovis host of the harness's own HC terminal. */
  url: string;
  terminalId: string;
  signal?: AbortSignal;
}

export interface SharedBrowserPage {
  readonly panelId: string;
  readonly ended: Promise<void>;
  stop(): Promise<void>;
}

function jpeg(bytes: Uint8Array): string {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw new Error("Expected a JPEG viewport");
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return "data:image/jpeg;base64," + btoa(text);
}

/** Publish just this viewport to direct Ovis owner windows until stopped. The caller
 * explicitly supplies the page it owns. The helper never scans tabs or connects via CDP. */
export function shareBrowserPage(page: BrowserPageSource, options: BrowserPageOptions): Promise<SharedBrowserPage> {
  return publishViewport(page, options, "browser-tab");
}

/** A computer-use provider supplies images of its own authorized surface. This helper cannot
 * find an operating system window, record a screen, read audio or inject input. */
export function shareComputerView(view: BrowserPageSource, options: BrowserPageOptions): Promise<SharedBrowserPage> {
  return publishViewport(view, options, "computer-view");
}

type ViewScope = "browser-tab" | "computer-view";

export async function publicationTarget(options: BrowserPageOptions, scope: ViewScope) {
  const { terminalId, signal } = options;
  const url = new URL(options.url);
  if (!terminalId || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.username || url.password
    || url.pathname !== "/" || url.search || url.hash || !["http:", "https:"].includes(url.protocol)) {
    throw new Error("Choose the harness's own terminal and local Ovis host");
  }
  signal?.throwIfAborted();
  const api = createHttpTransport({ url: url.origin, client: { name: "ovis-sdk", tool: scope === "computer-view" ? "computer.share" : "browser.share" } });
  const request = async <T>(path: string, body?: object, ending = false): Promise<T> => {
    const timeout = AbortSignal.timeout(5000);
    const response = await api.fetch(path, {
      signal: signal && !ending ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: "error", credentials: "omit", cache: "no-store",
      ...(body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error("Ovis could not share this page (" + response.status + ")");
    return await response.json() as T;
  };
  const health = await request<{ web_ui?: { boot_id?: string } }>("/api/health");
  const bootId = health.web_ui?.boot_id;
  const { snapshot } = await request<{ snapshot: SessionSnapshot }>("/api/session");
  const own = snapshot.panes.filter(p => p.terminal_id === terminalId);
  const pane = own[0];
  if (!bootId || !snapshot.herdr_lifetime || own.length !== 1 || !pane?.agent || pane.restore_error) {
    throw new Error("Could not verify the harness terminal");
  }
  const identity = displayIdentity(bootId, snapshot.herdr_lifetime, pane);
  return { identity, request, bootId, lifetime: snapshot.herdr_lifetime, pane };
}

export async function openViewport(options: BrowserPageOptions, scope: ViewScope, matches?: (identity: string) => boolean, taskId?: string) {
  const { terminalId, signal } = options;
  const { identity, request, bootId, lifetime, pane } = await publicationTarget(options, scope);
  signal?.throwIfAborted();
  if (matches && !matches(identity)) throw new Error("The original Ovis terminal changed");
  const header = { scope, bootId };
  const grant = await request<BrowserPublisher>(FAP_VIEWS_PATH, {
    ...header, action: "publish", lifetime, workspaceId: pane.workspace_id, ...(taskId && { taskId }),
    tabId: pane.tab_id, paneId: pane.pane_id, terminalId,
  });
  if (!grant?.id || !grant.publisher) throw new Error("This host cannot publish browser tabs");
  const body = { ...header, id: grant.id, publisher: grant.publisher };
  return {
    panelId: grant.id,
    picture: (frame: string) => request(FAP_VIEWS_PATH, { ...body, action: "picture", frame }),
    stop: () => request(FAP_VIEWS_PATH, { ...body, action: "stop" }, true),
  };
}

export async function publishViewport(page: BrowserPageSource, options: BrowserPageOptions, scope: ViewScope, bound?: string): Promise<SharedBrowserPage> {
  const { signal } = options;
  if (page.isClosed()) throw new Error("This page has closed");
  const grant = await openViewport(options, scope, identity => !bound || identity === bound);
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finish!: () => void;
  const ended = new Promise<void>(resolve => { finish = resolve; });
  const stop = async () => {
    if (stopped) return ended;
    stopped = true;
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    try { await grant.stop(); }
    catch { /* A dropped connection also expires at the host. */ }
    finally { finish(); }
  };
  const cancel = () => { void stop(); };
  const send = async () => {
    if (stopped || signal?.aborted || page.isClosed()) return stop();
    for (const quality of [65, 37, 16]) {
      const frame = await page.screenshot({ type: "jpeg", quality, scale: "css", timeout: 3000 });
      if (stopped || signal?.aborted || page.isClosed()) return stop();
      if (frame.length * 4 / 3 + 26 > MAX_SHARED_JPEG) continue;
      await grant.picture(jpeg(frame));
      if (!stopped) timer = setTimeout(() => { void send().catch(cancel); }, 650);
      return;
    }
    throw new Error("This viewport is too large to share. Use a smaller browser window.");
  };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    await send();
    if (stopped) throw new Error("The browser share ended before the first frame");
    return { panelId: grant.panelId, stop, ended };
  } catch (error) {
    await stop();
    throw error;
  }
}
