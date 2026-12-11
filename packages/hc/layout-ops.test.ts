import { afterEach, describe, expect, it } from "bun:test";
import { HcConnection } from "./connection.ts";
import { FakeHcCore } from "./core.fake.ts";
import { LayoutStore, newLayoutId, readCore } from "./layout-ops.ts";

const connections: HcConnection[] = [];
afterEach(() => {
  for (const connection of connections.splice(0)) connection.close();
});

function setup(terminalEnv?: () => Promise<Record<string, string>>) {
  const core = new FakeHcCore({ version: "0.1.23" });
  const hc = new HcConnection(() => core.transport());
  connections.push(hc);
  const store = new LayoutStore(hc, {
    snapshot: () => readCore(hc, { host: null }),
    newId: newLayoutId,
    terminal: (address) => hc.call("terminal.get", { terminal: address }),
    ...(terminalEnv ? { terminalEnv } : {}),
  });
  return { core, hc, store };
}

describe("LayoutStore direct argv launch", () => {
  it("passes argv directly to terminal.run across workspace, tab, and split creation", async () => {
    const { core, store } = setup(async () => ({ COLORTERM: "truecolor" }));
    const argv = ["claude", "--resume", "ses_123"] as const;

    const created = await store.createWorkspace({
      name: "Agent WS",
      argv,
      cwd: "/tmp/project",
      env: { FOO: "bar" },
      labels: { "custom.role": "agent" },
    });

    const wsRun = core.calls().find((entry) => entry.method === "terminal.run");
    expect(wsRun?.params).toMatchObject({
      argv: ["claude", "--resume", "ses_123"],
      cwd: "/tmp/project",
      env: { COLORTERM: "truecolor", FOO: "bar" },
      keep: true,
      labels: { "custom.role": "agent" },
    });
    expect(core.terminal(created.root_pane.pane_id).argv).toEqual(["claude", "--resume", "ses_123"]);

    const tabArgv = ["codex", "resume", "thr_456"] as const;
    const tab = await store.createTab(created.workspace.workspace_id, {
      name: "Second",
      argv: tabArgv,
      cwd: "/tmp/project/sub",
    });
    const tabRun = core.calls().filter((entry) => entry.method === "terminal.run").at(-1);
    expect(tabRun?.params).toMatchObject({
      argv: ["codex", "resume", "thr_456"],
      cwd: "/tmp/project/sub",
      keep: true,
    });
    expect(core.terminal(tab.root_pane.pane_id).argv).toEqual(["codex", "resume", "thr_456"]);

    const splitPane = await store.split(created.root_pane.pane_id, "right", {
      argv: ["opencode", "--session", "s1"],
      env: { HANDOFF_ENV: "split" },
    });
    const splitRun = core.calls().filter((entry) => entry.method === "terminal.run").at(-1);
    expect(splitRun?.params).toMatchObject({
      argv: ["opencode", "--session", "s1"],
      cwd: "/tmp/project",
      env: { COLORTERM: "truecolor", HANDOFF_ENV: "split" },
      keep: true,
    });
    expect(core.terminal(splitPane.pane_id).argv).toEqual(["opencode", "--session", "s1"]);

    const startedAddress = await store.startWorkspace({
      name: "Direct",
      argv: ["gemini", "--resume", "g1"],
      cwd: "/tmp/direct",
    });
    expect(core.terminal(startedAddress).argv).toEqual(["gemini", "--resume", "g1"]);
  });

  it("omits argv from terminal.run when unset or empty, preserving default shell launch", async () => {
    const { core, store } = setup();

    const defaultWs = await store.createWorkspace({ name: "Default Shell", cwd: "/tmp/work" });
    const emptyArgvAddress = await store.startWorkspace({ name: "Empty Argv", argv: [], cwd: "/tmp/work" });

    const runs = core.calls().filter((entry) => entry.method === "terminal.run");
    expect(runs).toHaveLength(2);
    expect("argv" in runs[0]!.params).toBe(false);
    expect("argv" in runs[1]!.params).toBe(false);
    expect(core.terminal(defaultWs.root_pane.pane_id).argv).toEqual(["sh"]);
    expect(core.terminal(emptyArgvAddress).argv).toEqual(["sh"]);
  });

  it("preserves launchedPaneId on AdapterError when snapshot fails after terminal.run succeeds", async () => {
    const core = new FakeHcCore({ version: "0.1.23" });
    const hc = new HcConnection(() => core.transport());
    connections.push(hc);
    const store = new LayoutStore(hc, {
      snapshot: async () => { throw new Error("snapshot transport lost"); },
      newId: newLayoutId,
      terminal: (address) => hc.call("terminal.get", { terminal: address }),
    });

    let caught: unknown;
    try {
      await store.createWorkspace({ name: "Takeover", argv: ["claude", "--resume", "s1"], cwd: "/tmp/work" });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    const err = caught as { code?: string; launchedPaneId?: string; message?: string };
    expect(err.code).toBe("internal");
    expect(typeof err.launchedPaneId).toBe("string");
    expect(err.launchedPaneId!.length).toBeGreaterThan(0);
    expect(err.message).toContain(`hc started ${err.launchedPaneId},`);
  });
});
