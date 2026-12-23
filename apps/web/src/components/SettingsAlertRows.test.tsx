/** Settings → Alerts: the one switch for this device, and the test beside it. */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";

import { openPage, type Page } from "../lib/page.fixture.ts";
import { resetPushHealth, runPushAction, type PushActionResult } from "../lib/pushHealth.ts";
import { saveSettings, SettingsProvider } from "../lib/settings.ts";
import { sanitizeSettings } from "../lib/settings-sanitize.ts";
import type { SettingsPageId } from "../lib/settingsPages.ts";
import { SettingsPagesFixture } from "./SettingsPage.fixture.tsx";

describe("alerts on this device", () => {
  let page: Page;
  let asked: string[];
  /** what comes of turning alerts on */
  let answer: PushActionResult;

  beforeEach(() => {
    page = openPage();
    asked = [];
    answer = "sent";
    resetPushHealth();
  });
  afterEach(async () => {
    resetPushHealth();
    await page.close();
  });

  /** the page on a device whose browser answers `permission`, over what it saved before */
  const open = async (permission: "granted" | "denied" | "default", saved: Record<string, unknown> = {}, pages: readonly SettingsPageId[] = ["alerts"]): Promise<void> => {
    page.setGlobals({ ResizeObserver: page.window.ResizeObserver, PushManager: class {}, Notification: { permission } });
    Object.defineProperty(page.window.navigator, "serviceWorker", { configurable: true, value: { getRegistration: async () => undefined, addEventListener() {}, removeEventListener() {} } });
    saveSettings(sanitizeSettings(saved));
    await page.render(<SettingsProvider><SettingsPagesFixture pages={pages} facts={{
      onEnableNotifications: async () => { asked.push("on"); return answer; }, onDisableNotifications: async () => { asked.push("off"); },
    }} /></SettingsProvider>);
  };
  const toggle = () => page.one<HTMLButtonElement>('[role="switch"][aria-label="Alerts on this device"]');
  const test = () => [...page.container.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Send test")!;
  const hint = () => page.container.querySelector('[data-testid="push-health-hint"]')?.textContent ?? null;

  it("turns alerts off and on for this device alone", async () => {
    await open("granted");
    expect([toggle().getAttribute("aria-checked"), test().disabled]).toEqual(["true", false]);
    await act(async () => { toggle().click(); });
    expect(asked).toEqual(["off"]);
  });

  it("is off where the browser was never asked, and asks it when turned on", async () => {
    await open("default");
    expect([toggle().getAttribute("aria-checked"), hint()]).toEqual(["false", "For now you are told only while Ovis is open."]);
    // what an open Ovis tells is chosen all the same, and a test says what it lacks
    expect(page.one<HTMLButtonElement>('[role="switch"][aria-label="An agent needs you"]').disabled).toBe(false);
    await act(async () => { test().click(); });
    expect(page.one('[data-setting="alertTest"]').textContent).toContain("“Alerts on this device” is off.");
    // the question is closed without an answer
    answer = "permission";
    await act(async () => { toggle().click(); });
    expect([asked, toggle().getAttribute("aria-checked"), hint()]).toEqual([["on"], "false", "The question about alerts was closed without a yes. Turn this on again, then choose Allow."]);
  });

  it("stays off where the browser said no, with the way to change it however often it is pressed", async () => {
    await open("denied");
    answer = "permission";
    for (const presses of [0, 1, 2]) {
      expect([asked.length, toggle().getAttribute("aria-checked"), hint()]).toEqual([presses, "false", "Allow notifications in your browser settings, then try again."]);
      await act(async () => { toggle().click(); });
    }
  });

  it("tells an iPhone's browser tab that alerts come to the app on the Home Screen", async () => {
    await open("default");
    page.setGlobals({ Notification: undefined, PushManager: undefined });
    Object.defineProperty(page.window.navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1" });
    Object.defineProperty(page.window, "isSecureContext", { configurable: true, value: true });
    await page.render(<SettingsProvider><SettingsPagesFixture pages={["more-alerts", "alerts"]} /></SettingsProvider>);
    expect([toggle().getAttribute("aria-checked"), hint()?.split(".")[0]]).toEqual(["false", "On iPhone and iPad, alerts come only to Ovis on the Home Screen"]);
    // over plain http the Home Screen helps no more than the tab does
    Object.defineProperty(page.window, "isSecureContext", { configurable: true, value: false });
    await page.render(<SettingsProvider><SettingsPagesFixture pages={["alerts"]} /></SettingsProvider>);
    expect(hint()).toBe("Push alerts need HTTPS or localhost, and on iPhone the home-screen app.");
  });

  it("lets the other choices wait while alerts are off, and says why where the switch is not in sight", async () => {
    await open("granted", { alertsOn: false }, ["alerts", "more-alerts"]);
    const waits = (id: string) => [...page.one(`[data-setting="${id}"]`).querySelectorAll<HTMLButtonElement>("button")].every((button) => button.disabled);
    expect(["alertInput", "alertDone", "alertSound", "alertTest", "permission", "error", "workers"].filter((id) => !waits(id))).toEqual([]);
    const says = (id: string) => page.one(`[data-setting="${id}"]`).textContent!.includes("“Alerts on this device” is off.");
    expect([says("alertInput"), says("permission")]).toEqual([false, true]);
  });

  it("lets a finished task of another agent wait for finished work, which it never turns on by itself", async () => {
    await open("granted", { alertDone: "off" }, ["more-alerts"]);
    const row = page.one('[data-setting="workers"]');
    expect([row.querySelector<HTMLButtonElement>('[role="switch"]')!.disabled, row.textContent!.includes("“An agent finishes” is off.")]).toEqual([true, true]);
  });

  it("keeps the keyboard's focus on the switch while alerts are turned on, and asks once", async () => {
    await open("default");
    let answer = (): void => {};
    await act(async () => {
      toggle().focus();
      void runPushAction("repair", () => new Promise((resolve) => { answer = () => resolve({ result: "sent" }); }), () => true);
    });
    await act(async () => { toggle().click(); });
    expect([toggle().disabled, document.activeElement === toggle(), asked]).toEqual([false, true, []]);
    await act(async () => { answer(); });
  });

  it("is off where a person turned it off, with nothing to mend", async () => {
    await open("granted", { alertsOn: false });
    expect([toggle().getAttribute("aria-checked"), test().disabled, hint()]).toEqual(["false", true, null]);
  });

  it("says what keeps alerts out while it is on, and mends what can be mended", async () => {
    await open("granted");
    await act(async () => { await runPushAction("test", async () => ({ result: "gone" }), () => true); });
    expect(hint()).toBe("The push service retired this device's subscription. Turn alerts on again to make a new one.");
    const mend = [...page.container.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Turn alerts on again")!;
    await act(async () => { mend.focus(); mend.click(); });
    expect(asked).toEqual(["on"]);
    // the button is gone with what it mended
    expect(document.activeElement).toBe(toggle());
  });

  it("says a test went out under the test, not under the switch", async () => {
    await open("granted");
    await act(async () => { await runPushAction("test", async () => ({ result: "sent" }), () => true); });
    expect(page.one('[data-testid="push-health-hint"]').closest("[data-setting]")?.getAttribute("data-setting")).toBe("alertTest");
    expect(hint()).toBe("Test notification sent. Check this device for the alert.");
  });
});
