import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import type { StoppedSessionsOutcome, StoppedSessionsRequest } from "../../../../packages/protocol/stopped-sessions.ts";
import { MachineContext } from "../lib/machineContext.tsx";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { shownStopped, StoppedSessionsContext, type StoppedOnPc, type StoppedSessionsApi } from "../lib/stoppedSessions.ts";
import { StoppedPaneBanner, StoppedSessionsNotice } from "./StoppedSessionsNotice.tsx";

let page: Page;
let savedMutationObserver: PropertyDescriptor | undefined;

beforeEach(() => {
  savedMutationObserver = Object.getOwnPropertyDescriptor(globalThis, "MutationObserver");
  page = openPage("http://127.0.0.1:7317/");
  Object.defineProperty(globalThis, "MutationObserver", { configurable: true, writable: true, value: page.window.MutationObserver });
  Object.defineProperty(page.window, "matchMedia", { configurable: true, writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  page.window.localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" }));
});

afterEach(async () => {
  await page.close();
  if (savedMutationObserver) Object.defineProperty(globalThis, "MutationObserver", savedMutationObserver);
  else Reflect.deleteProperty(globalThis, "MutationObserver");
});

const pcs: StoppedOnPc[] = [{ machineId: "local", restart: "life-2", sessions: [
  { pane_id: "p1", agent: "claude", cwd: "/work/api", resumes: true },
  { pane_id: "p2", agent: "codex", cwd: "/work/web", resumes: false },
] }];

function recording(answer: (request: { machineId: string; action: StoppedSessionsRequest["action"]; paneIds: readonly string[] }) => StoppedSessionsOutcome = ({ paneIds }) => ({ results: paneIds.map((pane_id) => ({ pane_id, outcome: "resumed" })) })) {
  const asked: { machineId: string; action: StoppedSessionsRequest["action"]; paneIds: readonly string[] }[] = [];
  const api: StoppedSessionsApi = {
    pcs,
    entry: (machineId, paneId) => pcs.find((pc) => pc.machineId === machineId)?.sessions.find((session) => session.pane_id === paneId) ?? null,
    act: async (machineId, action, paneIds) => { asked.push({ machineId, action, paneIds }); return answer({ machineId, action, paneIds }); },
  };
  return { api, asked };
}

const button = (label: string): HTMLButtonElement => [...document.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent === label)!;

describe("the notice of agents a restart stopped", () => {
  it("says how many stopped and starts nothing until Restore all is pressed, then asks for every pane at once", async () => {
    const { api, asked } = recording();
    await page.render(<SettingsProvider><StoppedSessionsNotice api={api} pcName={() => "Desk"} /></SettingsProvider>);
    expect(page.one("[data-testid=stopped-sessions]").textContent).toContain("2 agent sessions were stopped by the restart.");
    expect(asked).toEqual([]);
    await act(async () => { button("Restore all").click(); });
    expect(asked).toEqual([{ machineId: "local", action: "restore", paneIds: ["p1", "p2"] }]);
  });

  it("lists each one under Choose…, saying which reopens its conversation, and restores the one pressed alone", async () => {
    const { api, asked } = recording();
    await page.render(<SettingsProvider><StoppedSessionsNotice api={api} pcName={() => "Desk"} /></SettingsProvider>);
    await act(async () => { button("Choose…").click(); });
    const rows = [...document.querySelectorAll("li")];
    expect(rows.map((row) => row.textContent)).toEqual([
      "Claude Code in api · Reopens its conversationRestore",
      "Codex in web · Starts new: Ovis could not confirm its conversationRestore",
    ]);
    await act(async () => { rows[1]!.querySelector("button")!.click(); });
    expect(asked).toEqual([{ machineId: "local", action: "restore", paneIds: ["p2"] }]);
  });

  it("sets them aside on Not now", async () => {
    const { api, asked } = recording(({ paneIds }) => ({ results: paneIds.map((pane_id) => ({ pane_id, outcome: "dismissed" })) }));
    await page.render(<SettingsProvider><StoppedSessionsNotice api={api} pcName={() => "Desk"} /></SettingsProvider>);
    await act(async () => { button("Not now").click(); });
    expect(asked).toEqual([{ machineId: "local", action: "dismiss", paneIds: ["p1", "p2"] }]);
  });

  it("says why a pane was not restored", async () => {
    const { api } = recording(({ paneIds }) => ({ results: paneIds.map((pane_id) => ({ pane_id, outcome: "refused", error: { code: "session_in_use", message: "A live pane already runs this session." } })) }));
    await page.render(<SettingsProvider><StoppedSessionsNotice api={api} pcName={() => "Desk"} /></SettingsProvider>);
    await act(async () => { button("Restore all").click(); });
    expect(page.one("[role=alert]").textContent).toBe("Not restored: 2. A live pane already runs this session.");
  });

  it("names the conversation an agent that starts fresh was last seen on, and opens Earlier sessions for its pane", async () => {
    const opened: unknown[] = [];
    const fresh: StoppedOnPc[] = [{ machineId: "local", restart: "life-2", sessions: [{ pane_id: "p5", agent: "codex", cwd: "/work/web", resumes: false, last_seen: { id: "019a0b1c-2d3e", title: "Fix the login form" } }] }];
    const api: StoppedSessionsApi = { pcs: fresh, entry: () => null, act: async () => ({ results: [] }), openHistory: (...args) => { opened.push(args); } };
    await page.render(<SettingsProvider><StoppedSessionsNotice api={api} pcName={() => "Desk"} /></SettingsProvider>);
    await act(async () => { button("Choose…").click(); });
    expect(document.querySelector("li")?.textContent).toContain("Fix the login form");
    await act(async () => { button("Earlier sessions…").click(); });
    expect(opened).toEqual([["local", "p5", "codex"]]);
  });

  it("puts Restore over the pane that offers one, for that pane alone", async () => {
    const { api, asked } = recording();
    await page.render(<SettingsProvider><StoppedSessionsContext.Provider value={api}><MachineContext.Provider value="local">
      <StoppedPaneBanner paneId="p1" /><StoppedPaneBanner paneId="p3" />
    </MachineContext.Provider></StoppedSessionsContext.Provider></SettingsProvider>);
    expect([...document.querySelectorAll("[data-testid=stopped-pane]")]).toHaveLength(1);
    await act(async () => { button("Restore").click(); });
    expect(asked).toEqual([{ machineId: "local", action: "restore", paneIds: ["p1"] }]);
  });
});

describe("what a PC's answer offers now", () => {
  const roster = (lifetime: string, panes: Partial<HerdrPane>[]) => ({ id: "local", snapshot: { herdr_lifetime: lifetime, panes } as never });
  const read = { local: { lifetime: "life-2", restart: "life-2", sessions: pcs[0]!.sessions } };

  it("drops a pane that has an agent again or is gone, and everything once the roster names another runtime", () => {
    expect(shownStopped(read, [roster("life-2", [{ pane_id: "p1", agent: null }, { pane_id: "p3", agent: null }])])[0]?.sessions.map((session) => session.pane_id)).toEqual(["p1"]);
    expect(shownStopped(read, [roster("life-2", [{ pane_id: "p1", agent: "claude" }, { pane_id: "p2", agent: null }])])[0]?.sessions.map((session) => session.pane_id)).toEqual(["p2"]);
    expect(shownStopped(read, [roster("life-3", [{ pane_id: "p1", agent: null }])])).toEqual([]);
  });
});
