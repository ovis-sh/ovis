import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, StrictMode, useState } from "react";

import type { AppActions } from "../lib/actions.ts";
import { translate } from "../lib/i18n.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import type { SecurityFacts } from "../lib/useAccess.ts";
import type { UpdatesModel } from "../lib/updates.ts";
import { firstFound } from "./SettingsBody.tsx";
import { SettingsDialog } from "./SettingsDialog.tsx";

describe("a link to a group that comes late (#3459)", () => {
  let page: Page;
  let fetch: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
  const held: (() => void)[] = [];

  beforeEach(async () => {
    page = openPage();
    page.setGlobals({
      ResizeObserver: page.window.ResizeObserver, MutationObserver: page.window.MutationObserver,
      CSS: page.window.CSS, __HERDR_TEST_HOOKS__: false, __APP_VERSION__: "0.5.9",
    });
    // the agents' catalog is held, then answers: Agents' Install another agent fold is drawn only then
    fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
      if (new URL(input instanceof Request ? input.url : String(input), "http://localhost").pathname.endsWith("/agent-catalog")) {
        return new Promise<Response>((resolve) => held.push(() => resolve(Response.json({ platform: "linux", agents: [{ id: "letta", name: "Letta Code", vendor: "Letta", kind: "harness", description: "", detect: { binaries: ["letta"] },
          state: { installed: false, binary: null, on_path: null, version: null, version_error: null, meets_min_version: null },
          install: { primary: { shell: "posix", command: "npm install -g @letta-ai/letta-code", requires: [] }, alternatives: [] } }] }))));
      }
      return new Response(null, { status: 404 });
    }, { preconnect: globalThis.fetch.preconnect }));
    const noop = () => {};
    await page.render(<SettingsProvider>
      <SettingsDialog open linkPage="agents" linkSection="install" onClose={noop} onUsageLogin={noop} onOpenPane={noop}
        actions={{} as AppActions} updates={{} as UpdatesModel} auth={null} herdrVersion={null} security={{} as SecurityFacts}
        onEnableNotifications={async () => "sent"} onDisableNotifications={async () => {}} saveError={null} savePaused={false} saveRetrying={false} onRetrySave={noop} />
    </SettingsProvider>);
  });

  afterEach(async () => {
    try {
      await page.close();
    } finally {
      fetch.mockRestore();
      held.length = 0;
    }
  });

  const search = () => document.querySelector<HTMLInputElement>("input[type='search']")!;
  const focused = () => document.activeElement?.getAttribute("data-section") ?? document.activeElement?.getAttribute("aria-label");
  const groupComes = async (): Promise<boolean> => {
    await act(async () => { for (const fail of held.splice(0)) fail(); });
    return document.querySelector(".settings-body:not([hidden]) [data-section='install']") !== null;
  };

  it("focuses the group once it is drawn, while the reader has done nothing", async () => {
    expect(document.querySelector("[data-section='install']") === null).toBe(true);
    expect(await groupComes()).toBe(true);
    expect(focused()).toBe("install");
  });

  it("leaves the focus in the search box the reader moved it to", async () => {
    await act(async () => search().focus());
    expect(await groupComes()).toBe(true);
    expect(focused()).toBe("Search settings");
  });

  it("leaves focus on a body control reached by Tab from the tab list when the late group arrives", async () => {
    const agentsTab = document.querySelector<HTMLButtonElement>('[data-settings-page="agents"]')!;
    expect(document.activeElement === agentsTab).toBe(true);
    const setupGuide = [...document.querySelectorAll<HTMLButtonElement>(".settings-body button")]
      .find((button) => button.textContent?.includes("Setup guide"))!;
    expect(setupGuide).toBeDefined();
    await act(async () => {
      agentsTab.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }) as unknown as Event);
      setupGuide.focus();
    });
    expect(document.activeElement === setupGuide).toBe(true);
    expect(await groupComes()).toBe(true);
    expect(focused()).toBe("guide");
    expect(document.activeElement === setupGuide).toBe(true);
  });
});

describe("settings search landing and copy (#3459)", () => {
  let page: Page;
  let fetch: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;

  const mount = async (updates: UpdatesModel = {
    status: {
      managed: false, auto_update: false, phase: "idle", current_revision: "aaaa111", latest_revision: "aaaa111",
      current_version: "0.5.9", latest_version: "0.5.9", available: false, checked_at: null,
      blocked_reason: "Switch the source checkout to main to update.", error: null,
    },
    error: null, busy: false, needsReload: false, reload: null, notes: null, installed: null,
    request: async () => undefined, failure: null, offered: null,
  } as unknown as UpdatesModel) => {
    const noop = () => {};
    await page.render(<SettingsProvider>
      <SettingsDialog open onClose={noop} onUsageLogin={noop} onOpenPane={noop}
        actions={{} as AppActions} updates={updates} auth={null} herdrVersion={null} security={{} as SecurityFacts} machines={[]}
        onEnableNotifications={async () => "sent"} onDisableNotifications={async () => {}} saveError={null} savePaused={false} saveRetrying={false} onRetrySave={noop} />
    </SettingsProvider>);
  };

  beforeEach(() => {
    page = openPage();
    page.setGlobals({
      ResizeObserver: page.window.ResizeObserver, MutationObserver: page.window.MutationObserver,
      CSS: page.window.CSS, __HERDR_TEST_HOOKS__: false, __APP_VERSION__: "0.5.9",
    });
    fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
      const path = new URL(input instanceof Request ? input.url : String(input), "http://localhost").pathname;
      if (path.endsWith("/plugins/actions")) {
        return Response.json({ plugins: [{ plugin_id: "demo", name: "Demo Plugin", version: "1.0.0", enabled: true, actions: [] }] });
      }
      if (path.endsWith("/agent-catalog")) {
        return Response.json({ platform: "linux", agents: [] });
      }
      if (path.endsWith("/api/devices")) return Response.json({ devices: [] });
      return new Response(null, { status: 404 });
    }, { preconnect: globalThis.fetch.preconnect }));
  });

  afterEach(async () => {
    try {
      await page.close();
    } finally {
      fetch.mockRestore();
    }
  });

  /** what a search found on one page */
  const results = (id: string) => document.querySelector(`[data-search-page="${id}"]`)!.closest<HTMLElement>(".settings-search-page")!;
  /** Searches, and opens a page by its title among the results: the page shown then, and the setting the focus is on (its group, where it has no name of its own). */
  const searchAndOpen = async (query: string, id: string): Promise<(string | undefined)[]> => {
    await page.type(document.querySelector<HTMLInputElement>("input[type='search']")!, query);
    // flush async effects such as /plugins/actions
    await act(async () => { await Promise.resolve(); });
    await act(async () => { document.querySelector<HTMLButtonElement>(`[data-search-page="${id}"]`)!.click(); });
    await act(async () => { await Promise.resolve(); });
    const focused = document.activeElement!;
    return [document.querySelector<HTMLElement>("#settings-panel")?.dataset["page"], focused.closest<HTMLElement>("[data-setting]")?.dataset["setting"] || focused.closest<HTMLElement>("[data-section]")?.dataset["section"]];
  };

  it("lands on the setting a search found, on the page that holds it", async () => {
    await mount();
    // a computer shows Appearance, Typing, Sidebar and Chat as one page
    expect(await searchAndOpen("Terminal input mode", "typing")).toEqual(["appearance", "terminalInputMode"]);
    expect(await searchAndOpen("Terminal display mode", "terminal")).toEqual(["terminal", "terminalDisplayMode"]);
    expect(await searchAndOpen("Alert sound", "alerts")).toEqual(["alerts", "alertSound"]);
    expect(await searchAndOpen("Language", "appearance")).toEqual(["appearance", "language"]);
    expect(await searchAndOpen("Theme", "appearance")).toEqual(["appearance", "mode"]);
    expect(await searchAndOpen("Named agent groups", "experimental")).toEqual(["experimental", "agentNamedGroups"]);
    expect(await searchAndOpen("Toggle sidebar", "shortcuts")).toEqual(["shortcuts", "toggle-sidebar"]);
  });

  it("says which page the panel holds, not the tab it is behind", async () => {
    await mount();
    await searchAndOpen("Chat width", "more-chat");
    const panel = document.querySelector("#settings-panel")!;
    expect([panel.getAttribute("role"), panel.getAttribute("aria-label"), panel.getAttribute("aria-labelledby")]).toEqual(["tabpanel", "Chat", null]);
  });

  it("names a page of More settings with it among the results, where the page in front has the same name", async () => {
    await mount();
    await page.type(document.querySelector<HTMLInputElement>("input[type='search']")!, "agents list");
    expect([results("sidebar"), results("more-sidebar")].map((found) => [found.getAttribute("aria-label"), found.querySelector("[data-search-page]")!.getAttribute("aria-label")]))
      .toEqual([["Sidebar", "Open Sidebar"], ["More settings › Sidebar", "Open More settings › Sidebar"]]);
  });

  it("lets the user switch Terminal display mode in More settings -> Terminal", async () => {
    await mount();
    await searchAndOpen("Terminal display mode", "terminal");
    const group = document.querySelector<HTMLElement>('[role="group"][aria-label="Terminal display mode"]');
    expect(group).not.toBeNull();
    const option = (label: string) => [...group!.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === label);
    expect(option("Fit to screen")?.getAttribute("aria-pressed")).toBe("true");
    await act(async () => { option("Original width")?.click(); });
    expect(option("Original width")?.getAttribute("aria-pressed")).toBe("true");
    await act(async () => { option("Wrap to screen")?.click(); });
    expect(option("Wrap to screen")?.getAttribute("aria-pressed")).toBe("true");
  });

  it("leaves the settings of a page alone when a double click on the row that opens it ends there", async () => {
    await mount();
    const press = async (target: Element, detail: number) => { await act(async () => { target.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true, cancelable: true, detail }) as unknown as Event); }); };
    await press(document.querySelector('[data-opens="more-appearance"]')!, 1);
    const mono = () => [...document.querySelectorAll<HTMLButtonElement>('[data-setting="agentMarks"] button')].find((button) => button.textContent === "Mono")!;
    await press(mono(), 2);
    expect(mono().getAttribute("aria-pressed")).toBe("false");
    await press(mono(), 1);
    expect(mono().getAttribute("aria-pressed")).toBe("true");
    // two quick presses that both began on this page are both the person's
    await press([...document.querySelectorAll('[data-setting="agentMarks"] button')].find((button) => button !== mono())!, 2);
    expect(mono().getAttribute("aria-pressed")).toBe("false");
  });

  it("lands on the group of a setting that has no name of its own", async () => {
    await mount();
    expect(await searchAndOpen("herdr plugins", "terminal")).toEqual(["terminal", "plugins"]);
    expect(await searchAndOpen("This device's speed", "more-environments")).toEqual(["more-environments", "phone-more"]);
  });

  it("explains Auto's agent and touch-screen rule in Panes open in across all 4 languages", async () => {
    await mount();
    const row = [...document.querySelectorAll<HTMLElement>(".settings-row")]
      .find((candidate) => candidate.querySelector(".settings-label")?.textContent === "Panes open in")!;
    expect(row).toBeDefined();
    const en = row.querySelector(".settings-description, .visually-hidden")?.textContent ?? "";
    expect(en).toContain("Auto");
    expect(en).toContain("agent");
    expect(en).toContain("touch screen");
    expect(en).toContain("shell");
    expect(translate("ko", en)).toContain("에이전트");
    expect(translate("ja", en)).toContain("エージェント");
    expect(translate("zh", en)).toContain("Agent");
  });

  it("keeps Models effort/model search hits working without matching arbitrary children", async () => {
    await mount();
    const input = document.querySelector<HTMLInputElement>("input[type='search']")!;
    await page.type(input, "effort");
    await act(async () => { await Promise.resolve(); });
    const labels = [...results("more-agents").querySelectorAll<HTMLElement>("[data-setting] .settings-label")].map((el) => [el.closest<HTMLElement>("[data-section]")?.dataset["section"], el.textContent]);
    expect(labels).toEqual([["agent-models", "Claude Code"], ["agent-models", "Codex"]]);
    expect(await searchAndOpen("effort", "more-agents")).toEqual(["more-agents", "agent-models"]);
  });

  it("finds a setting by the names of its choices", async () => {
    await mount();
    const input = document.querySelector<HTMLInputElement>("input[type='search']")!;
    const found = (id: string) => [...results(id).querySelectorAll<HTMLElement>("[data-setting] .settings-label")].map((label) => label.textContent);
    await page.type(input, "한국어");
    expect(found("appearance")).toEqual(["Language"]);
    await page.type(input, "english");
    expect(found("appearance")).toEqual(["Language"]);
    await page.type(input, "full access");
    expect(found("more-agents")).toEqual(["Codex"]);
  });

  it("opens a page on the first thing found there, and passes over a group that only holds other text", () => {
    const first = (...groups: string[]) => {
      const found = document.createElement("section");
      found.innerHTML = groups.join("");
      return firstFound(found);
    };
    const hidden = `<section data-section="hidden"><div class="settings-card"><div class="settings-item"><div data-setting="held">Held</div></div></div></section>`;
    const unnamed = `<section data-section="unnamed"><div class="settings-card"><div data-setting="">Found</div></div></section>`;
    const named = `<section data-section="group"><div class="settings-card"><div data-setting="named">Found</div></div></section>`;
    const titled = `<section data-section="titled" data-found=""><div class="settings-card"><div class="settings-item">OpenAI API key</div></div></section>`;
    expect([first(hidden, named, titled), first(hidden, unnamed, named), first(hidden, titled, named), first(hidden), firstFound(null)]).toEqual(["named", "unnamed", "titled", null, null]);
  });

  it("keeps Settings tab stops reachable across an external .relay-pairing-prompt after FloatingPortal focusout", async () => {
    const rect = [new page.window.DOMRect(0, 0, 100, 30)] as unknown as DOMRectList;
    Object.defineProperty(page.window.HTMLElement.prototype, "getClientRects", {
      configurable: true,
      value: () => rect,
    });

    const prompt = document.body.appendChild(document.createElement("div"));
    prompt.className = "relay-pairing-prompt";
    prompt.tabIndex = -1;
    prompt.scrollIntoView = () => {};
    const approve = prompt.appendChild(document.createElement("button"));
    approve.textContent = "Approve";
    approve.scrollIntoView = () => {};
    const deny = prompt.appendChild(document.createElement("button"));
    deny.textContent = "Deny";
    deny.scrollIntoView = () => {};

    try {
      await mount();
      const dialog = document.querySelector<HTMLElement>(".settings-dialog")!;
      const closeBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="Close settings"]')!;
      const tab = async (shiftKey = false) => {
        await act(async () => {
          (document.activeElement ?? document.body).dispatchEvent(
            new page.window.KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true }) as unknown as Event,
          );
        });
      };

      // Move focus from inside SettingsDialog to the external .relay-pairing-prompt and fire
      // focusout with relatedTarget so Base UI FloatingPortal's disableFocusInside runs.
      await act(async () => {
        closeBtn.focus();
        closeBtn.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true, relatedTarget: prompt }));
        prompt.focus();
      });

      // Tab forward through prompt -> Approve -> Deny -> back into SettingsDialog's first stop
      expect(document.activeElement).toBe(prompt);
      await tab(false);
      expect(document.activeElement).toBe(approve);
      await tab(false);
      expect(document.activeElement).toBe(deny);
      await tab(false);
      expect(dialog.contains(document.activeElement)).toBe(true);

      // Shift+Tab from first Settings stop lands on the prompt container, then back into SettingsDialog
      await tab(true);
      expect(document.activeElement).toBe(prompt);
      await tab(true);
      expect(dialog.contains(document.activeElement)).toBe(true);
    } finally {
      prompt.remove();
    }
  });

  for (const strict of [false, true]) {
    it(`restores focus to the external opener when Settings closes (strict=${strict})`, async () => {
      const noop = () => {};
      const updates = {
        status: null, error: null, busy: false, needsReload: false, reload: null, notes: null, installed: null,
        request: async () => undefined, failure: null, offered: null,
      } as unknown as UpdatesModel;
      function Harness() {
        const [open, setOpen] = useState(false);
        return (
          <SettingsProvider>
            <button type="button" data-id="external-opener" onClick={() => setOpen(true)}>Open settings</button>
            <SettingsDialog
              open={open}
              onClose={() => setOpen(false)}
              onUsageLogin={noop}
              onOpenPane={noop}
              actions={{} as AppActions}
              updates={updates}
              auth={null}
              herdrVersion={null}
              security={{} as SecurityFacts}
              onEnableNotifications={async () => "sent"}
              onDisableNotifications={async () => {}}
              saveError={null}
              savePaused={false}
              saveRetrying={false}
              onRetrySave={noop}
            />
          </SettingsProvider>
        );
      }

      await page.render(strict ? <StrictMode><Harness /></StrictMode> : <Harness />);
      const opener = document.querySelector<HTMLButtonElement>('[data-id="external-opener"]')!;
      await act(async () => { opener.focus(); });
      expect(document.activeElement).toBe(opener);

      await act(async () => { opener.click(); });
      const dialog = document.querySelector<HTMLElement>(".settings-dialog")!;
      expect(dialog).not.toBeNull();
      // Portal stays inside SettingsDialog's mount container (in DOM order, below later sibling modals like FilesDialog)
      expect(page.container.contains(dialog)).toBe(true);
      expect(document.activeElement).not.toBe(opener);
      expect(dialog.contains(document.activeElement)).toBe(true);

      await act(async () => {
        (document.activeElement as HTMLElement).dispatchEvent(
          new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }) as unknown as Event,
        );
      });
      expect(document.querySelector(".settings-dialog")).toBeNull();
      expect(document.activeElement).toBe(opener);
    });
  }
});
