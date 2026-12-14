import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, useState } from "react";

import { SHEET_HISTORY_KEY } from "../../lib/historyKeys.ts";
import { openPage, type Page } from "../../lib/page.fixture.ts";
import { PANE_COVER_SELECTOR } from "../../lib/panePresentation.ts";
import * as sheetHistory from "../../lib/sheetHistory.ts";
import { Button } from "./Button.tsx";
import { cn } from "./cn.ts";
import { Field, FieldError, FieldHint, FieldLabel, Input, Select } from "./Field.tsx";
import { UiMenu, UiMenuContent, UiMenuItem, UiMenuTrigger } from "./Menu.tsx";
import { UiPopover, UiPopoverContent, UiPopoverTrigger } from "./Popover.tsx";
import { UiSwitch } from "./Switch.tsx";
import { UiTabs, UiTabsList, UiTabsPanel, UiTabsTab } from "./Tabs.tsx";
import { UiTooltip, UiTooltipContent, UiTooltipProvider, UiTooltipTrigger } from "./Tooltip.tsx";

describe("ui primitives", () => {
  let page: Page;
  let savedMutationObserver: PropertyDescriptor | undefined;

  beforeEach(() => {
    savedMutationObserver = Object.getOwnPropertyDescriptor(globalThis, "MutationObserver");
    page = openPage("http://localhost:7317/");
    Object.defineProperty(globalThis, "MutationObserver", {
      configurable: true,
      writable: true,
      value: page.window.MutationObserver,
    });
    Object.defineProperty(page.window, "matchMedia", {
      configurable: true,
      writable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    });
  });

  afterEach(async () => {
    await page.close();
    if (savedMutationObserver) Object.defineProperty(globalThis, "MutationObserver", savedMutationObserver);
    else Reflect.deleteProperty(globalThis, "MutationObserver");
  });

  it("cn joins truthy tokens and drops falsy values", () => {
    expect(cn("a", false, null, undefined, "", "b c")).toBe("a b c");
    expect(cn(false, undefined)).toBe("");
  });

  it("Button preserves variant marker classes and defaults type=button", async () => {
    await page.render(
      <div>
        <Button>Default</Button>
        <Button variant="primary">Primary</Button>
        <Button variant="danger">Danger</Button>
        <Button variant="ghost">Ghost</Button>
        <Button variant="icon" outlined aria-label="Settings">*</Button>
      </div>,
    );
    const buttons = [...document.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons.map((b) => b.type)).toEqual(["button", "button", "button", "button", "button"]);
    expect(buttons[0]!.classList.contains("btn")).toBe(true);
    expect(buttons[1]!.classList.contains("btn-primary")).toBe(true);
    expect(buttons[2]!.classList.contains("btn-danger")).toBe(true);
    expect(buttons[3]!.classList.contains("btn-ghost")).toBe(true);
    expect(buttons[4]!.classList.contains("icon-button")).toBe(true);
    expect(buttons[4]!.classList.contains("is-outlined")).toBe(true);
  });

  it("Field, Input and Select preserve form marker classes", async () => {
    await page.render(
      <Field>
        <FieldLabel htmlFor="name-input">Name</FieldLabel>
        <Input id="name-input" data-armed="" defaultValue="ovis" />
        <FieldHint>Shown in the sidebar.</FieldHint>
        <FieldError match>Required</FieldError>
        <Select aria-label="Theme" defaultValue="dark">
          <option value="dark">Dark</option>
          <option value="light">Light</option>
        </Select>
      </Field>,
    );
    expect(document.querySelector(".field")).not.toBeNull();
    expect(document.querySelector(".field-label")?.textContent).toBe("Name");
    expect(document.querySelector(".field-hint")?.textContent).toBe("Shown in the sidebar.");
    expect(document.querySelector<HTMLInputElement>("input.input")?.value).toBe("ovis");
    expect(document.querySelector<HTMLSelectElement>("select.select")?.value).toBe("dark");
  });

  it("UiSwitch toggles aria-checked and fires onCheckedChange", async () => {
    const changes: boolean[] = [];
    function Harness() {
      const [checked, setChecked] = useState(false);
      return (
        <UiSwitch
          aria-label="Notifications"
          checked={checked}
          onCheckedChange={(next) => { changes.push(next); setChecked(next); }}
        />
      );
    }
    await page.render(<Harness />);
    const toggle = document.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await act(async () => { toggle.click(); });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(changes).toEqual([true]);
  });

  it("UiTabs supports orientation and keepMounted on UiTabsPanel", async () => {
    await page.render(
      <UiTabs defaultValue="a" orientation="vertical">
        <UiTabsList>
          <UiTabsTab value="a">Alpha</UiTabsTab>
          <UiTabsTab value="b">Beta</UiTabsTab>
        </UiTabsList>
        <UiTabsPanel value="a" keepMounted>Panel A</UiTabsPanel>
        <UiTabsPanel value="b" keepMounted>Panel B</UiTabsPanel>
      </UiTabs>,
    );
    const tabs = [...document.querySelectorAll<HTMLElement>('[role="tab"]')];
    expect(document.querySelector('[role="tablist"]')?.getAttribute("aria-orientation")).toBe("vertical");
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    // Both panels stay mounted in DOM when keepMounted is true
    expect(document.querySelectorAll('[role="tabpanel"]')).toHaveLength(2);
    await act(async () => { tabs[1]!.click(); });
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
    expect(document.querySelectorAll('[role="tabpanel"]')).toHaveLength(2);
  });

  it("UiPopover supports role=region without matching PANE_COVER_SELECTOR", async () => {
    await page.render(
      <UiPopover open>
        <UiPopoverTrigger>Open</UiPopoverTrigger>
        <UiPopoverContent role="region" aria-label="Machine stats" constrainHeight>
          CPU 12%
        </UiPopoverContent>
      </UiPopover>,
    );
    const region = document.querySelector<HTMLElement>('[role="region"][aria-label="Machine stats"]')!;
    expect(region).not.toBeNull();
    expect(region.matches(PANE_COVER_SELECTOR)).toBe(false);
    expect(region.className).toContain("max-h-[var(--available-height)]");
  });

  it("UiPopover uncontrolled with manageBack and onClose closes popup and fires onClose once on Back", async () => {
    Object.defineProperty(page.window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: query === sheetHistory.BACK_QUERY,
        addEventListener() {},
        removeEventListener() {},
      }),
    });
    let backCallback: (() => boolean | void) | null = null;
    let backActive = false;
    const origBack = sheetHistory.usePhoneSheetBack;
    const backSpy = spyOn(sheetHistory, "usePhoneSheetBack").mockImplementation((onBack, open, stays, returns) => {
      backCallback = onBack;
      backActive = open ?? true;
      origBack(onBack, open, stays, returns);
    });
    let closes = 0;

    try {
      await page.render(
        <UiPopover manageBack onClose={() => { closes += 1; }}>
          <UiPopoverTrigger>Details</UiPopoverTrigger>
          <UiPopoverContent role="region" aria-label="Details panel">Body</UiPopoverContent>
        </UiPopover>,
      );
      expect(backActive).toBe(false);
      expect(document.querySelector('[aria-label="Details panel"]')).toBeNull();

      const trigger = document.querySelector<HTMLButtonElement>("button")!;
      await act(async () => { trigger.click(); });
      expect(backActive).toBe(true);
      expect(document.querySelector('[aria-label="Details panel"]')).not.toBeNull();

      // Simulate phone Back invoking the registered callback
      await act(async () => { backCallback?.(); });
      expect(document.querySelector('[aria-label="Details panel"]')).toBeNull();
      expect(closes).toBe(1);
      expect(backActive).toBe(false);
    } finally {
      backSpy.mockRestore();
    }
  });

  it("UiMenu strips aria-disabled=false on enabled items and respects closeOnClick=false", async () => {
    let closes = 0;
    let clicks = 0;
    await page.render(
      <UiMenu open onOpenChange={(next) => { if (!next) closes += 1; }}>
        <UiMenuTrigger>Actions</UiMenuTrigger>
        <UiMenuContent>
          <UiMenuItem closeOnClick={false} onClick={() => { clicks += 1; }}>Keep open</UiMenuItem>
          <UiMenuItem disabled>Disabled</UiMenuItem>
        </UiMenuContent>
      </UiMenu>,
    );
    const items = [...document.querySelectorAll<HTMLButtonElement>(".menu-item")];
    expect(items).toHaveLength(2);
    expect(items[0]!.getAttribute("aria-disabled")).toBeNull();
    expect(items[1]!.getAttribute("aria-disabled")).toBe("true");
    await act(async () => { items[0]!.click(); });
    expect(clicks).toBe(1);
    expect(closes).toBe(0);
  });

  it("UiMenu registers phone Back only while open, never when mounted closed or after dismissal", async () => {
    Object.defineProperty(page.window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: query === sheetHistory.BACK_QUERY,
        addEventListener() {},
        removeEventListener() {},
      }),
    });
    const pushed: unknown[] = [];
    let backCalls = 0;
    let onHistoryBack: (() => void) | null = null;
    const origPush = window.history.pushState.bind(window.history);
    const origBack = window.history.back.bind(window.history);
    window.history.pushState = ((state: unknown, ...rest: [string, (string | URL | null)?]) => {
      pushed.push(state);
      return origPush(state, ...rest);
    }) as History["pushState"];
    window.history.back = (() => {
      backCalls += 1;
      onHistoryBack?.();
    }) as History["back"];

    const renderMenu = (open: boolean) =>
      page.render(
        <UiMenu open={open}>
          <UiMenuTrigger>Actions</UiMenuTrigger>
          <UiMenuContent onBack={() => {}}>
            <UiMenuItem>Item</UiMenuItem>
          </UiMenuContent>
        </UiMenu>,
      );

    try {
      // Closed menu must not push a sheet history entry
      await renderMenu(false);
      expect(pushed).toHaveLength(0);
      expect(backCalls).toBe(0);

      // Open menu pushes its own sheet history entry
      await renderMenu(true);
      expect(pushed).toHaveLength(1);
      expect(pushed[0]).toHaveProperty(SHEET_HISTORY_KEY);

      // Dismissing the menu steps back off its sheet history entry
      const stepped = new Promise<void>((resolve) => { onHistoryBack = resolve; });
      await renderMenu(false);
      await stepped;
      expect(backCalls).toBe(1);
    } finally {
      window.history.pushState = origPush;
      window.history.back = origBack;
    }
  });

  it("UiTooltip renders controlled open content", async () => {
    await page.render(
      <UiTooltipProvider>
        <UiTooltip open>
          <UiTooltipTrigger>Hover me</UiTooltipTrigger>
          <UiTooltipContent>Shortcut hint</UiTooltipContent>
        </UiTooltip>
      </UiTooltipProvider>,
    );
    expect(document.body.textContent).toContain("Shortcut hint");
  });
});
