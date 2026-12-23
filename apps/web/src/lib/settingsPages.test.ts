import { describe, expect, it } from "bun:test";

import { SETTINGS_PAGES, settingsPath, shownSettingsPage, trailAt, trailBack, trailOn, trailTo, type SettingsPageId } from "./settingsPages.ts";

const PHONE = true;
const COMPUTER = false;

describe("the way through Settings", () => {
  it("draws General's four pages as one on a computer, and Appearance as a phone's first screen", () => {
    expect((["appearance", "typing", "chat", "usage", "more"] as const).map((page) => [shownSettingsPage(page, COMPUTER), shownSettingsPage(page, PHONE)]))
      .toEqual([["appearance", null], ["appearance", "typing"], ["appearance", "chat"], ["usage", "usage"], ["more", "more"]]);
  });

  it("gives each page under a phone's first screen, and each under the menu's on a computer, a screen of its own", () => {
    expect([settingsPath([], PHONE), settingsPath([], COMPUTER)]).toEqual([[null], ["appearance"]]);
    expect(settingsPath(trailTo("text"), PHONE)).toEqual([null, "text"]);
    expect(settingsPath(trailTo("text"), COMPUTER)).toEqual(["appearance", "text"]);
    expect(settingsPath(trailTo("font-chat"), PHONE)).toEqual([null, "more", "more-appearance", "font-chat"]);
    expect(settingsPath(trailTo("font-chat"), COMPUTER)).toEqual(["more", "more-appearance", "font-chat"]);
    // no way is longer than the history keeps (lib/settingsHistory.ts DEEPEST)
    expect(Math.max(...SETTINGS_PAGES.map(({ id }) => settingsPath(trailTo(id), PHONE).length))).toBeLessThanOrEqual(4);
  });

  it("goes back one screen at a time, whatever pages share it", () => {
    const back = (narrow: boolean, trail: readonly SettingsPageId[]) => settingsPath(trailBack(trail, narrow), narrow);
    expect(back(PHONE, trailTo("font-terminal"))).toEqual([null, "text"]);
    expect(back(PHONE, trailTo("text"))).toEqual([null]);
    expect(back(COMPUTER, trailTo("key-bar"))).toEqual(["appearance"]);
    expect(back(COMPUTER, trailTo("more-usage"))).toEqual(["more"]);
  });

  it("returns from a page to the one its link was on, not to its usual parent", () => {
    // More settings of Usage, opened on Usage
    const usage = trailOn(trailTo("usage"), PHONE, "usage", "more-usage");
    expect(settingsPath(usage, PHONE)).toEqual([null, "usage", "more-usage"]);
    expect(trailBack(usage, PHONE)).toEqual(["usage"]);
    // the key bar's editor, opened from More settings → Typing on a computer
    const keyBar = trailOn(trailTo("more-typing"), COMPUTER, "more-typing", "key-bar");
    expect(settingsPath(keyBar, COMPUTER)).toEqual(["more", "more-typing", "key-bar"]);
    // a row of Typing on General: back is General, with the page the row was on remembered
    expect(trailOn([], COMPUTER, "typing", "more-typing")).toEqual(["typing", "more-typing"]);
    expect(trailOn(["appearance"], COMPUTER, "typing", "quick-replies")).toEqual(["typing", "quick-replies"]);
  });

  it("keeps the menu's page in the menu when a phone's window grows wide", () => {
    const opened = trailOn(trailOn([], PHONE, "appearance", "more"), PHONE, "more", "more-typing");
    expect([settingsPath(opened, PHONE), settingsPath(opened, COMPUTER)]).toEqual([[null, "more", "more-typing"], ["more", "more-typing"]]);
    const usage = trailOn([], PHONE, "appearance", "usage");
    expect([settingsPath(usage, PHONE), settingsPath(usage, COMPUTER)]).toEqual([[null, "usage"], ["usage"]]);
  });

  it("follows the browser's Back and Forward to the entry they land on", () => {
    const trail: SettingsPageId[] = ["usage", "more-usage"];
    expect(trailAt(trail, PHONE, { page: "usage", depth: 2 })).toEqual(["usage"]);
    expect(trailAt(trail, PHONE, { page: null, depth: 1 })).toEqual([]);
    // on again by the step it took before
    expect(trailAt(["usage"], PHONE, { page: "more-usage", depth: 3 })).toEqual(trail);
    // an entry of another opening, or of an earlier Ovis: the usual way to its page
    expect(trailAt([], PHONE, { page: "more-usage", depth: 3 })).toEqual(["more", "more-usage"]);
    expect(trailAt(trail, COMPUTER, { page: "terminal", depth: 1 })).toEqual(["more", "terminal"]);
  });
});
