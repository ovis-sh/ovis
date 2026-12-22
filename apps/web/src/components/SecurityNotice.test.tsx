import { afterEach, beforeEach, describe, expect, it, jest, mock, spyOn } from "bun:test";
import { act, createElement } from "react";
import * as clipboard from "../lib/clipboard.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { SecurityNotice } from "./SecurityNotice.tsx";

let browser: Page;
beforeEach(() => { browser = openPage(); });
afterEach(async () => { await browser.close(); mock.restore(); });

const shown = (): string => browser.container.querySelector(".security-notice-text")?.textContent ?? "";
const draw = (pc: string | undefined, machineId = "local", row?: { id: string; bridge_fallback?: true; leftover_bridge?: { command: string | null } }): Promise<void> =>
  browser.render(createElement(SettingsProvider, null, createElement(SecurityNotice, { machineId, pc, ...(row ? { row } : {}) })));
const button = (name: string): HTMLButtonElement | undefined => [...browser.container.querySelectorAll<HTMLButtonElement>("button")].find((found) => found.textContent === name);
const ok = (): Promise<void> => act(async () => { button("OK")!.click(); });

describe("SSH bridge security notices", () => {
  it("asks quietly to update Ovis on an SSH PC its server reaches without the protected channel, until OK", async () => {
    const id = `ssh-desk-${crypto.randomUUID()}`;
    await draw("Desk", id, { id, bridge_fallback: true });
    expect(shown()).toBe("Update Ovis on Desk for a safer connection.");
    expect(browser.container.querySelector("[data-security-notice]")?.getAttribute("role")).toBe("status");
    expect(browser.container.querySelector("[data-security-notice]")?.getAttribute("data-security-notice")).toBe("bridge_fallback");
    await ok();
    expect(shown()).toBe("");
    await browser.render(null);
    await draw("Desk", id, { id, bridge_fallback: true });
    expect(shown()).toBe("");
  });

  it("warns about a leftover older Ovis helper with or without a stop command, until OK", async () => {
    const withCmd = `ssh-old-cmd-${crypto.randomUUID()}`;
    await draw("Lab", withCmd, { id: withCmd, leftover_bridge: { command: "kill 1234" } });
    expect(shown()).toContain("An older Ovis helper is still running on Lab.");
    expect(shown()).toContain("kill 1234");
    expect(browser.container.querySelector("[data-security-notice]")?.getAttribute("data-security-notice")).toBe("leftover_bridge");
    await ok();
    expect(shown()).toBe("");

    const noCmd = `ssh-old-nocmd-${crypto.randomUUID()}`;
    await draw("Office", noCmd, { id: noCmd, leftover_bridge: { command: null } });
    expect(shown()).toContain("An older Ovis helper is still running on Office.");
    expect(shown()).not.toContain("or run");
    await ok();
    expect(shown()).toBe("");
  });

  it("copies the whole stop command with one press, however long, and says Copied", async () => {
    // a Mac's: the notice's one line cuts it long before its end (#7159)
    const command = `[ "$(born_of=48213; LC_ALL=C TZ=UTC ps -o lstart= -p $born_of 2>/dev/null | sed 's/^ *//;s/ *$//;s/  */ /g')" = 'Mon Dec 15 09:41:07 2026' ] && case "$(ps -o args= -p 48213)" in *ovis-server*remote*) kill 48213;; esac`;
    const copied = spyOn(clipboard, "copyText").mockImplementation(() => Promise.resolve(true));
    const id = `ssh-old-copy-${crypto.randomUUID()}`;
    await draw("Mac", id, { id, leftover_bridge: { command } });
    expect(button("Copy")).toBeDefined();
    await act(async () => { button("Copy")!.click(); });
    expect(copied.mock.calls.map(([text]) => text)).toEqual([command]);
    expect(button("Copied")).toBeDefined();
    expect(button("OK")).toBeDefined();
  });

  it("says Copied only of the command it copied, not of the next PC's", async () => {
    const copied = spyOn(clipboard, "copyText").mockImplementation(() => Promise.resolve(true));
    const [mac, linux] = [`ssh-mac-${crypto.randomUUID()}`, `ssh-linux-${crypto.randomUUID()}`];
    await draw("Mac", mac, { id: mac, leftover_bridge: { command: "kill 111" } });
    await act(async () => { button("Copy")!.click(); });
    expect(button("Copied")).toBeDefined();
    await draw("Linux", linux, { id: linux, leftover_bridge: { command: "kill 222" } });
    expect(shown()).toContain("kill 222");
    expect(button("Copied")).toBeUndefined();
    await act(async () => { button("Copy")!.click(); });
    expect(button("Copied")).toBeDefined();
    expect(copied.mock.calls.map(([text]) => text)).toEqual(["kill 111", "kill 222"]);
  });

  it("says nothing on the next PC of a copy that ends only after it is shown", async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    spyOn(clipboard, "copyText").mockImplementation(() => promise);
    const [mac, linux] = [`ssh-mac-late-${crypto.randomUUID()}`, `ssh-linux-late-${crypto.randomUUID()}`];
    await draw("Mac", mac, { id: mac, leftover_bridge: { command: "kill 111" } });
    await act(async () => { button("Copy")!.click(); });
    await draw("Linux", linux, { id: linux, leftover_bridge: { command: "kill 222" } });
    await act(async () => { resolve(true); });
    expect(button("Copy")).toBeDefined();
    expect(button("Copied")).toBeUndefined();
  });

  it("says Copied for its whole moment after a second copy too", async () => {
    spyOn(clipboard, "copyText").mockImplementation(() => Promise.resolve(true));
    const id = `ssh-twice-${crypto.randomUUID()}`;
    await draw("Mac", id, { id, leftover_bridge: { command: "kill 111" } });
    jest.useFakeTimers();
    try {
      await act(async () => { button("Copy")!.click(); });
      await act(async () => { jest.advanceTimersByTime(1500); });
      await act(async () => { button("Copied")!.click(); });
      await act(async () => { jest.advanceTimersByTime(1500); });
      expect(button("Copied")).toBeDefined();
      await act(async () => { jest.advanceTimersByTime(200); });
      expect(button("Copy")).toBeDefined();
    } finally { jest.useRealTimers(); }
  });

  it("offers no Copy without a stop command, or on the protected-channel notice", async () => {
    const noCmd = `ssh-old-nocopy-${crypto.randomUUID()}`;
    await draw("Office", noCmd, { id: noCmd, leftover_bridge: { command: null } });
    expect(button("Copy")).toBeUndefined();
    const fallback = `ssh-fallback-nocopy-${crypto.randomUUID()}`;
    await draw("Desk", fallback, { id: fallback, bridge_fallback: true, leftover_bridge: { command: "kill 1234" } });
    expect(shown()).toBe("Update Ovis on Desk for a safer connection.");
    expect(button("Copy")).toBeUndefined();
  });

  it("renders nothing when the row has no bridge notice", async () => {
    await draw("Desk", "local", { id: "local" });
    expect(shown()).toBe("");
    await draw(undefined);
    expect(shown()).toBe("");
  });
});
