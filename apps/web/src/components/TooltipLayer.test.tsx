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

  it("suppresses tooltips on main sidebar rows, PC titles, and list tabs while keeping nested badges and icon buttons active", async () => {
    await page.render(createElement("div", null,
      createElement("button", { type: "button", id: "sort", className: "sidebar-row-action agent-sort-toggle", title: "Sort agents" }, "S"),
      createElement("button", { type: "button", id: "tab", className: "sidebar-lists-option", title: "Agents" }, "Agents"),
      createElement("button", { type: "button", id: "pc-header", className: "machine-title", title: "vps — Right-click for menu" },
        createElement("span", { id: "pc-name", className: "machine-name", title: "vps" }, "vps"),
        createElement("span", { id: "pc-host", className: "machine-kind", title: "The computer this app runs on" }, "Host"),
        createElement("span", { id: "pc-dot", className: "machine-dot", title: "Connected" }),
      ),
      createElement("div", { id: "ws-row", className: "pane-select workspace-select", role: "button", tabIndex: 0, title: "p1 — ovis — /work/ovis" },
        createElement("span", { id: "ws-label" }, "ovis"),
        createElement("span", { id: "ws-status", className: "badge sidebar-status", title: "Agent working" }),
      ),
      createElement("button", { type: "button", id: "ws-agent", className: "workspace-agent-select", title: "Claude — /work/ovis" }, "Claude"),
      createElement("button", { type: "button", id: "agent-row", className: "agent-select agent-row", title: "p1\nRefactor tooltips\n/work/ovis" },
        createElement("span", { id: "agent-title" }, "Refactor tooltips"),
        createElement("span", { id: "ctx-badge", className: "context-count", title: "Context 72% left" }, "72%"),
      ),
      createElement("button", { type: "button", id: "helpers-row", className: "agent-helpers-toggle", title: "Helpers of Refactor tooltips" },
        createElement("span", { id: "helpers-label" }, "Helpers"),
        createElement("span", { id: "helpers-dot", className: "agent-named-group-dot", title: "1 working" }),
      ),
      createElement(TooltipLayer),
    ));

    const sortBtn = page.one<HTMLButtonElement>("#sort");
    const tabBtn = page.one<HTMLButtonElement>("#tab");
    const pcHeader = page.one<HTMLButtonElement>("#pc-header");
    const pcName = page.one<HTMLSpanElement>("#pc-name");
    const pcHost = page.one<HTMLSpanElement>("#pc-host");
    const pcDot = page.one<HTMLSpanElement>("#pc-dot");
    const wsRow = page.one<HTMLDivElement>("#ws-row");
    const wsLabel = page.one<HTMLSpanElement>("#ws-label");
    const wsStatus = page.one<HTMLSpanElement>("#ws-status");
    const wsAgent = page.one<HTMLButtonElement>("#ws-agent");
    const agentRow = page.one<HTMLButtonElement>("#agent-row");
    const agentTitle = page.one<HTMLSpanElement>("#agent-title");
    const ctxBadge = page.one<HTMLSpanElement>("#ctx-badge");
    const helpersRow = page.one<HTMLButtonElement>("#helpers-row");
    const helpersLabel = page.one<HTMLSpanElement>("#helpers-label");
    const helpersDot = page.one<HTMLSpanElement>("#helpers-dot");
    for (const el of [sortBtn, tabBtn, pcHeader, pcName, pcHost, pcDot, wsRow, wsStatus, wsAgent, agentRow, ctxBadge, helpersRow, helpersDot]) {
      setRect(el, 100, 40, 120, 28);
    }

    // Suppressed sidebar rows, PC titles, and labeled list tabs hide both styled and native tooltips.
    for (const [hoverEl, ownerEl, original] of [
      [tabBtn, tabBtn, "Agents"],
      [pcHeader, pcHeader, "vps — Right-click for menu"],
      [pcName, pcName, "vps"],
      [wsLabel, wsRow, "p1 — ovis — /work/ovis"],
      [wsAgent, wsAgent, "Claude — /work/ovis"],
      [agentTitle, agentRow, "p1\nRefactor tooltips\n/work/ovis"],
      [helpersLabel, helpersRow, "Helpers of Refactor tooltips"],
    ] as const) {
      pointer("pointerover", hoverEl);
      expect(ownerEl.getAttribute("title")).toBe("");
      advance(500);
      expect(tip()).toBeNull();
      // Clicking a suppressed row while hovered keeps native title suppressed until pointer leaves.
      pointer("pointerdown", hoverEl);
      expect(ownerEl.getAttribute("title")).toBe("");
      pointer("pointerout", hoverEl, { relatedTarget: document.body });
      expect(ownerEl.getAttribute("title")).toBe(original);
    }

    // Nested badges inside suppressed rows and PC headers still show styled tooltips.
    for (const [badgeEl, text] of [
      [pcHost, "The computer this app runs on"],
      [pcDot, "Connected"],
      [wsStatus, "Agent working"],
      [ctxBadge, "Context 72% left"],
      [helpersDot, "1 working"],
    ] as const) {
      pointer("pointerover", badgeEl);
      advance(450);
      expect(tip()?.textContent).toBe(text);
      pointer("pointerout", badgeEl, { relatedTarget: document.body });
      expect(tip()).toBeNull();
      expect(badgeEl.getAttribute("title")).toBe(text);
    }

    // Moving from a suppressed agent row to its nested badge and back works cleanly.
    pointer("pointerover", agentTitle);
    expect(agentRow.getAttribute("title")).toBe("");
    advance(450);
    expect(tip()).toBeNull();

    pointer("pointerout", agentTitle, { relatedTarget: ctxBadge });
    pointer("pointerover", ctxBadge, { relatedTarget: agentTitle });
    expect(agentRow.getAttribute("title")).toBe("p1\nRefactor tooltips\n/work/ovis");
    expect(ctxBadge.getAttribute("title")).toBe("");
    advance(450);
    expect(tip()?.textContent).toBe("Context 72% left");

    pointer("pointerout", ctxBadge, { relatedTarget: agentTitle });
    pointer("pointerover", agentTitle, { relatedTarget: ctxBadge });
    expect(tip()).toBeNull();
    expect(ctxBadge.getAttribute("title")).toBe("Context 72% left");
    expect(agentRow.getAttribute("title")).toBe("");
    pointer("pointerout", agentTitle, { relatedTarget: document.body });
    expect(agentRow.getAttribute("title")).toBe("p1\nRefactor tooltips\n/work/ovis");

    // Keyboard focus shows tooltips on icon buttons, skips suppressed rows, and dismisses prior focus tooltips.
    act(() => { document.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Tab", bubbles: true }) as unknown as Event); });
    act(() => { sortBtn.focus(); });
    expect(tip()?.textContent).toBe("Sort agents");

    act(() => { agentRow.focus(); });
    expect(tip()).toBeNull();
    expect(sortBtn.getAttribute("title")).toBe("Sort agents");
    expect(agentRow.getAttribute("title")).toBe("p1\nRefactor tooltips\n/work/ovis");
  });

  it("keeps native titles suppressed across unrelated scrolls, hover clicks, Escape, and stationary-cursor moves", async () => {
    await page.render(createElement("div", null,
      createElement("div", { id: "sidebar-scroll" },
        createElement("button", { type: "button", id: "icon-btn", title: "Sort agents" }, "S"),
        createElement("button", { type: "button", id: "agent-row", className: "agent-select agent-row", title: "p1\nStreaming\n/work/ovis" },
          createElement("span", { id: "agent-label" }, "Streaming"),
        ),
      ),
      createElement("div", { id: "chat-scroll" }, "Chat output"),
      createElement(TooltipLayer),
    ));

    const sidebarScroll = page.one<HTMLDivElement>("#sidebar-scroll");
    const chatScroll = page.one<HTMLDivElement>("#chat-scroll");
    const iconBtn = page.one<HTMLButtonElement>("#icon-btn");
    const agentRow = page.one<HTMLButtonElement>("#agent-row");
    const agentLabel = page.one<HTMLSpanElement>("#agent-label");
    for (const el of [iconBtn, agentRow]) setRect(el, 100, 40, 120, 28);

    // Scrolling an unrelated container (such as chat/terminal output) leaves hovered sidebar rows stashed
    // and leaves visible tooltips open, while scrolling an ancestor dismisses them.
    pointer("pointerover", agentLabel);
    expect(agentRow.getAttribute("title")).toBe("");
    act(() => { chatScroll.dispatchEvent(new page.window.Event("scroll") as unknown as Event); });
    expect(agentRow.getAttribute("title")).toBe("");

    act(() => { sidebarScroll.dispatchEvent(new page.window.Event("scroll") as unknown as Event); });
    expect(agentRow.getAttribute("title")).toBe("p1\nStreaming\n/work/ovis");

    // Moving the pointer inside a row without crossing an element boundary (e.g. after scroll or window blur)
    // immediately re-stashes its native title without showing a card on suppressed rows.
    pointer("pointermove", agentLabel);
    expect(agentRow.getAttribute("title")).toBe("");
    advance(500);
    expect(tip()).toBeNull();
    pointer("pointerout", agentLabel, { relatedTarget: document.body });
    expect(agentRow.getAttribute("title")).toBe("p1\nStreaming\n/work/ovis");

    // Unrelated scroll also leaves an active tooltip open on a sidebar icon button.
    pointer("pointerover", iconBtn);
    advance(450);
    expect(tip()?.textContent).toBe("Sort agents");
    act(() => { chatScroll.dispatchEvent(new page.window.Event("scroll") as unknown as Event); });
    expect(tip()?.textContent).toBe("Sort agents");
    expect(iconBtn.getAttribute("title")).toBe("");

    // Clicking or pressing Escape while hovering hides the card but keeps native title suppressed until pointerout.
    pointer("pointerdown", iconBtn);
    expect(tip()).toBeNull();
    expect(iconBtn.getAttribute("title")).toBe("");
    pointer("pointermove", iconBtn);
    advance(500);
    expect(tip()).toBeNull();
    expect(iconBtn.getAttribute("title")).toBe("");

    pointer("pointerout", iconBtn, { relatedTarget: document.body });
    expect(iconBtn.getAttribute("title")).toBe("Sort agents");

    // Same for Escape while hovering.
    pointer("pointerover", iconBtn);
    advance(450);
    expect(tip()?.textContent).toBe("Sort agents");
    act(() => { document.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event); });
    expect(tip()).toBeNull();
    expect(iconBtn.getAttribute("title")).toBe("");
    pointer("pointerout", iconBtn, { relatedTarget: document.body });
    expect(iconBtn.getAttribute("title")).toBe("Sort agents");

    // After window blur restores title, the first pointermove re-stashes and shows the styled tooltip.
    pointer("pointerover", iconBtn);
    advance(450);
    expect(tip()?.textContent).toBe("Sort agents");
    act(() => { window.dispatchEvent(new page.window.Event("blur") as unknown as Event); });
    expect(tip()).toBeNull();
    expect(iconBtn.getAttribute("title")).toBe("Sort agents");
    pointer("pointermove", iconBtn);
    expect(iconBtn.getAttribute("title")).toBe("");
    advance(450);
    expect(tip()?.textContent).toBe("Sort agents");
    pointer("pointerout", iconBtn, { relatedTarget: document.body });
    expect(iconBtn.getAttribute("title")).toBe("Sort agents");
  });
});
