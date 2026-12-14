import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { readFileSync } from "node:fs";
import { act, createElement } from "react";

import { openPage, type Page } from "../lib/page.fixture.ts";
import { PANE_COVER_SELECTOR } from "../lib/panePresentation.ts";
import { TooltipLayer } from "./TooltipLayer.tsx";

const composerCss = readFileSync(new URL("./Composer.css", import.meta.url), "utf8");

let page: Page;

beforeEach(() => {
  jest.useFakeTimers();
  page = openPage();
  Object.defineProperty(page.window, "innerWidth", { configurable: true, value: 800 });
  Object.defineProperty(page.window, "innerHeight", { configurable: true, value: 600 });
});

afterEach(async () => {
  jest.useRealTimers();
  await page.close();
});

const pointer = (type: string, target: EventTarget, init: { pointerType?: string; relatedTarget?: EventTarget } = {}) => {
  act(() => {
    target.dispatchEvent(new page.window.PointerEvent(type, {
      bubbles: true,
      pointerType: init.pointerType ?? "mouse",
      ...(init.relatedTarget !== undefined ? { relatedTarget: init.relatedTarget as never } : {}),
    }) as unknown as Event);
  });
};

const advance = (ms: number) => act(() => { jest.advanceTimersByTime(ms); });
const tip = () => document.querySelector<HTMLElement>('[role="tooltip"]');
const setRect = (el: HTMLElement, x: number, y: number, w: number, h: number) => {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    writable: true,
    value: () => new page.window.DOMRect(x, y, w, h),
  });
};

describe("TooltipLayer", () => {
  it("delays on hover, suppresses and restores native title, keeps active over descendants, and avoids pane-cover selectors", async () => {
    await page.render(createElement("div", null,
      createElement("button", { type: "button", id: "save", title: "Save changes" }, createElement("span", { id: "icon" }, "S")),
      createElement(TooltipLayer),
    ));
    const btn = page.one<HTMLButtonElement>("#save");
    const icon = page.one<HTMLSpanElement>("#icon");
    setRect(btn, 100, 40, 80, 30);

    pointer("pointerover", btn);
    expect(btn.getAttribute("title")).toBe("");
    advance(200);
    expect(tip()).toBeNull();

    advance(250);
    const card = tip();
    expect(card?.textContent).toBe("Save changes");
    expect(card?.classList.contains("floating-card")).toBe(true);
    expect(card?.getAttribute("popover")).toBe("manual");
    expect(card?.matches(PANE_COVER_SELECTOR)).toBe(false);

    pointer("pointerout", btn, { relatedTarget: icon });
    pointer("pointerover", icon, { relatedTarget: btn });
    expect(tip()?.textContent).toBe("Save changes");

    pointer("pointerout", icon, { relatedTarget: document.body });
    expect(tip()).toBeNull();
    expect(btn.getAttribute("title")).toBe("Save changes");
  });

  it("uses a brief warm handoff between adjacent buttons after showing", async () => {
    await page.render(createElement("div", null,
      createElement("button", { type: "button", id: "a", title: "First" }),
      createElement("button", { type: "button", id: "b", title: "Second" }),
      createElement("button", { type: "button", id: "c", title: "Third" }),
      createElement(TooltipLayer),
    ));
    const [a, b, c] = [page.one<HTMLButtonElement>("#a"), page.one<HTMLButtonElement>("#b"), page.one<HTMLButtonElement>("#c")];
    for (const el of [a, b, c]) setRect(el, 100, 40, 40, 30);

    pointer("pointerover", a);
    advance(450);
    expect(tip()?.textContent).toBe("First");

    pointer("pointerout", a, { relatedTarget: b });
    pointer("pointerover", b, { relatedTarget: a });
    expect(a.getAttribute("title")).toBe("First");
    expect(b.getAttribute("title")).toBe("");
    expect(tip()?.textContent).toBe("Second");

    pointer("pointerout", b, { relatedTarget: document.body });
    advance(400);
    pointer("pointerover", c);
    expect(tip()).toBeNull();
    advance(450);
    expect(tip()?.textContent).toBe("Third");
  });

  it("ignores touch pointers and skips iframe title attributes", async () => {
    await page.render(createElement("div", null,
      createElement("button", { type: "button", id: "touch-btn", title: "Tap me" }),
      createElement("iframe", { id: "frame", title: "Web preview" }),
      createElement(TooltipLayer),
    ));
    const btn = page.one<HTMLButtonElement>("#touch-btn");
    const frame = page.one<HTMLIFrameElement>("#frame");

    pointer("pointerover", btn, { pointerType: "touch" });
    advance(500);
    expect(tip()).toBeNull();
    expect(btn.getAttribute("title")).toBe("Tap me");

    pointer("pointerover", frame);
    advance(500);
    expect(tip()).toBeNull();
    expect(frame.getAttribute("title")).toBe("Web preview");
  });

  it("shows on keyboard focus and hides on blur, pointerdown, Escape, and capture scroll", async () => {
    await page.render(createElement("div", { id: "scroller" },
      createElement("button", { type: "button", id: "btn", title: "Run command" }),
      createElement(TooltipLayer),
    ));
    const scroller = page.one<HTMLDivElement>("#scroller");
    const btn = page.one<HTMLButtonElement>("#btn");
    setRect(btn, 100, 40, 60, 30);

    act(() => { btn.focus(); });
    expect(tip()?.textContent).toBe("Run command");
    expect(btn.getAttribute("title")).toBe("");

    // Pointer movement over unrelated untitled elements leaves a focus tooltip visible.
    pointer("pointerout", scroller, { relatedTarget: document.body });
    pointer("pointerover", document.body);
    expect(tip()?.textContent).toBe("Run command");

    act(() => { document.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event); });
    expect(tip()).toBeNull();
    expect(btn.getAttribute("title")).toBe("Run command");

    pointer("pointerdown", btn);
    act(() => { btn.focus(); });
    expect(tip()).toBeNull();

    act(() => { document.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Tab", bubbles: true }) as unknown as Event); });
    act(() => { btn.blur(); btn.focus(); });
    expect(tip()?.textContent).toBe("Run command");

    act(() => { scroller.dispatchEvent(new page.window.Event("scroll") as unknown as Event); });
    expect(tip()).toBeNull();
    expect(btn.getAttribute("title")).toBe("Run command");

    act(() => { btn.blur(); btn.focus(); });
    expect(tip()?.textContent).toBe("Run command");
    act(() => { btn.blur(); });
    expect(tip()).toBeNull();
    expect(btn.getAttribute("title")).toBe("Run command");
  });

  it("tracks live title mutations, dismisses cleanly when cleared, and restores on unmount", async () => {
    await page.render(createElement("div", null,
      createElement("button", { type: "button", id: "copy", title: "Copy" }),
      createElement(TooltipLayer),
    ));
    const btn = page.one<HTMLButtonElement>("#copy");
    setRect(btn, 100, 40, 40, 30);

    pointer("pointerover", btn);
    advance(450);
    expect(tip()?.textContent).toBe("Copy");

    await act(async () => { btn.setAttribute("title", "Copied"); await Promise.resolve(); });
    expect(tip()?.textContent).toBe("Copied");
    expect(btn.getAttribute("title")).toBe("");

    await act(async () => { btn.setAttribute("title", ""); await Promise.resolve(); });
    expect(tip()).toBeNull();
    expect(btn.getAttribute("title")).toBe("");

    // Conditional React `title={undefined}` calls removeAttribute("title") while active: must dismiss and not restore stale text.
    btn.setAttribute("title", "Temporary");
    pointer("pointerover", btn);
    advance(450);
    expect(tip()?.textContent).toBe("Temporary");
    expect(btn.getAttribute("title")).toBe("");
    await act(async () => { btn.removeAttribute("title"); await Promise.resolve(); });
    expect(tip()).toBeNull();
    pointer("pointerout", btn, { relatedTarget: document.body });
    expect(btn.getAttribute("title")).toBeNull();

    // Unmounting while active restores title if element is still connected.
    await page.render(createElement("div", null,
      createElement("button", { type: "button", id: "unmount-btn", title: "Restore me" }),
      createElement(TooltipLayer),
    ));
    const unmountBtn = page.one<HTMLButtonElement>("#unmount-btn");
    setRect(unmountBtn, 100, 40, 40, 30);
    pointer("pointerover", unmountBtn);
    advance(450);
    expect(unmountBtn.getAttribute("title")).toBe("");
    await page.render(createElement("div", null, createElement("button", { type: "button", id: "unmount-btn", title: "Restore me" })));
    expect(unmountBtn.getAttribute("title")).toBe("Restore me");

    // Removing a focused anchor from the DOM dismisses its tooltip on the next pointerover.
    await page.render(createElement("div", null,
      createElement("button", { type: "button", id: "vanish", title: "Gone soon" }),
      createElement(TooltipLayer),
    ));
    const vanish = page.one<HTMLButtonElement>("#vanish");
    setRect(vanish, 100, 40, 40, 30);
    act(() => { vanish.focus(); });
    expect(tip()?.textContent).toBe("Gone soon");
    vanish.remove();
    pointer("pointerover", document.body);
    expect(tip()).toBeNull();
  });

  it("does not stack a duplicate CSS ::after tooltip on desktop focus of ComposerContextRing", () => {
    expect(composerCss).toContain(".composer-context[aria-expanded=\"true\"]::after");
    expect(composerCss).not.toMatch(/\.composer-context:is\([^)]*span:focus-visible/);
  });

  it("preserves multiline titles, uses Popover API when present, flips above when clipped, clamps horizontally, and repositions on resize", async () => {
    const shown: string[] = [];
    const hidden: string[] = [];
    Object.defineProperty(page.window.HTMLElement.prototype, "showPopover", {
      configurable: true,
      writable: true,
      value(this: HTMLElement) { shown.push(this.getAttribute("role") ?? ""); },
    });
    Object.defineProperty(page.window.HTMLElement.prototype, "hidePopover", {
      configurable: true,
      writable: true,
      value(this: HTMLElement) { hidden.push(this.getAttribute("role") ?? ""); },
    });
    Object.defineProperty(page.window.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      writable: true,
      value(this: HTMLElement) {
        return this.getAttribute("role") === "tooltip" ? new page.window.DOMRect(0, 0, 200, 40) : new page.window.DOMRect(0, 0, 0, 0);
      },
    });

    await page.render(createElement("div", null,
      createElement("button", { type: "button", id: "edge", title: "Line 1\nLine 2" }),
      createElement(TooltipLayer),
    ));
    const btn = page.one<HTMLButtonElement>("#edge");
    setRect(btn, 760, 565, 32, 28);

    act(() => { btn.focus(); });
    const card = tip();
    expect(card?.textContent).toBe("Line 1\nLine 2");
    expect(shown).toEqual(["tooltip"]);
    expect(parseFloat(card!.style.top)).toBeLessThan(565);
    expect(parseFloat(card!.style.left)).toBe(592);

    Object.defineProperty(page.window, "innerWidth", { configurable: true, value: 600 });
    act(() => { window.dispatchEvent(new page.window.Event("resize") as unknown as Event); });
    expect(parseFloat(card!.style.left)).toBe(392);

    act(() => { btn.blur(); });
    expect(hidden).toEqual(["tooltip"]);
  });
});
