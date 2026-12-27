import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import type { FileInfo } from "../../../../packages/protocol/files.ts";
import { MAX_INLINE_IMAGE_BYTES } from "../lib/markdownImages.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { stubGlobals } from "../lib/test-helpers.ts";
import { nativeTransport, setTransport, type Transport } from "../lib/transport.ts";
import { FileViewer, type FileViewerProps } from "./FileViewer.tsx";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const IMAGE_INFO: FileInfo = {
  path: "/w/figures/fig1.png",
  name: "fig1.png",
  size: PNG_BYTES.byteLength,
  modified: "2026-12-24T00:00:00Z",
  mime: "image/png",
  kind: "image",
};

class FakeClipboardItem {
  readonly items: Record<string, Blob | Promise<Blob>>;
  constructor(items: Record<string, Blob | Promise<Blob>>) {
    this.items = items;
  }
}

describe("FileViewer image copy", () => {
  let page: Page;
  let restoreGlobals: () => void;
  let savedClipboard: PropertyDescriptor | undefined;
  let clipboardWrite: ((items: unknown[]) => Promise<void>) | undefined;
  let written: FakeClipboardItem[];

  beforeEach(() => {
    page = openPage("http://localhost:7317/");
    written = [];
    clipboardWrite = async (items) => {
      written.push(...(items as FakeClipboardItem[]));
      for (const item of items as FakeClipboardItem[]) {
        for (const value of Object.values(item.items)) await Promise.resolve(value);
      }
    };
    restoreGlobals = stubGlobals({
      MutationObserver: page.window.MutationObserver,
      ResizeObserver: page.window.ResizeObserver,
      CSS: page.window.CSS,
      ClipboardItem: FakeClipboardItem,
    });
    Object.defineProperty(page.window, "matchMedia", {
      configurable: true,
      writable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    });
    Object.defineProperty(page.window.navigator, "languages", { configurable: true, value: ["en"] });
    savedClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        write: (items: unknown[]) => clipboardWrite ? clipboardWrite(items) : Promise.reject(new Error("blocked")),
      },
    });
  });

  afterEach(async () => {
    await page.close();
    setTransport(nativeTransport);
    restoreGlobals();
    if (savedClipboard) Object.defineProperty(navigator, "clipboard", savedClipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  });

  const flush = async (check: () => boolean): Promise<void> => {
    const deadline = Date.now() + 2_000;
    while (!check()) {
      if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    }
  };

  async function openImage(
    info: FileInfo = IMAGE_INFO,
    viewerProps: Partial<FileViewerProps> = {},
    transport: Partial<Pick<Transport, "kind" | "resourceUrl">> = {},
  ): Promise<void> {
    setTransport({
      ...nativeTransport,
      fetch: async (input) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes("/api/fs/stat")) return Response.json(info);
        if (url.includes("/api/fs/file")) return new Response(PNG_BYTES, { headers: { "content-type": "image/png" } });
        return new Response(null, { status: 404 });
      },
      resourceUrl: async (path) => path,
      ...transport,
    });
    await page.render(createElement(SettingsProvider, null, createElement(FileViewer, {
      path: info.path,
      paneId: "p1",
      onClose: () => {},
      ...viewerProps,
    })));
  }

  function setCurrentSrc(img: HTMLImageElement): void {
    const src = img.getAttribute("src") ?? "";
    Object.defineProperty(img, "currentSrc", { configurable: true, value: src });
  }

  it.each([
    ["modal", {}],
    ["pane tab", { pane: true }],
    ["standalone page", { page: true }],
  ] as const)("copies the shown PNG image to the clipboard in %s mode", async (_label, props) => {
    await openImage(IMAGE_INFO, props);
    await flush(() => document.querySelector<HTMLImageElement>("img.file-viewer-media")?.getAttribute("src") !== null);

    const img = document.querySelector<HTMLImageElement>("img.file-viewer-media")!;
    setCurrentSrc(img);
    const copyBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Copy image"]');
    expect(copyBtn).not.toBeNull();
    expect(copyBtn!.disabled).toBe(false);

    await act(async () => { copyBtn!.click(); });
    await flush(() => document.querySelector('button[aria-label="Copied"]') !== null);

    expect(written).toHaveLength(1);
    const blob = await Promise.resolve(written[0]!.items["image/png"]!);
    expect(blob.type).toBe("image/png");
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(PNG_BYTES);
    expect(document.querySelector('button[aria-label="Copied"]')?.classList.contains("is-copied")).toBe(true);
  });

  it("shows an alert when copying fails and clears it when a later copy succeeds", async () => {
    let fail = true;
    clipboardWrite = async (items) => {
      if (fail) throw new DOMException("Denied", "NotAllowedError");
      written.push(...(items as FakeClipboardItem[]));
      for (const item of items as FakeClipboardItem[]) {
        for (const value of Object.values(item.items)) await Promise.resolve(value);
      }
    };

    await openImage(IMAGE_INFO, { page: true });
    await flush(() => document.querySelector<HTMLImageElement>("img.file-viewer-media")?.getAttribute("src") !== null);
    setCurrentSrc(document.querySelector<HTMLImageElement>("img.file-viewer-media")!);

    await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="Copy image"]')!.click(); });
    await flush(() => document.body.textContent?.includes("Couldn't copy the image. Download it instead.") === true);
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Couldn't copy the image. Download it instead.");

    fail = false;
    await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="Copy image"]')!.click(); });
    await flush(() => document.querySelector('button[aria-label="Copied"]') !== null);
    expect(document.body.textContent).not.toContain("Couldn't copy the image. Download it instead.");
  });

  it("disables Copy image while a relay image URL is pending or after an image load error", async () => {
    let resolveUrl!: (value: string) => void;
    const pendingUrl = new Promise<string>((resolve) => { resolveUrl = resolve; });
    await openImage(IMAGE_INFO, { page: true }, { kind: "relay", resourceUrl: () => pendingUrl });
    await flush(() => document.querySelector<HTMLButtonElement>('button[aria-label="Copy image"]') !== null);

    expect(document.querySelector<HTMLButtonElement>('button[aria-label="Copy image"]')!.disabled).toBe(true);

    await act(async () => {
      resolveUrl("blob:http://localhost:7317/fig1");
      await Promise.resolve();
    });
    await flush(() => document.querySelector<HTMLButtonElement>('button[aria-label="Copy image"]')!.disabled === false);

    const img = document.querySelector<HTMLImageElement>("img.file-viewer-media")!;
    await act(async () => { img.dispatchEvent(new page.window.Event("error") as unknown as Event); });
    expect(document.querySelector<HTMLButtonElement>('button[aria-label="Copy image"]')!.disabled).toBe(true);
  });

  it("hides Copy image when the image is too large to preview inline", async () => {
    await openImage({ ...IMAGE_INFO, size: MAX_INLINE_IMAGE_BYTES + 1 }, { page: true });
    await flush(() => document.body.textContent?.includes("download it to view.") === true);
    expect(document.querySelector('button[aria-label="Copy image"]')).toBeNull();
  });

  it("hides Copy image when the clipboard API cannot write images", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    await openImage(IMAGE_INFO, { page: true });
    await flush(() => document.querySelector<HTMLImageElement>("img.file-viewer-media") !== null);
    expect(document.querySelector('button[aria-label="Copy image"]')).toBeNull();
  });
});
