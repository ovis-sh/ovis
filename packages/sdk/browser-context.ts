import { publicationTarget, publishViewport, type BrowserPageOptions, type BrowserPageSource, type SharedBrowserPage } from "./browser-share.ts";

interface Page extends BrowserPageSource {
  url(): string;
  on(event: "framenavigated" | "close", listener: () => void): unknown;
  off(event: "framenavigated" | "close", listener: () => void): unknown;
}

/** Only events for new pages in the caller's own context. No page enumeration or debugging endpoint. */
export interface BrowserContextSource {
  on(event: "page", listener: (page: Page) => void): unknown;
  on(event: "close", listener: () => void): unknown;
  off(event: "page", listener: (page: Page) => void): unknown;
  off(event: "close", listener: () => void): unknown;
}

export interface BrowserWatchOptions extends BrowserPageOptions {
  /** Exact HTTP(S) origins of the task. No wildcard or URL path. */
  origins: readonly string[];
  onReady?: (panelId: string) => void;
  onUnavailable?: () => void;
}

export interface BrowserContextWatch {
  stop(): Promise<void>;
}

function permitted(address: string, origins: ReadonlySet<string>) {
  try {
    const url = new URL(address);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password && origins.has(url.origin);
  } catch { return false; }
}

/** Register once, before opening the first task page. Leaving the approved origins, revoking
 * a share or changing the terminal ends that page permanently, even if it later navigates back. */
export async function watchBrowserContext(context: BrowserContextSource, options: BrowserWatchOptions): Promise<BrowserContextWatch> {
  const origins = new Set(options.origins.map(value => {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.origin === "null" || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash || url.hostname.includes("*")) throw new Error("Choose exact HTTP(S) origins");
    return url.origin;
  }));
  if (!origins.size) throw new Error("Choose at least one origin");
  const { url, terminalId, signal } = options;
  const { identity } = await publicationTarget(options, "browser-tab");
  signal?.throwIfAborted();
  const bound = new Map<Page, () => Promise<void>>();
  const seen = new WeakSet<Page>();
  let stopped: Promise<void> | undefined;
  const attach = (page: Page) => {
    if (stopped || seen.has(page) || page.isClosed()) return;
    seen.add(page);
    const abort = new AbortController();
    let pending: Promise<SharedBrowserPage> | undefined;
    const close = async () => {
      if (!bound.delete(page)) return;
      page.off("close", leave);
      page.off("framenavigated", check);
      abort.abort();
      if (pending) await pending.then(p => p.stop(), () => {});
    };
    const leave = () => { void close(); };
    const live = () => !abort.signal.aborted && !page.isClosed() && permitted(page.url(), origins);
    const check = () => {
      if (!pending && page.url() === "about:blank") return;
      if (!live()) { leave(); return; }
      if (pending) return;
      pending = publishViewport({
        isClosed: () => !live(),
        screenshot: settings => page.screenshot(settings),
      }, { url, terminalId, signal: abort.signal }, "browser-tab", identity);
      void pending.then(view => {
        void view.ended.then(leave);
        if (live()) options.onReady?.(view.panelId);
      }, () => {
        const notify = !abort.signal.aborted;
        leave();
        if (notify) options.onUnavailable?.();
      }).catch(leave);
    };
    bound.set(page, close);
    page.on("close", leave);
    page.on("framenavigated", check);
    check();
  };
  const stop = () => {
    if (!stopped) {
      context.off("page", attach);
      context.off("close", end);
      signal?.removeEventListener("abort", end);
      stopped = Promise.all([...bound.values()].map(release => release())).then(() => {});
    }
    return stopped;
  };
  const end = () => { void stop(); };
  context.on("page", attach);
  context.on("close", end);
  signal?.addEventListener("abort", end, { once: true });
  return { stop };
}
