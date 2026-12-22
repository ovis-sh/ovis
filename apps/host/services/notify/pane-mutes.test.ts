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

  it("stays on a new pane whose roster has not come yet, and through the empty roster of a herdr that is starting", () => {
    let herdr = "a";
    const preferences = new PreferenceStore(folder());
    const { status } = hub(undefined, undefined, undefined, () => herdr, undefined, { stateDir: folder() }, preferences);
    const mute = (...keys: string[]): void => { preferences.set({ settings: {}, muted_panes: keys }); }, muted = () => preferences.get().muted_panes;
    handlers.onBaseline([pane("w1:p1", "t1")]);
    mute("w1:p1", "w1:p2");
    // asked for before the pane was there, or while its number was another terminal's
    handlers.onBaseline([pane("w1:p1", "t1")], new Set(), Date.now() - 1_000);
    handlers.onBaseline([pane("w1:p1", "t1"), pane("w1:p2", "t0")], new Set(), Date.now() - 1_000);
    herdr = "b";
    handlers.herdrLive?.identity();
    handlers.onBaseline([]);
    expect(muted()).toEqual(["w1:p1", "w1:p2"]);
    handlers.onBaseline([pane("w1:p1", "t1"), pane("w1:p2", "t2")]);
    expect(muted()).toEqual(["w1:p1", "w1:p2"]);
    status.collector.stop();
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

  it.each([["on", false], ["off, as over a reboot of the PC", true]] as const)("stays with its pane when herdr starts again while Ovis is %s", (_how, off) => {
    let herdr = "a";
    const dir = folder(), preferences = new PreferenceStore(dir);
    const start = () => hub(undefined, undefined, undefined, () => herdr, undefined, { stateDir: dir }, preferences).status.collector;
    let collector = start();
    handlers.onBaseline([pane("w1:p1", "t1"), pane("w1:p2", "t2"), pane("w1:p3", "t3")]);
    preferences.set({ settings: {}, muted_panes: ["w1:p1", "w1:p2"] });
    if (off) collector.stop();
    herdr = "b";
    if (off) collector = start(); else handlers.herdrLive?.identity();
    handlers.onBaseline([]);
    // w1:p2 did not come back
    handlers.onBaseline([pane("w1:p1", "t7"), pane("w1:p3", "t8")]);
    expect(preferences.get().muted_panes).toEqual(["w1:p1"]);
    // from then on it is that terminal's, as before
    handlers.onBaseline([pane("w1:p2", "t9"), pane("w2:p1", "t7"), pane("w1:p1", "t5")]);
    expect(preferences.get().muted_panes).toEqual(["w2:p1"]);
    handlers.onBaseline([pane("w2:p1", "t6")]);
    expect(preferences.get().muted_panes).toEqual([]);
    collector.stop();
  });

  it("goes with its terminal over an update of herdr that hands the terminals on", () => {
    let life = "a";
    const preferences = new PreferenceStore(folder());
    const mutes = keepPaneMutes(folder(), preferences, () => ({ place: "/run/herdr.sock", life }));
    mutes.roster("local", [pane("w1:p1", "t1")]);
    preferences.set({ settings: {}, muted_panes: ["w1:p1"] });
    life = "b";
    mutes.roster("local", [pane("w1:p1", "t2"), pane("w2:p1", "t1")]);
    expect(preferences.get().muted_panes).toEqual(["w2:p1"]);
    mutes.stop();
  });

  it("is not a pane's of another herdr that answers now, nor of one nothing proves to be the same", () => {
    const dir = folder(), preferences = new PreferenceStore(dir);
    let at: { place: string; life: string } | undefined = { place: "/run/one.sock", life: "a" };
    const mutes = keepPaneMutes(dir, preferences, () => at);
    mutes.roster("local", [pane("w1:p1", "t1"), pane("w1:p2", "t2")]);
    preferences.set({ settings: {}, muted_panes: ["w1:p1", "w1:p2"] });
    at = undefined;
    mutes.roster("local", [pane("w1:p1", "t3"), pane("w1:p2", "t2")]);
    expect(preferences.get().muted_panes).toEqual(["w1:p2"]);
    at = { place: "/run/two.sock", life: "b" };
    mutes.roster("local", [pane("w1:p2", "t4")]);
    expect(preferences.get().muted_panes).toEqual([]);
    mutes.stop();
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
      expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ terminals: { "w1:p1": "t1" }, herdrs: {} });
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

  it("stays with its pane when the herdr of a PC this server reaches starts again, and leaves when that PC is read from another one", () => {
    const preferences = new PreferenceStore(folder());
    const mutes = keepPaneMutes(folder(), preferences);
    const heard = (life: string, session: string, ...panes: ReturnType<typeof pane>[]): void => { mutes.heard({ type: "machines", machines: [{ id: "nas", name: "nas", kind: "ssh", enabled: true, state: "connected", error: null, target: { destination: "nas", session }, snapshot: { panes, herdr_lifetime: life } } as unknown as Machine] }); };
    heard("a", "main", pane("w1:p1", "t1"));
    preferences.set({ settings: {}, muted_panes: ["remote:nas:w1%3Ap1"] });
    heard("b", "main", pane("w1:p1", "t2"));
    expect(preferences.get().muted_panes).toEqual(["remote:nas:w1%3Ap1"]);
    heard("c", "work", pane("w1:p1", "t3"));
    expect(preferences.get().muted_panes).toEqual([]);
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

  it("goes by where the panes were when a list could not be saved and herdr then started again", () => {
    let life = "a";
    const dir = folder(), preferences = new PreferenceStore(dir);
    const mutes = keepPaneMutes(dir, preferences, () => ({ place: "/run/herdr.sock", life }));
    mutes.roster("local", [pane("w1:p1", "t1"), pane("w1:p2", "t2")]);
    preferences.set({ settings: {}, muted_panes: ["w1:p1", "w1:p2"] });
    const set = preferences.set.bind(preferences);
    preferences.set = () => { throw new Error("EACCES"); };
    // the first closed and its number is another's; the second moved
    mutes.roster("local", [pane("w1:p1", "t3"), pane("w2:p1", "t2")]);
    preferences.set = set;
    life = "b";
    mutes.roster("local", [pane("w1:p1", "t4"), pane("w2:p1", "t5")]);
    expect(preferences.get().muted_panes).toEqual(["w2:p1"]);
    mutes.stop();
  });

  it("stays with its pane when the first list after herdr started again cannot be saved", () => {
    let life = "a";
    const dir = folder(), preferences = new PreferenceStore(dir);
    const mutes = keepPaneMutes(dir, preferences, () => ({ place: "/run/herdr.sock", life }));
    mutes.roster("local", [pane("w1:p1", "t1"), pane("w1:p2", "t2")]);
    preferences.set({ settings: {}, muted_panes: ["w1:p1", "w1:p2"] });
    life = "b";
    const set = preferences.set.bind(preferences);
    preferences.set = () => { throw new Error("EACCES"); };
    mutes.roster("local", [pane("w1:p1", "t3")]);
    preferences.set = set;
    mutes.roster("local", [pane("w1:p1", "t3")]);
    expect(preferences.get().muted_panes).toEqual(["w1:p1"]);
    // the same again, and then the last pane closes
    life = "c";
    preferences.set = () => { throw new Error("EACCES"); };
    mutes.roster("local", [pane("w1:p1", "t4")]);
    preferences.set = set;
    mutes.roster("local", []);
    expect(preferences.get().muted_panes).toEqual([]);
    mutes.stop();
  });

  it("leaves when the last pane closed, so that no new terminal gets it after herdr started again", () => {
    let life = "a";
    const dir = folder(), preferences = new PreferenceStore(dir);
    const start = () => keepPaneMutes(dir, preferences, () => ({ place: "/run/herdr.sock", life }));
    let mutes = start();
    mutes.roster("local", [pane("w1:p1", "t1")]);
    preferences.set({ settings: {}, muted_panes: ["w1:p1"] });
    mutes.stop();
    // Ovis is off while herdr starts again: it has no pane yet, or none for good, and only the first is no answer
    life = "b";
    mutes = start();
    mutes.roster("local", []);
    expect(preferences.get().muted_panes).toEqual(["w1:p1"]);
    mutes.roster("local", [pane("w1:p1", "t2")]);
    expect(preferences.get().muted_panes).toEqual(["w1:p1"]);
    mutes.roster("local", []);
    expect(preferences.get().muted_panes).toEqual([]);
    life = "c";
    mutes.roster("local", [pane("w1:p1", "t3")]);
    expect(preferences.get().muted_panes).toEqual([]);
    mutes.stop();
  });
});
