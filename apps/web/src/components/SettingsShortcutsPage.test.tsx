/** More settings → Shortcuts: each shortcut is one list, whose own line takes the keys pressed next. */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";

import { openPage, type Page } from "../lib/page.fixture.ts";
import { loadSettings, SettingsProvider } from "../lib/settings.ts";
import { ShortcutsPage } from "./SettingsShortcutsPage.tsx";

describe("a shortcut's list", () => {
  let page: Page;
  beforeEach(async () => {
    page = openPage();
    page.setGlobals({ HTMLSelectElement: page.window.HTMLSelectElement });
    await page.render(<SettingsProvider><ShortcutsPage /></SettingsProvider>);
  });
  afterEach(() => page.close());

  const list = (name = "Toggle sidebar") => page.one<HTMLSelectElement>(`select[aria-label="${name}"]`);
  const row = () => list().closest<HTMLElement>(".settings-row")!;
  const chosen = () => [...list().options].find((option) => option.value === list().value)!.textContent;
  const says = () => row().querySelector('[role="status"]')?.textContent ?? null;
  const choose = (value: string) => act(async () => {
    Reflect.set(page.window.HTMLSelectElement.prototype, "value", value, list());
    list().dispatchEvent(new page.window.Event("change", { bubbles: true }) as unknown as Event);
  });
  const press = (key: string, held: { ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; code?: string } = {}) => act(async () => {
    list().dispatchEvent(new page.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...held }) as unknown as Event);
  });
  const saved = () => loadSettings().shortcutOverrides["toggle-sidebar"];
  const button = (name: string) => [...row().querySelectorAll<HTMLButtonElement>("button")].find((each) => each.textContent === name);

  it("shows the keys of each shortcut, and turns one off and back", async () => {
    const keys = chosen();
    expect(keys).toMatch(/^Ctrl\+/);
    await choose("off");
    expect([saved(), chosen()]).toEqual([null, "Off"]);
    await choose("default");
    expect([saved(), chosen()]).toEqual([undefined, keys]);
  });

  it("takes the keys pressed next, once asked to", async () => {
    await choose("record");
    expect([chosen(), says()]).toEqual(["Press keys…", "Press the new shortcut, or Escape to cancel."]);
    await press("Home", { ctrlKey: true, shiftKey: true, code: "Home" });
    expect([saved(), chosen()]).toEqual(["Home", "Ctrl+Shift+Home"]);
    expect(says()).toBeNull();
    // it stays on the list, and the row can go back to how it came
    await act(async () => { row().querySelector<HTMLButtonElement>(".settings-reset")!.click(); });
    expect(saved()).toBeUndefined();
  });

  it("keeps what was chosen when the keys are not pressed after all", async () => {
    const keys = chosen();
    for (const leave of [() => press("Escape"), () => act(async () => { list().focus(); list().blur(); })]) {
      await choose("record");
      await leave();
      expect([saved(), chosen(), says()]).toEqual([undefined, keys, null]);
    }
  });

  it("lets an arrow walk on past the line that takes keys", async () => {
    const step = (held: { ctrlKey?: boolean } = {}): boolean => {
      const event = new page.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true, ...held }) as unknown as Event;
      list().dispatchEvent(event);
      return event.defaultPrevented;
    };
    await choose("record");
    let kept = true;
    await act(async () => { kept = step(); });
    expect([kept, says()]).toEqual([false, "Press the new shortcut, or Escape to cancel."]);
    // with a key held it is a shortcut like any other
    await act(async () => { kept = step({ ctrlKey: true }); });
    expect(kept).toBe(true);
  });

  it("says why keys cannot be taken, and listens on", async () => {
    await choose("record");
    await press("k");
    expect([chosen(), says()]).toEqual(["Press keys…", "Hold Ctrl or Alt, with or without Shift, and press a key."]);
  });

  it("asks before it takes a key the terminal uses, with the focus back on the list whatever is answered", async () => {
    for (const [answer, value] of [["Cancel", undefined], ["Save anyway", "string"]] as const) {
      await choose("record");
      await press("k", { ctrlKey: true, code: "KeyK" });
      expect(saved()).toBeUndefined();
      expect(says()).toContain("Ctrl+K is a terminal key");
      await act(async () => { button(answer)!.click(); });
      expect(typeof saved()).toBe(value ?? "undefined");
      expect(document.activeElement === list()).toBe(true);
    }
  });
});
