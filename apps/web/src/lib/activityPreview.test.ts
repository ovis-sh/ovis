import { afterEach, expect, it, mock, spyOn } from "bun:test";
import type { BrowserPanel } from "../../../../packages/protocol/browser-panel.ts";
import type { ControlState } from "../../../../packages/protocol/browser-control.ts";
import type { PaneReadResult, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { activityPage, activityPanes, currentActivityPane, pageOwner, sharedActivityPage, visibleExcerpt } from "./activityPreview.ts";
import { previewQueue, readActivityPage, readVisiblePane, watchPreview } from "./activityReads.ts";
import { host } from "./host.ts";
import { browserTab } from "./browserTabs.ts";

afterEach(() => mock.restore());

const pane = { pane_id: "p1", terminal_id: "t1", workspace_id: "lab", tab_id: "a", agent: "codex", agent_status: "working" };
const other = { ...pane, pane_id: "p2", terminal_id: "t2", tab_id: "b", agent: null };
const owner = { pane_id: "p2", tab_id: "b", terminal_id: "t2" };
const panel: BrowserPanel = { id: "browser-1", machine_id: "local", owners: [owner], profile: "agent", runs_in: "pc",
  url: "https://example.org/path", opened_at: 100 };
const state: ControlState = { seq: 1, frame: { data: "data:image/jpeg;base64,AAAA", width: 1280, height: 800 },
  control: { panel_id: panel.id, machine_id: "local", runs_in: "pc", profile: "agent", agent: { tab_id: "a", pane_id: "p1", terminal_id: "t1" },
    target_id: "page-1", holder: "agent", url: "https://example.org/account?private=1#private", title: "private", last_action: null, started_at: 100 } };
const snapshot = {
  herdr_lifetime: "runtime-a", workspaces: [{ workspace_id: "lab" }, { workspace_id: "away" }],
  tabs: [{ workspace_id: "lab", tab_id: "a" }, { workspace_id: "lab", tab_id: "b" }, { workspace_id: "away", tab_id: "far" }],
  panes: [pane, other, { ...other, pane_id: "p3", terminal_id: "t3", agent: "agy", tab_id: "a" },
    { ...other, workspace_id: "away", pane_id: "elsewhere", tab_id: "far" },
    { ...other, pane_id: "lost", restore_error: "terminal missing" }],
  layouts: [], agents: [],
} as unknown as SessionSnapshot;
const rows = activityPanes(snapshot, "lab");
const first = rows[0]!;
const screen: PaneReadResult = { ...pane, revision: 1, source: "visible", format: "text", truncated: false, text: "hello" };

it("follows tab order and identifies each split without including lost panes or other workspaces", () => {
  expect(rows.map(row => [row.pane.pane_id, row.index, row.part])).toEqual([["p1", 1, 1], ["p3", 1, 2], ["p2", 2, null]]);
  expect(activityPanes({ ...snapshot, herdr_lifetime: "" }, "lab")).toEqual([]);
  expect(activityPanes(snapshot, "unknown")).toEqual([]);
});

it("will not jump to a reused pane, moved worker, hidden split or replacement runtime", () => {
  expect(currentActivityPane(snapshot, snapshot, first)).toBe(true);
  expect(currentActivityPane(null, snapshot, first)).toBe(false);
  expect(currentActivityPane({ ...snapshot, herdr_lifetime: "other" }, snapshot, first)).toBe(false);
  for (const patch of [{ agent: "claude" }, { terminal_id: "other" }, { workspace_id: "away" }, { tab_id: "b" }]) {
    expect(currentActivityPane({ ...snapshot, panes: [{ ...first.pane, ...patch }] }, snapshot, first)).toBe(false);
  }
  expect(currentActivityPane({ ...snapshot, layouts: [{ tab_id: "a", zoomed: true, focused_pane_id: "p3", panes: [] } as never] }, snapshot, first)).toBe(false);
});

it("keeps six visible lines without control characters, scrollback or another pane's result", async () => {
  const read = spyOn(host.http, "getJson").mockResolvedValue({ read: screen });
  const abort = new AbortController();
  expect(await readVisiblePane(first, abort.signal)).toBe("hello");
  expect(read).toHaveBeenCalledWith("/api/pane/read?pane_id=p1&source=visible&format=text",
    { method: "GET", cache: "no-store", signal: abort.signal });
  expect(visibleExcerpt(first.pane, { ...screen, text: "before\n1\n2\n  3\n\n4\n5\n6\u0007\u202e\n───\n" })).toBe("1\n2\n  3\n4\n5\n6");
  for (const changes of [{ source: "recent" as const }, { pane_id: "other" }, { tab_id: "b" }, { workspace_id: "away" }]) {
    expect(visibleExcerpt(first.pane, { ...screen, ...changes })).toBeNull();
  }
});

it("uses the dedicated tab while preserving the controller and never covers an agent or a replacement terminal", () => {
  const dedicated: BrowserPanel = { ...panel, owners: [state.control!.agent, { ...owner, placement: "tab" }] };
  const row = rows.find(p => p.pane.pane_id === "p2")!;
  const page = activityPage(rows, dedicated, state)!;
  expect(page.dedicated).toBe(true);
  expect(page.owner.key).toBe(row.key);
  expect(page.source.key).toBe(first.key);
  expect(browserTab([dedicated], [row.pane], "local")).toBe(dedicated);
  expect(browserTab([dedicated], [row.pane, first.pane], "local")).toBeUndefined();
  expect(browserTab([dedicated], [row.pane], "different")).toBeUndefined();
  const paired = { ...dedicated, machine_id: "paired-mac" };
  expect(browserTab([dedicated, paired], [row.pane], "paired-mac")).toBe(paired);
  expect(browserTab([paired], [row.pane], "local")).toBeUndefined();
  expect(browserTab([{ ...paired, shared: { source: "user", bootId: "b", lifetime: "runtime-a", workspaceId: "lab",
    tabId: "a", paneId: "p1", terminalId: "t1" } }], [row.pane], "paired-mac")).toBeUndefined();
  for (const change of [{ agent: "agy" }, { terminal_id: "replacement" }, { tab_id: "moved" }]) {
    expect(browserTab([dedicated], [{ ...row.pane, ...change }], "local")).toBeUndefined();
  }
});

it("matches the selected paired machine only and never forwards private shares to a relay", () => {
  const remote = activityPanes(snapshot, "lab", "remote");
  expect(remote[0]!.key).not.toBe(first.key);
  expect(pageOwner(remote, panel)).toBeUndefined();
  expect(activityPage(remote, panel, state)).toBeNull();
  const pcPanel = { ...panel, machine_id: "remote" };
  expect(pageOwner(remote, pcPanel)?.pane.pane_id).toBe("p2");
  expect(activityPage(remote, pcPanel, state)?.source.machineId).toBe("remote");
  expect(pageOwner(remote, { ...pcPanel, shared: { source: "user", workspaceId: "lab", lifetime: "runtime-a",
    terminalId: "t1", tabId: "a", paneId: "p1", bootId: "old" } })).toBeUndefined();
});

it("keeps the publisher separate from the selected tab and refuses a changed or moved source", () => {
  const shared = { source: "harness" as const, bootId: "b", lifetime: "runtime-a", workspaceId: "lab", paneId: "p1", tabId: "a", terminalId: "t1" };
  const dedicated = { ...panel, shared, owners: [{ ...owner, placement: "tab" as const }] };
  const live = sharedActivityPage(rows, dedicated);
  expect(live?.source.key).toBe(first.key);
  expect(live?.dedicated).toBe(true);
  expect(live?.owner.pane.pane_id).toBe("p2");
  expect(live?.site).toBe("");
  for (const patch of [{ terminalId: "new" }, { workspaceId: "away" }, { paneId: "p2" }, { tabId: "b" }]) {
    expect(sharedActivityPage(rows, { ...dedicated, shared: { ...shared, ...patch } })).toBeNull();
  }
  expect(sharedActivityPage(rows, { ...dedicated, owners: [] })).toBeNull();
  expect(sharedActivityPage(rows, { ...dedicated, machine_id: "away" })).toBeNull();
});

it("names a verified product on its preview and never substitutes another browser", () => {
  const named = { ...panel, browser: "brave" as const };
  expect(activityPage(rows, named, { ...state, control: { ...state.control!, browser: "brave" } })?.site).toBe("Brave · example.org");
  expect(activityPage(rows, named, { ...state, control: { ...state.control!, browser: "chrome" } })).toBeNull();
  expect(activityPage(rows, named, state)).toBeNull();
});

it("shows a browser only for its verified controller and owner, even in separate tabs", async () => {
  const page = activityPage(rows, panel, state)!;
  expect(page.source.key).toBe(first.key);
  expect(page.owner.pane.pane_id).toBe("p2");
  expect(page.site).toBe("example.org");
  expect(page.frame).toBe(state.frame!.data);
  expect(activityPage(rows, panel, { ...state, frame: { ...state.frame!, data: "https://example.org/remote" } })?.frame).toBeUndefined();
  expect(pageOwner(rows, { ...panel, machine_id: "remote" })).toBeUndefined();
  for (const owners of [[], [{ ...owner, terminal_id: "other" }], [{ ...owner, tab_id: "far" }]]) {
    expect(activityPage(rows, { ...panel, owners }, state)).toBeNull();
  }
  for (const changed of [{ machine_id: "remote" }, { panel_id: "other" }, { target_id: "" }, { agent: { ...state.control!.agent, terminal_id: "t4" } }]) {
    expect(activityPage(rows, panel, { ...state, control: { ...state.control!, ...changed } })).toBeNull();
  }
  const read = spyOn(host.browser, "controlState").mockResolvedValue({ ...state, control: { ...state.control!, target_id: "replacement" } });
  expect(await readActivityPage(page, new AbortController().signal)).toBeNull();
  read.mockResolvedValue({ ...state, control: null });
  expect(await readActivityPage(page, new AbortController().signal)).toBeNull();
  expect(read).toHaveBeenCalledTimes(2);
});

it("limits concurrent reads, aborts on close and drops late replies and queued work", async () => {
  const queue = previewQueue(1);
  const starts: string[] = [];
  const answers: (string | null)[] = [];
  const finish = Promise.withResolvers<string>();
  const served = Promise.withResolvers<void>();
  let aborted = false;
  const stop = watchPreview(queue, 2000, signal => {
    starts.push("one");
    signal.addEventListener("abort", () => { aborted = true; });
    return finish.promise;
  }, answer => answers.push(answer));
  const skip = watchPreview(queue, 2000, async () => { starts.push("two"); return "skip"; }, answer => answers.push(answer));
  const last = watchPreview(queue, 2000, async () => { starts.push("three"); return "ok"; }, answer => { answers.push(answer); served.resolve(); });
  try {
    expect(starts).toEqual(["one"]);
    skip(); stop();
    expect(aborted).toBe(true);
    finish.resolve("late");
    await served.promise;
    expect(starts).toEqual(["one", "three"]);
    expect(answers).toEqual(["ok"]);
  } finally { skip(); stop(); last(); }
});
