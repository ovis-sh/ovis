import { afterAll, describe, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentStatus } from "../../../../packages/protocol/protocol.ts";
import type { Machine, MachineEvent } from "../../../../packages/protocol/machines.ts";
import { handlers, useStatusFixtures } from "../../core/status.fake.ts";
import { PreferenceStore } from "../preferences.ts";
import { keepPaneMutes } from "./pane-mutes-file.ts";

const { hub } = useStatusFixtures();
const root = mkdtempSync(join(tmpdir(), "pane-mutes-"));
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

const pane = (pane_id: string, terminal_id: string, agent_status: AgentStatus = "idle") =>
  ({ pane_id, terminal_id, workspace_id: "w1", tab_id: "w1:t1", agent: "claude", agent_status });

let dirs = 0;
const folder = (): string => mkdtempSync(join(root, `s${++dirs}-`));
/** an Ovis on the state folder `stateDir`, as one start of it */
function ovis(stateDir: string) {
  const preferences = new PreferenceStore(stateDir);
  const started = hub(undefined, undefined, undefined, undefined, undefined, { stateDir }, preferences);
  return {
    stop: () => started.status.collector.stop(),
    mute: (...keys: string[]) => { preferences.set({ settings: {}, muted_panes: keys }); },
    muted: () => preferences.get().muted_panes,
    revision: () => preferences.get().revision,
  };
}

// Herdr 1 and herdr-core give their events and rosters to the same handlers (herdr-host/collector.ts)
describe("the mute of a pane (M7)", () => {
  it("goes with the pane when it moves", () => {
    const { mute, muted } = ovis(folder());
    handlers.onBaseline([pane("w1:p1", "t1"), pane("w1:p2", "t2")]);
    mute("w1:p1");
    handlers.onPaneMoved("w1:p1", "w2:p1");
    handlers.onBaseline([pane("w2:p1", "t1"), pane("w1:p2", "t2")]);
    expect(muted()).toEqual(["w2:p1"]);
  });

  it("stays with a new pane under the old number when the word of the move comes after the roster", () => {
    const { mute, muted } = ovis(folder());
    handlers.onBaseline([pane("w1:p1", "t1")]);
    handlers.onBaseline([pane("w2:p1", "t1"), pane("w1:p1", "t2")]);
    mute("w1:p1");
    handlers.onPaneMoved("w1:p1", "w2:p1");
    handlers.onBaseline([pane("w2:p1", "t1"), pane("w1:p1", "t2")]);
    expect(muted()).toEqual(["w1:p1"]);
  });

  it.each([
    ["ended", () => { handlers.onPaneEnded("w1:p1"); }],
    ["was closed", () => { handlers.onPaneClosed("w1:p1"); }],
    ["went with its tab", () => {}],
  ] as const)("leaves with a pane that %s, so the number starts unmuted", (_how, away) => {
    const { mute, muted } = ovis(folder());
    handlers.onBaseline([pane("w1:p1", "t1"), pane("w1:p2", "t2")]);
    mute("w1:p1", "w1:p2");
    away();
    handlers.onBaseline([pane("w1:p2", "t2")]);
    expect(muted()).toEqual(["w1:p2"]);
    handlers.onBaseline([pane("w1:p1", "t3"), pane("w1:p2", "t2")]);
    expect(muted()).toEqual(["w1:p2"]);
  });

  it("does not pass to another terminal that has the number in the next roster", () => {
    const { mute, muted } = ovis(folder());
    handlers.onBaseline([pane("w1:p1", "t1")]);
    mute("w1:p1");
    // also where that terminal's status came in while the roster was read: no other roster has to follow
    handlers.onBaseline([pane("w1:p1", "t9")], new Set(["w1:p1"]), Date.now() - 1_000);
    expect(muted()).toEqual([]);
  });

  it("is on the right pane after Ovis was off: moved, or gone and its number given out again", () => {
    const dir = folder();
    const before = ovis(dir);
    handlers.onBaseline([pane("w1:p1", "t1"), pane("w1:p2", "t2"), pane("w1:p3", "t3")]);
    before.mute("w1:p1", "w1:p2", "w1:p3");
    before.stop();
    const after = ovis(dir);
    handlers.onBaseline([pane("w1:p1", "t7"), pane("w2:p5", "t2"), pane("w1:p3", "t3")]);
    expect(after.muted()).toEqual(["w2:p5", "w1:p3"]);
  });

  it("takes a list kept before this: a pane still there stays muted, one that is gone does not", () => {
    const dir = folder();
    writeFileSync(join(dir, "muted-panes.json"), JSON.stringify({ muted_panes: ["w1:p1", "w1:p8"] }));
    const { muted } = ovis(dir);
    handlers.onBaseline([pane("w1:p1", "t1")]);
    expect(muted()).toEqual(["w1:p1"]);
  });

  it("stays on a new pane whose roster has not come yet, and through an empty roster", () => {
    const { mute, muted } = ovis(folder());
    handlers.onBaseline([pane("w1:p1", "t1")]);
    mute("w1:p1", "w1:p2");
    // asked for before the pane was there, or while its number was another terminal's
    handlers.onBaseline([pane("w1:p1", "t1")], new Set(), Date.now() - 1_000);
    handlers.onBaseline([pane("w1:p1", "t1"), pane("w1:p2", "t0")], new Set(), Date.now() - 1_000);
    handlers.onBaseline([]);
    expect(muted()).toEqual(["w1:p1", "w1:p2"]);
    handlers.onBaseline([pane("w1:p1", "t1"), pane("w1:p2", "t2")]);
    expect(muted()).toEqual(["w1:p1", "w1:p2"]);
  });

  it("is the new terminal's when the number was another's before every pane went", () => {
    const { mute, muted } = ovis(folder());
    handlers.onBaseline([pane("w1:p1", "t1")]);
    handlers.onBaseline([]);
    mute("w1:p1");
    handlers.onBaseline([pane("w1:p1", "t2")], new Set(), Date.now() + 1_000);
    expect(muted()).toEqual(["w1:p1"]);
  });

  it("is the new terminal's when herdr was replaced and its first roster has not come yet", () => {
    let herdr = "a";
    const preferences = new PreferenceStore(folder());
    const { status } = hub(undefined, undefined, undefined, () => herdr, undefined, { stateDir: folder() }, preferences);
    handlers.onBaseline([pane("w1:p1", "t1")]);
    herdr = "b";
    handlers.herdrLive?.identity();
    preferences.set({ settings: {}, muted_panes: ["w1:p1"] });
    handlers.onBaseline([pane("w1:p1", "t2")], new Set(), Date.now() + 1_000);
    expect(preferences.get().muted_panes).toEqual(["w1:p1"]);
    status.collector.stop();
  });

  it("keeps two mutes apart when a late roster has one pane under the number the other has now", () => {
    const { mute, muted } = ovis(folder());
    handlers.onBaseline([pane("w1:p1", "t1")]);
    mute("w1:p1", "w1:p2");
    handlers.onBaseline([pane("w1:p2", "t1")], new Set(), Date.now() - 1_000);
    handlers.onBaseline([pane("w1:p1", "t1"), pane("w1:p2", "t2")], new Set(), Date.now() + 1_000);
    expect(muted()).toEqual(["w1:p1", "w1:p2"]);
  });

  it("leaves with a new pane that closed before any roster showed it", () => {
    const { mute, muted } = ovis(folder());
    handlers.onBaseline([pane("w1:p1", "t1")]);
    mute("w1:p2");
    handlers.onBaseline([pane("w1:p1", "t1")], new Set(), Date.now() + 1_000);
    expect(muted()).toEqual([]);
  });

  it("saves nothing while nothing changes, and never mutes a pane nobody muted", () => {
    const { mute, muted, revision } = ovis(folder());
    handlers.onBaseline([pane("w1:p1", "t1"), pane("w1:p2", "t2")]);
    mute("w1:p1");
    const saved = revision();
    handlers.onBaseline([pane("w1:p1", "t1"), pane("w1:p2", "t2")]);
    handlers.onBaseline([pane("w1:p1", "t1"), pane("w1:p2", "t2")]);
    handlers.onPaneMoved("w1:p2", "w2:p1");
    expect([muted(), revision()]).toEqual([["w1:p1"], saved]);
  });

  const pc = (state: Machine["state"], ...panes: ReturnType<typeof pane>[]): MachineEvent =>
    ({ type: "machines", machines: [{ id: "nas", name: "nas", kind: "ssh", enabled: true, state, error: null, snapshot: { panes } } as unknown as Machine] });

  it("is the terminal's that the pages show, also before a roster of the collector has it", () => {
    const preferences = new PreferenceStore(folder());
    const mutes = keepPaneMutes(folder(), preferences);
    const shown = (...panes: ReturnType<typeof pane>[]): void => { mutes.heard({ type: "machines", machines: [{ id: "local", name: "here", kind: "local", enabled: true, state: "connected", error: null, snapshot: { panes } } as unknown as Machine] }); };
    mutes.roster("local", [pane("w1:p1", "t1")], 0);
    shown(pane("w1:p1", "t2"), pane("w1:p2", "t3"));
    preferences.set({ settings: {}, muted_panes: ["w1:p1", "w1:p2"] });
    // asked for before the pages showed the two
    mutes.roster("local", [pane("w1:p1", "t1")], Date.now() - 1_000);
    expect(preferences.get().muted_panes).toEqual(["w1:p1", "w1:p2"]);
    mutes.roster("local", [pane("w1:p1", "t2"), pane("w2:p1", "t3")], Date.now() + 1_000);
    expect(preferences.get().muted_panes).toEqual(["w1:p1", "w2:p1"]);
    mutes.stop();
  });

  it("writes the terminals of the mutes again, with nothing changed, once a write of them failed", () => {
    const dir = folder();
    const file = join(dir, "muted-terminals.json");
    const preferences = new PreferenceStore(dir);
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    try {
      mkdirSync(file);
      const mutes = keepPaneMutes(dir, preferences);
      mutes.roster("local", [pane("w1:p1", "t1")]);
      preferences.set({ settings: {}, muted_panes: ["w1:p1"] });
      expect(warned).toHaveBeenCalled();
      rmSync(file, { recursive: true });
      mutes.roster("local", [pane("w1:p1", "t1")]);
      expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ terminals: { "w1:p1": "t1" } });
      mutes.stop();
    } finally { warned.mockRestore(); }
  });

  it("does not pass to a new terminal on a PC this server reaches, for the first mute there too", () => {
    const preferences = new PreferenceStore(folder());
    const mutes = keepPaneMutes(folder(), preferences);
    mutes.heard(pc("connected", pane("w1:p1", "t1")));
    preferences.set({ settings: {}, muted_panes: ["remote:nas:w1%3Ap1"] });
    mutes.heard(pc("connected", pane("w1:p1", "t9")));
    expect(preferences.get().muted_panes).toEqual([]);
    mutes.stop();
  });

  it("follows a pane of a PC this server reaches, and waits for a PC that is away", () => {
    const preferences = new PreferenceStore(folder());
    const mutes = keepPaneMutes(folder(), preferences);
    mutes.heard(pc("connected", pane("w1:p1", "t1"), pane("w1:p2", "t2")));
    preferences.set({ settings: {}, muted_panes: ["remote:nas:w1%3Ap1", "remote:nas:w1%3Ap2", "remote:other:w1%3Ap1", "w1:p1"] });
    mutes.heard(pc("connected", pane("w3:p1", "t1"), pane("w1:p2", "t2")));
    expect(preferences.get().muted_panes).toEqual(["remote:nas:w3%3Ap1", "remote:nas:w1%3Ap2", "remote:other:w1%3Ap1", "w1:p1"]);
    mutes.heard(pc("disconnected"));
    mutes.heard(pc("reconnecting", pane("w9:p9", "t9")));
    expect(preferences.get().muted_panes).toHaveLength(4);
    mutes.heard(pc("connected", pane("w3:p1", "t1"), pane("w1:p2", "t8")));
    expect(preferences.get().muted_panes).toEqual(["remote:nas:w3%3Ap1", "remote:other:w1%3Ap1", "w1:p1"]);
    mutes.stop();
  });

  it("keeps the mute as it was when the list cannot be saved, and tries at the next roster", () => {
    const dir = folder();
    const preferences = new PreferenceStore(dir);
    const mutes = keepPaneMutes(dir, preferences);
    mutes.roster("local", [pane("w1:p1", "t1")]);
    preferences.set({ settings: {}, muted_panes: ["w1:p1"] });
    const set = preferences.set.bind(preferences);
    preferences.set = () => { throw new Error("EACCES"); };
    mutes.roster("local", [pane("w2:p1", "t1")]);
    expect(preferences.get().muted_panes).toEqual(["w1:p1"]);
    preferences.set = set;
    mutes.roster("local", [pane("w2:p1", "t1")]);
    expect(preferences.get().muted_panes).toEqual(["w2:p1"]);
    mutes.stop();
  });
});
