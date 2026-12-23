import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { loadSettings, MOBILE_TERMINAL_QUERY, SettingsProvider, TERMINAL_LINE_HEIGHT_STORAGE_KEY } from "../lib/settings.ts";
import { ColorsPage, TerminalLineHeightRow, TerminalSizeRow } from "./SettingsLookRows.tsx";

describe("the colors of the light and the dark theme", () => {
  let page: Page;
  beforeEach(() => {
    page = openPage();
    page.setGlobals({ ResizeObserver: page.window.ResizeObserver, IntersectionObserver: page.window.IntersectionObserver });
  });
  afterEach(() => page.close());

  const names = (side: string): string[] => [...page.one(`[role="radiogroup"][aria-label="${side}"]`).querySelectorAll('[role="radio"]')].map((theme) => theme.textContent);

  it("lists the themes made for a side, and those made for the other after its last line is pressed", async () => {
    await page.render(<SettingsProvider><ColorsPage /></SettingsProvider>);
    const own = names("Light theme");
    expect([own.includes("Dracula"), names("Dark theme").includes("Dracula")]).toEqual([false, true]);
    const rest = [...page.container.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Show dark themes too")!;
    await act(async () => rest.click());
    expect(rest.getAttribute("aria-expanded")).toBe("true");
    expect(names("Light theme")).toContain("Dracula");
    expect(names("Light theme").slice(0, own.length)).toEqual(own);
  });

  it("gives the focus to the list when the button that takes a choice back goes", async () => {
    await page.render(<SettingsProvider><ColorsPage /></SettingsProvider>);
    const theme = (name: string) => [...page.one('[role="radiogroup"][aria-label="Dark theme"]').querySelectorAll<HTMLElement>('[role="radio"]')].find((entry) => entry.textContent === name)!;
    await act(async () => theme("Dracula").click());
    expect(loadSettings().darkTheme).toBe("dracula");
    const reset = page.one<HTMLButtonElement>('button[aria-label="Restore defaults: Dark theme"]');
    await act(async () => { reset.focus(); reset.click(); });
    expect(loadSettings().darkTheme).toBe("codex");
    expect(document.activeElement?.closest('[role="radiogroup"]')?.getAttribute("aria-label")).toBe("Dark theme");
  });

  it("picks the last theme with End and the first with Home", async () => {
    await page.render(<SettingsProvider><ColorsPage /></SettingsProvider>);
    const themes = [...page.one('[role="radiogroup"][aria-label="Dark theme"]').querySelectorAll<HTMLElement>('[role="radio"]')];
    await act(async () => themes[2]!.focus());
    for (const [key, theme] of [["End", themes.at(-1)!], ["Home", themes[0]!]] as const) {
      await act(async () => { document.activeElement!.dispatchEvent(new page.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }) as unknown as Event); });
      expect([theme.getAttribute("aria-checked"), document.activeElement === theme]).toEqual(["true", true]);
    }
  });
});

describe("the terminal's size and line height in Settings", () => {
  let page: Page;

  beforeEach(() => {
    page = openPage();
    page.setGlobals({
      ResizeObserver: page.window.ResizeObserver,
      IntersectionObserver: page.window.IntersectionObserver,
    });
  });

  afterEach(() => page.close());

  const show = () => page.render(<SettingsProvider><TerminalSizeRow /><TerminalLineHeightRow /></SettingsProvider>);

  it("renders Terminal line height at 1.1× by default, steps by 0.05 within [1.0, 1.6], persists, and resets", async () => {
    await show();
    const group = () => page.one('[role="group"][aria-label="Terminal line height"]');
    const output = () => group().querySelector("output")!;
    const dec = () => page.one<HTMLButtonElement>('button[aria-label="Decrease terminal line height"]');
    const inc = () => page.one<HTMLButtonElement>('button[aria-label="Increase terminal line height"]');

    expect(output().textContent).toBe("1.1×");

    // Step up: 1.1 -> 1.15 -> 1.2
    await act(async () => inc().click());
    expect(output().textContent).toBe("1.15×");
    expect(loadSettings().terminalLineHeight).toBe(1.15);
    expect(JSON.parse(page.window.localStorage.getItem(TERMINAL_LINE_HEIGHT_STORAGE_KEY) ?? "null")).toBe(1.15);

    await act(async () => inc().click());
    expect(output().textContent).toBe("1.2×");

    // Restore default via SettingsRow reset button
    const reset = page.one<HTMLButtonElement>('button[aria-label="Restore defaults: Terminal line height"]');
    await act(async () => reset.click());
    expect(output().textContent).toBe("1.1×");
    expect(loadSettings().terminalLineHeight).toBeNull();

    // Step down to the floor and check aria-disabled
    await act(async () => dec().click());
    expect(output().textContent).toBe("1.05×");
    await act(async () => dec().click());
    expect(output().textContent).toBe("1.0×");
    expect(dec().getAttribute("aria-disabled")).toBe("true");
    await act(async () => dec().click());
    expect(output().textContent).toBe("1.0×");

    // Step up to ceiling 1.6× and check aria-disabled
    for (let i = 0; i < 12; i += 1) {
      await act(async () => inc().click());
    }
    expect(output().textContent).toBe("1.6×");
    expect(inc().getAttribute("aria-disabled")).toBe("true");
    await act(async () => inc().click());
    expect(output().textContent).toBe("1.6×");
  });

  it("defaults to 13px and 1.0× on narrow/mobile screens, persists overrides, and resets to mobile defaults", async () => {
    page.window.matchMedia = ((query: string) => ({
      matches: query === MOBILE_TERMINAL_QUERY,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof page.window.matchMedia;
    await show();
    const sizeInput = () => page.one<HTMLInputElement>('input[aria-label="Terminal font size"]');
    const incSize = () => page.one<HTMLButtonElement>('button[aria-label="Increase terminal font size"]');
    const lineOutput = () => page.one('[role="group"][aria-label="Terminal line height"] output');
    const incLine = () => page.one<HTMLButtonElement>('button[aria-label="Increase terminal line height"]');

    expect(sizeInput().value).toBe("13");
    expect(lineOutput().textContent).toBe("1.0×");
    expect(page.container.querySelector('button[aria-label="Restore defaults: Terminal font size"]')).toBeNull();
    expect(page.container.querySelector('button[aria-label="Restore defaults: Terminal line height"]')).toBeNull();

    await act(async () => incSize().click());
    await act(async () => incLine().click());
    expect(sizeInput().value).toBe("14");
    expect(lineOutput().textContent).toBe("1.05×");
    expect(loadSettings().terminalFontSize).toBe(14);
    expect(loadSettings().terminalLineHeight).toBe(1.05);

    await act(async () => page.one<HTMLButtonElement>('button[aria-label="Restore defaults: Terminal font size"]').click());
    await act(async () => page.one<HTMLButtonElement>('button[aria-label="Restore defaults: Terminal line height"]').click());
    expect(sizeInput().value).toBe("13");
    expect(lineOutput().textContent).toBe("1.0×");
    expect(loadSettings().terminalFontSize).toBeNull();
    expect(loadSettings().terminalLineHeight).toBeNull();
  });

  it("records a deliberate typed font size matching the resolved default while leaving untouched inputs automatic", async () => {
    await show();
    const sizeInput = () => page.one<HTMLInputElement>('input[aria-label="Terminal font size"]');

    // Focus and blur without editing leaves the setting automatic (null)
    await act(async () => {
      sizeInput().focus();
      sizeInput().blur();
    });
    expect(loadSettings().terminalFontSize).toBeNull();

    // Explicitly typing the desktop default (14) and pressing Enter persists 14
    await page.type(sizeInput(), "");
    await page.type(sizeInput(), "14");
    await act(async () => {
      sizeInput().dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }) as unknown as Event);
    });
    expect(loadSettings().terminalFontSize).toBe(14);

    // Reset back to automatic, type 14 again, and unmount without blur: unmount commit persists 14
    await act(async () => page.one<HTMLButtonElement>('button[aria-label="Restore defaults: Terminal font size"]').click());
    expect(loadSettings().terminalFontSize).toBeNull();
    await page.type(sizeInput(), "");
    await page.type(sizeInput(), "14");
    await page.render(<div />);
    expect(loadSettings().terminalFontSize).toBe(14);
  });
});
