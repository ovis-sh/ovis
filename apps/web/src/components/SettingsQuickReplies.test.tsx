/** Settings → Typing → Quick replies: the switch is for the row over the message box, the list for every place that offers them. */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";

import { openPage, type Page } from "../lib/page.fixture.ts";
import { loadSettings, saveSettings, SettingsProvider } from "../lib/settings.ts";
import { sanitizeSettings } from "../lib/settings-sanitize.ts";
import { SettingsPagesFixture } from "./SettingsPage.fixture.tsx";

describe("quick replies", () => {
  let page: Page;
  beforeEach(async () => {
    page = openPage();
    page.setGlobals({ ResizeObserver: page.window.ResizeObserver });
    saveSettings(sanitizeSettings({ showQuickReplies: false, quickReplies: ["yes", "no"] }));
    await page.render(<SettingsProvider><SettingsPagesFixture pages={["quick-replies"]} /></SettingsProvider>);
  });
  afterEach(() => page.close());

  const replies = () => [...page.container.querySelectorAll<HTMLInputElement>(".quick-replies-list .input")];

  it("can be changed while they do not stand over the message box, as the key bar offers them too", () => {
    expect(replies().map((reply) => reply.value)).toEqual(["yes", "no"]);
  });

  it("takes a new one where it was added, ready to type", async () => {
    await act(async () => { [...page.container.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Add reply")!.click(); });
    expect([replies().length, document.activeElement === replies()[2]]).toEqual([3, true]);
    await page.type(replies()[2]!, "later");
    expect(loadSettings().quickReplies).toEqual(["yes", "no", "later"]);
  });
});
