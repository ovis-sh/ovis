import { afterEach, expect, it, mock, spyOn } from "bun:test";
import { shareBrowserPage, shareComputerView } from "./browser-share.ts";
import { watchBrowserContext } from "./browser-context.ts";
import { EventEmitter } from "node:events";

afterEach(() => { mock.restore(); });

const settings = { url: "http://127.0.0.1:7423", terminalId: "terminal" };
const selected = { workspace_id: "w", tab_id: "a", pane_id: "p", terminal_id: "terminal", agent: "claude" };
const sample = new Uint8Array([255, 216, 255, 1, 255, 217]);
const source = () => ({ isClosed: () => false, screenshot: mock(async () => sample) });

function fixture(panes = [selected]) {
  const messages: Record<string, unknown>[] = [];
  const respond = async (url: unknown, init?: Pick<RequestInit, "credentials" | "redirect" | "headers" | "body">) => {
    expect(init?.credentials).toBe("omit");
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).get("x-ovis-client")).toBe("ovis-sdk");
    const path = new URL(String(url)).pathname;
    if (path === "/api/health") return Response.json({ web_ui: { boot_id: "boot" } });
    if (path === "/api/session") return Response.json({ snapshot: { herdr_lifetime: "life", panes } });
    expect(path).toBe("/api/fap/views");
    if (typeof init?.body !== "string") throw new Error("Expected JSON");
    const body = JSON.parse(init.body) as Record<string, unknown>;
    messages.push(body);
    return Response.json(body.action === "publish" ? { id: "bs_examplePage", publisher: "private-publisher" } : {});
  };
  const read = spyOn(globalThis, "fetch").mockImplementation(Object.assign(respond, { preconnect: fetch.preconnect }));
  return { read, messages };
}

class TestPage extends EventEmitter {
  at = "about:blank";
  url() { return this.at; }
  isClosed() { return false; }
  screenshot = mock(async () => sample);
  visit(address: string) { this.at = address; this.emit("framenavigated"); }
}

it("auto-publishes only new task pages on an allowed origin, and a departure permanently revokes the page", async () => {
  const { messages } = fixture();
  const context = new EventEmitter();
  const ready = Promise.withResolvers<string>();
  const watcher = await watchBrowserContext(context, { ...settings, origins: ["https://work.example.org"], onReady: ready.resolve });
  const page = new TestPage(), foreign = new TestPage();
  try {
    context.emit("page", foreign);
    foreign.visit("https://work.example.org.other.test/");
    foreign.visit("https://work.example.org/after");
    context.emit("page", page);
    expect(messages).toEqual([]);
    page.visit("https://work.example.org/report?private=yes");
    context.emit("page", page);
    expect(await ready.promise).toBe("bs_examplePage");
    expect(page.screenshot).toHaveBeenCalledTimes(1);
    expect(foreign.screenshot).not.toHaveBeenCalled();
    page.visit("https://login.example.org/");
    page.visit("https://work.example.org/");
    expect(page.listenerCount("framenavigated")).toBe(0);
    expect(JSON.stringify(messages)).not.toContain("private=yes");
    expect(messages.map(m => m.action)).toEqual(["publish", "picture", "stop"]);
  } finally { await watcher.stop(); }
  expect(context.listenerCount("page")).toBe(0);
});

it("stops an in-flight picture when the page leaves the task origin", async () => {
  const { messages } = fixture();
  const context = new EventEmitter();
  const watcher = await watchBrowserContext(context, { ...settings, origins: ["http://localhost:1234"] });
  const page = new TestPage();
  const captured = Promise.withResolvers<void>();
  page.screenshot.mockImplementation(async () => {
    page.visit("http://localhost:5678/");
    captured.resolve();
    return sample;
  });
  context.emit("page", page);
  page.visit("http://localhost:1234/");
  await captured.promise;
  await watcher.stop();
  expect(messages.map(m => m.action)).toEqual(["publish", "stop"]);
});

it("does not follow an old context to a replacement terminal or accept wildcard origins", async () => {
  const people = [{ ...selected }];
  const { messages } = fixture(people);
  const context = new EventEmitter();
  for (const invalid of [[], ["https://*.example.com"], ["https://example.org/path"], ["file:///"]]) {
    await expect(watchBrowserContext(context, { ...settings, origins: invalid })).rejects.toThrow();
  }
  const unavailable = Promise.withResolvers<void>();
  const watcher = await watchBrowserContext(context, { ...settings, origins: ["https://example.com"], onUnavailable: unavailable.resolve });
  people[0]!.tab_id = "new";
  const page = new TestPage();
  context.emit("page", page);
  page.visit("https://example.com/");
  await unavailable.promise;
  await watcher.stop();
  expect(messages).toEqual([]);
  expect(page.screenshot).not.toHaveBeenCalled();
});

it("publishes a provider-owned computer viewport without starting a browser or an input channel", async () => {
  const { messages } = fixture();
  const screen = source();
  const live = await shareComputerView(screen, settings);
  try {
    expect(screen.screenshot).toHaveBeenCalledTimes(1);
    expect(messages.length).toBe(2);
    expect(messages.every(m => m.scope === "computer-view")).toBe(true);
  } finally { await live.stop(); }
  expect(messages.map(m => m.action)).toEqual(["publish", "picture", "stop"]);
});

it("shares only the supplied viewport, discloses no publishing grant, and stops once", async () => {
  const { messages } = fixture();
  const page = source();
  const live = await shareBrowserPage(page, settings);
  try {
    expect(page.screenshot).toHaveBeenCalledTimes(1);
    expect(live.panelId).toBe("bs_examplePage");
    expect(JSON.stringify(live)).not.toContain("private-publisher");
    expect(messages[0]).toEqual({ scope: "browser-tab", action: "publish", lifetime: "life", bootId: "boot",
      workspaceId: "w", tabId: "a", paneId: "p", terminalId: "terminal" });
    expect(messages[1]).toEqual({ scope: "browser-tab", action: "picture", bootId: "boot",
      id: live.panelId, publisher: "private-publisher", frame: "data:image/jpeg;base64,/9j/Af/Z" });
  } finally { await Promise.all([live.stop(), live.stop(), live.ended]); }
  expect(messages.map(m => m.action)).toEqual(["publish", "picture", "stop"]);
});

it("refuses off-host publication and closed or ambiguous pages before taking a picture", async () => {
  const { read, messages } = fixture([selected, selected]);
  const page = source();
  for (const url of ["https://example.org", "http://localhost:80/page", "file:///tmp", "http://localhost:8080/?x=y"]) {
    await expect(shareBrowserPage(page, { ...settings, url })).rejects.toThrow();
  }
  await expect(shareBrowserPage({ ...page, isClosed: () => true }, settings)).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
  await expect(shareBrowserPage(page, settings)).rejects.toThrow("verify");
  expect(page.screenshot).not.toHaveBeenCalled();
  expect(messages).toEqual([]);
});

it("never forwards a late picture from a cancelled source", async () => {
  const { messages } = fixture();
  const controller = new AbortController();
  const page = { isClosed: () => false, screenshot: async () => { controller.abort(); return sample; } };
  await expect(shareBrowserPage(page, { ...settings, signal: controller.signal })).rejects.toThrow();
  expect(messages.map(m => m.action)).toEqual(["publish", "stop"]);
});

it("bounds retries for a large viewport and releases a grant when capture fails", async () => {
  const { messages } = fixture();
  const screenshot = mock(async () => new Uint8Array(205_000));
  await expect(shareBrowserPage({ isClosed: () => false, screenshot }, settings)).rejects.toThrow("too large");
  expect(screenshot).toHaveBeenCalledTimes(3);
  expect(messages.map(m => m.action)).toEqual(["publish", "stop"]);
});
