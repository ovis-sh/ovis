import { expect, it } from "bun:test";
import { browserPanelUrl, sharedTabSource, type BrowserShare } from "../../../../packages/protocol/browser-panel.ts";
import { VIEW_LEASE_MS, VIEW_LIMIT } from "../../../../packages/protocol/fap-views.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { pane, roster } from "./ssh-pc.test-helpers.ts";
import { SharedBrowserTabs } from "./shared-browser-tabs.ts";

const ref: BrowserShare = { source: "harness", terminalId: "t", paneId: "p", tabId: "a", bootId: "boot", lifetime: "life-1", workspaceId: "w1" };
const agent = { ...pane("p", "a", "t"), agent: "codex" };
const view = pane("q", "b", "u");
const snapshot = (...panes: HerdrPane[]) => ({
  ...roster(panes),
  workspaces: [{ workspace_id: "w1", active_tab_id: "a", agent_status: "idle" as const,
    focused: true, label: "test", number: 1, pane_count: panes.length, tab_count: 2 }],
});
const original = snapshot(agent, view);
const jpeg = "data:image/jpeg;base64,/9j/AA==";

it("drops an MCP preview on task end even if the provider survives, leaving the other shares alone", () => {
  let active = true;
  const shares = new SharedBrowserTabs(() => {});
  try {
    const task = shares.begin(ref, original, () => active)!;
    const other = shares.begin(ref, original)!;
    for (const { id, publisher } of [task, other]) expect(shares.send(id, publisher, "harness", original, jpeg)).toBe(true);
    active = false;
    expect(shares.preview(task.id, original)).toBeUndefined();
    expect(shares.send(task.id, task.publisher, "harness", original, jpeg)).toBe(false);
    expect(shares.list().map(p => p.id)).toEqual([other.id]);
  } finally { shares.stop(); }
});

it("publishes one opaque page, without putting its grant or pixels in the normal panel list", () => {
  let changes = 0;
  const shares = new SharedBrowserTabs(() => { changes++; });
  try {
    const { id, publisher } = shares.begin(ref, original)!;
    expect(shares.list()).toHaveLength(0);
    expect(shares.place(id, original, "q")).toBeUndefined();
    expect(changes).toBe(0);
    expect(shares.send(id, publisher, "user", original, jpeg)).toBe(false);
    expect(shares.send(id, "wrong", "harness", original, jpeg)).toBe(false);
    for (const bad of ["https://example.org", "data:image/svg+xml;base64,/9j/AA==", jpeg + "x".repeat(200_000), {}]) {
      expect(shares.send(id, publisher, "harness", original, bad)).toBe(false);
    }
    expect(shares.preview(id, original)?.frame).toBeNull();
    expect(shares.send(id, publisher, "harness", original, jpeg)).toBe(true);
    expect(shares.preview(id, original)).toEqual({ frame: jpeg });
    const p = shares.list()[0]!;
    expect(sharedTabSource(p.url)).toBe("harness");
    expect(browserPanelUrl(p.url)).toBeNull();
    expect(p.owners).toEqual([{ pane_id: "p", terminal_id: "t", tab_id: "a", placement: "pane" }]);
    expect(shares.send(id, publisher, "harness", original, jpeg)).toBe(true);
    expect(JSON.stringify(shares.list())).not.toContain(publisher);
    expect(JSON.stringify(shares.list())).not.toContain(jpeg);
    expect(changes).toBe(1);
    expect(shares.close(id, "a")).toBeNull();
    expect(shares.send(id, publisher, "harness", original, jpeg)).toBe(false);
    expect(changes).toBe(2);
  } finally { shares.stop(); }
});

it("does not inherit a terminal, moved workspace, changed agent, old runtime, or duplicate source", () => {
  const shares = new SharedBrowserTabs(() => {});
  try {
    for (const invalid of [
      snapshot(agent, agent), snapshot(view), snapshot({ ...agent, agent: "agy" }), snapshot({ ...agent, tab_id: "moved" }),
      snapshot({ ...agent, terminal_id: "moved" }), snapshot({ ...agent, workspace_id: "other" }),
      { ...original, herdr_lifetime: "other" },
    ]) {
      const { id } = shares.begin(ref, original)!;
      expect(shares.preview(id, invalid)).toBeUndefined();
      expect(shares.preview(id, original)).toBeUndefined();
    }
    const shell = snapshot(pane("p", "a", "t"));
    expect(shares.begin(ref, shell)).toBeNull();
    expect(shares.begin({ ...ref, source: "user" }, shell)).toBeTruthy();
    shares.observe(null);
    expect(shares.list()).toEqual([]);
  } finally { shares.stop(); }
});

it("ties a separate tab to the original source, showing a terminal again on split or agent launch", () => {
  const shares = new SharedBrowserTabs(() => {});
  try {
    const { id, publisher } = shares.begin(ref, original)!;
    expect(shares.send(id, publisher, "harness", original, jpeg)).toBe(true);
    expect(shares.place(id, original, "p")).toBeUndefined();
    expect(shares.place(id, snapshot(agent, { ...view, workspace_id: "other" }), "q")).toBeUndefined();
    expect(shares.place(id, original, "q")?.owners.at(-1)?.placement).toBe("tab");
    shares.observe(snapshot(agent, view, pane("r", "b", "w")));
    expect(shares.list()[0]?.owners).toHaveLength(1);
    expect(shares.place(id, original, "q")).toBeTruthy();
    shares.observe(snapshot(agent, { ...view, agent: "agy" }));
    expect(shares.list()[0]?.owners).toHaveLength(1);
    expect(shares.place(id, original, "q")).toBeTruthy();
    expect(shares.close(id, "a")?.owners[0]?.tab_id).toBe("b");
    shares.observe(snapshot(view));
    expect(shares.list()).toHaveLength(0);
  } finally { shares.stop(); }
});

it("expires stalled publishers without a reader extending their lifetime and drops every frame on stop", () => {
  let time = 0;
  const shares = new SharedBrowserTabs(() => {}, () => time);
  try {
    const { id, publisher } = shares.begin(ref, original)!;
    for (let i = 1; i < VIEW_LIMIT; i++) expect(shares.begin(ref, original)).toBeTruthy();
    expect(shares.begin(ref, original)).toBeNull();
    time = VIEW_LEASE_MS - 1;
    expect(shares.send(id, publisher, "harness", original, jpeg)).toBe(true);
    time += VIEW_LEASE_MS - 1;
    expect(shares.list()).toHaveLength(1);
    expect(shares.preview(id, original)?.frame).toBe(jpeg);
    time++;
    expect(shares.preview(id, original)).toBeUndefined();
    expect(shares.begin(ref, original)).toBeTruthy();
  } finally { shares.stop(); }
  expect(shares.list()).toHaveLength(0);
});
