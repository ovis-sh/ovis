import { expect, jest, test } from "bun:test";
import { act, createElement } from "react";
import type { DisplayViewport } from "../../../../packages/protocol/browser-control.ts";
import { openPage } from "./page.fixture.ts";
import { stubGlobals } from "./test-helpers.ts";
import { paneViewport, useBrowserViewport, type ResizeDisplay } from "./useBrowserViewport.ts";

test("an ordinary pane gets one CSS pixel per browser pixel and small or large panes keep their shape when possible", () => {
  expect(paneViewport(718, 210)).toEqual({ width: 718, height: 210 });
  expect(paneViewport(390, 780)).toEqual({ width: 390, height: 780 });
  expect(paneViewport(160, 300)).toEqual({ width: 320, height: 600 });
  expect(paneViewport(1600, 900)).toEqual({ width: 1280, height: 720 });
  expect(paneViewport(560, 1120)).toEqual({ width: 400, height: 800 });
  expect(paneViewport(2800, 140)).toEqual({ width: 1280, height: 180 });
  expect(paneViewport(160, 960)).toEqual({ width: 320, height: 800 });
  expect(paneViewport(0, 500)).toBeNull();
  expect(paneViewport(420, NaN)).toBeNull();
});

test("only local foreground changes request a layout and a slow frame preserves the final drag", async () => {
  const page = openPage();
  jest.useFakeTimers();
  let measure = () => {};
  let focus = true;
  Object.defineProperty(page.window.document, "hasFocus", { configurable: true, value: () => focus });
  const restore = stubGlobals({ ResizeObserver: class {
    constructor(callback: () => void) { measure = callback; }
    observe() {}
    disconnect() { measure = () => {}; }
  } });
  const sent: DisplayViewport[] = [];
  const resize: ResizeDisplay = async (_, size) => { sent.push(size); return true; };
  function Probe({ id }: { id: string }) {
    const ref = useBrowserViewport("panel", "target", { width: 1280, height: 800, data: "", viewport_id: id }, resize);
    return createElement("div", { ref });
  }
  const paint = (id: string) => page.render(createElement(Probe, { id }));
  const settle = () => act(async () => { jest.advanceTimersByTime(500); });
  try {
    await paint("first");
    const slot = page.one("div");
    let width = 400;
    Object.defineProperties(slot, { clientWidth: { get: () => width }, clientHeight: { value: 720 } });
    measure();
    width = 410;
    measure();
    await settle();
    expect(sent).toEqual([{ viewport_id: "first", width: 410, height: 720 }]);
    width = 480;
    measure();
    await settle();
    expect(sent).toHaveLength(1);
    await paint("second");
    await settle();
    expect(sent[1]).toEqual({ viewport_id: "second", width: 480, height: 720 });
    await paint("another-device");
    await settle();
    focus = false;
    measure();
    await settle();
    focus = true;
    slot.hidden = true;
    measure();
    await settle();
    slot.hidden = false;
    measure();
    await page.render(null);
    await settle();
    expect(sent).toHaveLength(2);
  } finally {
    jest.useRealTimers();
    await page.close();
    restore();
  }
});
