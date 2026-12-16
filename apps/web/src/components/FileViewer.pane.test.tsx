import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import type { FileInfo } from "../../../../packages/protocol/files.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { stubGlobals } from "../lib/test-helpers.ts";
import { nativeTransport, setTransport } from "../lib/transport.ts";
import { FileViewer } from "./FileViewer.tsx";

const INFO: FileInfo = { path: "/w/docs/guide.md", name: "guide.md", size: 12, modified: "2026-12-01T00:00:00Z", mime: "text/markdown; charset=utf-8", kind: "text" };

describe("the file viewer as a tab of a pane's document panel", () => {
  let page: Page;
  let restoreGlobals: () => void;
  let refusedWith: number | null;
  let stats: string[];

  beforeEach(() => {
    page = openPage("http://localhost:7317/");
    restoreGlobals = stubGlobals({ MutationObserver: page.window.MutationObserver, ResizeObserver: page.window.ResizeObserver, CSS: page.window.CSS });
    Object.defineProperty(page.window, "matchMedia", { configurable: true, writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
    Object.defineProperty(page.window.navigator, "languages", { configurable: true, value: ["en"] });
    refusedWith = null;
    stats = [];
    setTransport({
      ...nativeTransport,
      fetch: async (input) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://localhost:7317");
        if (url.pathname === "/api/fs/stat") {
          stats.push(url.searchParams.get("path") ?? "");
          return refusedWith === null ? Response.json(INFO) : Response.json({ error: { code: refusedWith === 404 ? "not_found" : "open_refused", message: "refused" } }, { status: refusedWith });
        }
        if (url.pathname === "/api/fs/file") return new Response("# Guide\n\nBody of the guide.\n", { headers: { "content-type": "text/markdown" } });
        return Response.json({ error: { code: "not_found", message: "no such thing" } }, { status: 404 });
      },
      resourceUrl: async (path) => path,
    });
  });

  afterEach(async () => {
    await page.close();
    setTransport(nativeTransport);
    restoreGlobals();
  });

  const flush = async (check: () => boolean): Promise<void> => {
    const deadline = Date.now() + 2_000;
    while (!check()) {
      if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
      await act(async () => { await Promise.resolve(); });
    }
  };
  const located: string[] = [];
  const draw = (path: string, revision = 0) => page.render(createElement(SettingsProvider, null, createElement(FileViewer, {
    pane: true, path, paneId: "p1", revision, onClose: () => {}, onLocated: (found: string) => { located.push(found); },
  })));
  const gone = () => page.container.querySelector<HTMLElement>(".file-viewer-gone");

  it("draws the toolbar and the file with no frame, name or close of its own", async () => {
    await draw("docs/guide.md");
    await flush(() => page.container.querySelector(".file-viewer-markdown") !== null);
    const viewer = page.one("section.file-viewer-pane");
    expect(viewer.querySelector(".file-viewer-toolbar .file-viewer-actions")).not.toBeNull();
    expect(viewer.querySelector(".file-viewer-header")).toBeNull();
    expect(viewer.querySelector('[aria-label="Close file"]')).toBeNull();
    expect(page.container.querySelector("aside.file-panel, [role=dialog]")).toBeNull();
    expect(viewer.textContent).toContain("Body of the guide.");
  });

  it("tells the full path the PC named the file by, and reads the file again for a new revision", async () => {
    located.length = 0;
    await draw("docs/guide.md");
    await flush(() => located.length > 0);
    expect(located).toEqual(["/w/docs/guide.md"]);
    expect(stats).toEqual(["docs/guide.md"]);
    await draw("docs/guide.md", 1);
    await flush(() => stats.length === 2);
    expect(stats).toEqual(["docs/guide.md", "docs/guide.md"]);
  });

  it("reads nothing again when it is handed the file back under the PC's full path, and asks by that path from then on", async () => {
    located.length = 0;
    await draw("docs/guide.md");
    await flush(() => page.container.querySelector(".file-viewer-markdown") !== null && located.length > 0);
    await draw("/w/docs/guide.md");
    await act(async () => { for (let turn = 0; turn < 8; turn++) await Promise.resolve(); });
    expect(stats).toEqual(["docs/guide.md"]);
    expect(page.container.textContent).toContain("Body of the guide.");
    await draw("/w/docs/guide.md", 1);
    await flush(() => stats.length === 2);
    expect(stats).toEqual(["docs/guide.md", "/w/docs/guide.md"]);
  });

  it("says a file that is no longer there is gone, with the path it was looked for at, and reads it again on Try again", async () => {
    refusedWith = 404;
    await draw("/w/docs/guide.md");
    await flush(() => gone() !== null);
    expect(gone()!.getAttribute("role")).toBe("alert");
    expect(gone()!.dataset["failure"]).toBe("missing");
    expect(gone()!.querySelector(".file-viewer-gone-path")!.textContent).toBe("/w/docs/guide.md");
    expect(page.container.querySelector(".file-viewer-toolbar")).toBeNull();

    refusedWith = null;
    await act(async () => { gone()!.querySelector("button")!.click(); });
    await flush(() => page.container.querySelector(".file-viewer-markdown") !== null);
    expect(gone()).toBeNull();
    expect(page.container.textContent).toContain("Body of the guide.");
  });

  it("says a file the PC now refuses was refused, apart from a missing one", async () => {
    refusedWith = 403;
    await draw("/w/docs/guide.md");
    await flush(() => gone() !== null);
    expect(gone()!.dataset["failure"]).toBe("forbidden");
  });
});
