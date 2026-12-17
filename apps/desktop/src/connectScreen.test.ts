import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = readFileSync(join(import.meta.dir, "..", "renderer", "connect.js"), "utf8");

interface Element { hidden: boolean; disabled: boolean; textContent: string; dataset: Record<string, string>; addEventListener(type: string, listener: () => void): void; click(): void }

function screen() {
  const elements = new Map<string, Element>();
  const element = (id: string): Element => {
    if (!elements.has(id)) {
      const clicks: (() => void)[] = [];
      elements.set(id, { hidden: id === "update", disabled: false, textContent: "", dataset: {}, addEventListener: (type, listener) => { if (type === "click") clicks.push(listener); }, click: () => { for (const listener of clicks) listener(); } });
    }
    return elements.get(id)!;
  };
  let answer: (update: unknown) => void = () => undefined;
  const listeners: ((update: unknown) => void)[] = [];
  let showStatus: (status: unknown) => void = () => undefined;
  const sent: string[] = [];
  const window = {
    ovisDesktop: { status: () => new Promise(() => undefined), onStatus: (listener: (status: unknown) => void) => { showStatus = listener; }, retry: () => sent.push("retry"), showLogs: () => sent.push("logs"), act: () => sent.push("act") },
    ovisUpdate: {
      current: () => new Promise((resolve) => { answer = resolve; }),
      onChange: (listener: (update: unknown) => void) => { listeners.push(listener); return () => undefined; },
      install: () => new Promise(() => undefined),
      close: () => undefined,
    },
  };
  const document = { documentElement: { lang: "en" }, querySelectorAll: () => [], getElementById: element };
  new Function("document", "window", "navigator", source)(document, window, { language: "en-US" });
  return {
    answer: (update: unknown) => answer(update),
    tell: (update: unknown) => { for (const listener of listeners) listener(update); },
    line: () => element("update").hidden ? null : `${element("update-text").textContent} / ${element("update-install").textContent}`,
    status: (status: unknown) => showStatus(status),
    element,
    sent,
  };
}

const failed = {
  core: "ok", server: "failed", versions: null,
  detail: "The Ovis server stopped (exit code 1)\nOvis cannot listen on 127.0.0.1:43817: the port is in use.",
  failure: { cause: "port-in-use", action: "free-port", sentence: "Another program is using the port Ovis needs.", label: "Quit python3 to free the port", details: "Details", retry: "Try again", logs: "Show logs" },
};

describe("the connection screen's start failure", () => {
  it("shows one plain sentence and one action, the raw detail only behind Details", () => {
    const page = screen();
    page.status(failed);
    const shown = (id: string) => page.element(id).hidden ? null : page.element(id).textContent;
    expect({ sentence: shown("sentence"), action: shown("action"), detail: shown("detail"), details: shown("details") })
      .toEqual({ sentence: failed.failure.sentence, action: "Quit python3 to free the port", detail: null, details: "Details" });
    page.element("details").click();
    expect(shown("detail")).toBe(failed.detail);
  });

  it("sends the action itself, never its words: main reads which one from its own status", () => {
    const page = screen();
    page.status(failed);
    page.element("action").click();
    expect(page.sent).toEqual(["act"]);
  });

  it("keeps Try again and Show logs behind Details, Try again only when the action is not a retry, and hides it all while starting", () => {
    const page = screen();
    page.status(failed);
    expect([page.element("retry").hidden, page.element("logs").hidden]).toEqual([true, true]);
    page.element("details").click();
    expect([page.element("retry").hidden, page.element("logs").hidden]).toEqual([false, false]);
    page.status({ ...failed, failure: { ...failed.failure, action: "retry", label: "Try again" } });
    expect([page.element("retry").hidden, page.element("logs").hidden]).toEqual([true, false]);
    page.status({ core: "pending", server: "pending", detail: "", versions: null, failure: null });
    expect([page.element("sentence").hidden, page.element("action").hidden, page.element("details").hidden, page.element("detail").hidden]).toEqual([true, true, true, true]);
  });
});

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const ready = { version: "0.5.3", closed: false, text: "Ovis 0.5.3 is ready", action: "Restart to Update" };

describe("the connection screen's update line", () => {
  it("shows the update the app answers with, in the app's words, also one whose line was closed", async () => {
    const page = screen();
    expect(page.line()).toBeNull();
    page.answer({ ...ready, closed: true });
    await settled();
    expect(page.line()).toBe("Ovis 0.5.3 is ready / Restart to Update");
  });

  it("follows the app: a download that finishes later, and an offer withdrawn", async () => {
    const page = screen();
    page.answer(null);
    await settled();
    page.tell(ready);
    expect(page.line()).toBe("Ovis 0.5.3 is ready / Restart to Update");
    page.tell(null);
    expect(page.line()).toBeNull();
  });

  it("keeps an update told of before the answer to its asking arrives: that answer was read before it", async () => {
    const page = screen();
    page.tell(ready);
    page.answer(null);
    await settled();
    expect(page.line()).toBe("Ovis 0.5.3 is ready / Restart to Update");
  });
});
