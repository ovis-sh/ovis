// The Activity order as drawn, beside the time each row shows: the real activity hook, stamps and list.
import { afterEach, beforeEach, describe, expect, it, jest, setSystemTime } from "bun:test";
import { openPage, type Page } from "../lib/page.fixture.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import machinesFixture from "../../site/demo/fixtures/machines.json";
import { SettingsProvider } from "../lib/settings.ts";
import { SidebarActivityProvider, useSidebarActivityState } from "../lib/sidebarActivity.tsx";
import { useAgentStateStamping } from "../lib/useAgentStateSince.ts";
import { AgentSidebar } from "./AgentSidebar.tsx";

const fixture: Machine[] = JSON.parse(JSON.stringify(machinesFixture.machines));
const T = 1_800_000_000_000, MIN = 60_000;
type Row = Partial<HerdrPane> & { seq?: number };
let page: Page;

function pc(rows: Record<string, Row>, id = "local"): Machine {
  const machine = structuredClone(fixture[0]!);
  const pane = machine.snapshot!.panes[0]!;
  const { state_change_seq: _seq, ...agent } = machine.snapshot!.agents[0]!;
  const { changed_at: _c, core_status_time: _t, ...bare } = pane;
  machine.id = id;
  machine.snapshot!.finish_epoch = "e";
  machine.snapshot!.panes = Object.entries(rows).map(([pane_id, { seq: _s, ...row }]) => ({ ...bare, agent: "claude", agent_status: "idle", ...row, pane_id, terminal_id: `t-${pane_id}` }));
  machine.snapshot!.agents = Object.entries(rows).map(([pane_id, { seq, ...row }]) => ({ ...agent, agent: row.agent ?? "claude", pane_id, terminal_id: `t-${pane_id}`, agent_status: row.agent_status ?? "idle", ...(seq === undefined ? {} : { state_change_seq: seq }) }));
  return machine;
}
function Live({ machines }: { machines: Machine[] }) {
  const activity = useSidebarActivityState(machines, "local", null);
  useAgentStateStamping(machines, activity);
  return <SidebarActivityProvider value={activity}>
    <AgentSidebar machines={machines} selectedMachineId="local" selectedPaneId={null} stateWord={(m) => m.state} onSelect={() => {}} />
  </SidebarActivityProvider>;
}
const show = (...machines: Machine[]) => page.render(<SettingsProvider><Live machines={machines} /></SettingsProvider>);
const drawn = () => [...page.window.document.body.querySelectorAll("[data-machine][data-pane]")]
  .map((row) => `${row.getAttribute("data-pane")} ${row.querySelector(".agent-since")?.textContent ?? "-"}`);
const settings = (value: object) => page.window.localStorage.setItem("ovis:settings", JSON.stringify(value));
const core = (state: string, minutesAgo: number) => ({ core_status_time: { state, status_ms: T - minutesAgo * MIN } });

describe("Activity order and the time each row shows", () => {
  beforeEach(() => {
    page = openPage();
    page.setGlobals({ Event: page.window.Event, CustomEvent: page.window.CustomEvent, ResizeObserver: page.window.ResizeObserver, localStorage: page.window.localStorage });
    Object.assign(page.window, { requestAnimationFrame: () => 1, cancelAnimationFrame() {} });
    jest.useFakeTimers(); jest.setSystemTime(new Date(T));
    settings({ agentOrder: "activity" });
  });
  afterEach(async () => { await page.render(null); jest.useRealTimers(); setSystemTime(); await page.close(); });

  it("keeps an old finish in its place when it is opened, on one herdr-core PC", async () => {
    const other = { agent_status: "idle", changed_at: T - MIN, ...core("idle", 1) };
    await show(pc({ opened: { agent_status: "done", changed_at: T - 22 * MIN, ...core("idle", 22) }, fresh: other }));
    expect(drawn()).toEqual(["fresh 1m", "opened 22m"]);
    await show(pc({ opened: { agent_status: "idle", changed_at: T, ...core("idle", 22) }, fresh: other }));
    expect(drawn()).toEqual(["fresh 1m", "opened 22m"]);
  });

  it("keeps it in its place among several PCs' agents", async () => {
    const other = pc({ fresh: { changed_at: T - MIN, ...core("idle", 1) } }, "remote");
    await show(pc({ opened: { agent_status: "done", changed_at: T - 22 * MIN, ...core("idle", 22) } }), other);
    expect(drawn()).toEqual(["fresh 1m", "opened 22m"]);
    await show(pc({ opened: { agent_status: "idle", changed_at: T, ...core("idle", 22) } }), other);
    expect(drawn()).toEqual(["fresh 1m", "opened 22m"]);
  });

  it("keeps no time among herdr's counters when they arrive after the first roster", async () => {
    const rows = (a: string, seqs: boolean) => pc({ a: { agent_status: a, changed_at: T - 60 * MIN, ...(seqs && { seq: a === "idle" ? 5 : 7 }) }, b: { agent_status: "working", changed_at: T - MIN, ...(seqs && { seq: 6 }) } });
    await show(rows("working", false));
    await show(rows("idle", true));
    expect(drawn().map((r) => r.split(" ")[0])).toEqual(["b", "a"]);
  });

  it("leaves an agent without a counter after the counted ones", async () => {
    await show(pc({ uncounted: { changed_at: T, ...core("idle", 0) }, counted: { seq: 5, changed_at: T - MIN } }));
    expect(drawn().map((row) => row.split(" ")[0])).toEqual(["counted", "uncounted"]);
  });
});
