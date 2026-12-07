import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Machine } from "../../shared/machines.ts";
import type { AppActions } from "../lib/actions.ts";
import type { MyPc } from "../lib/account/myPcs.ts";
import type { AccountPcState } from "../lib/api.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import * as probes from "../lib/relay/pcStatus.ts";
import type { PcStatus } from "../lib/relay/pcStatus.ts";
import type { RelayFailure } from "../lib/relay/shellState.ts";
import { SettingsProvider } from "../lib/settings.ts";
import * as Manage from "./AccountManage.tsx";
import { AccountPcList, AccountPcRows } from "./AccountPcs.tsx";
import { MyPcRow } from "./SettingsDevicesPage.tsx";
import { HeaderPcSwitch } from "./HeaderPcSwitch.tsx";
import { buildOrbitModel } from "../lib/relayOrbitLayout.ts";
import { translate } from "../lib/i18n.ts";
import { indexedDeviceStore } from "../lib/relay/device.ts";
import { OtherPcs, installOtherPcs } from "../lib/relay/otherPcs.ts";
import { MyPcs, relayTabPcs } from "./ConnectStart.tsx";
import { MachineSidebar } from "./MachineSidebar.tsx";
import { RelayShellCardContent } from "./RelayShellScreens.tsx";
import { ShellPcs } from "./ShellPcs.tsx";
import * as Sidebar from "./SidebarAccountPcs.tsx";

const noop = () => {};
const id = "aaaa".repeat(8);
const seen = "2026-12-06T12:00:00Z";
const desk: MyPc = { server_id: id, name: "Desk", paired: false, linked: false, listed: true, joined: true,
  offline: false, outdated: false, last_seen_at: seen, added_at: null, join: { server_public_key: "key", relay: "wss://relay.example" } };
const answered = { kind: "answered", route: "lan", rttMs: 3 } as const;
const off = { kind: "offline", reason: "pc", at: 1 } as const;
const phone = { pcs: [], recent: [], current: null, sshPort: null, read: true, reread: noop };
let page: Page;
beforeEach(() => { page = openPage(); });
afterEach(() => page.close());

const machine: Machine = { id, server_id: id, kind: "relay", name: "Desk", state: "connected", enabled: true, error: null, snapshot: null };
const actions = new Proxy({}, { get: () => noop }) as AppActions;
const tree = (machines: Machine[]) => <MachineSidebar machines={machines} actions={actions} selectedMachineId={id} selectedPaneId={null}
  activity={{ seqs: () => new Map(), status: () => undefined }} onSelect={noop} onNew={noop} onSetup={noop} onUsageLogin={noop} />;
const view = (node: ReactNode) => page.render(<SettingsProvider>{node}</SettingsProvider>);
function markup(node: ReactNode) {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<SettingsProvider>{node}</SettingsProvider>);
  return host;
}

// Read only the rendered status and real controls. A list-wide refresh or a manual pairing flow is not a row recheck/add.
function renders(node: ReactNode, selector: string, word: string, actions: ("Check again" | "Add to this PC")[] = []) {
  const host = markup(node);
  const status = host.querySelector(selector);
  expect(status?.textContent?.split(" · ")[0]).toBe(word);
  expect([...host.querySelectorAll("button")].map((button) => button.textContent).filter((text) => text === "Check again" || text === "Add to this PC")).toEqual(actions);
}
const cases: { word: string; pc: MyPc; probe?: PcStatus }[] = [
  { word: "On", pc: desk, probe: answered }, { word: "Off", pc: { ...desk, offline: true }, probe: off },
  { word: "Seen recently", pc: desk }, { word: "New PC", pc: { ...desk, new_until: seen }, probe: answered },
  { word: "Update needed", pc: { ...desk, outdated: true }, probe: answered },
];
it.each(cases)("My PCs and account rows: $word from account and check facts", ({ word, pc, probe }) => {
  const status = new Map<string, PcStatus>(probe ? [[id, probe]] : []);
  renders(<MyPcs devices={[]} accountPcs={[pc]} checked={status} phone={phone} />, ".my-pc-state", word);
  renders(<AccountPcList pcs={[pc]} status={status} />, ".connection-text, .account-pc-state", word);
  if (!probe || pc.offline || pc.outdated || pc.new_until) renders(<AccountPcRows pcs={[pc]} onChanged={noop} />, ".settings-description", word);
});

it("link rows: a failed session and a known hold outrank the probe without inventing missing facts", () => {
  const props = { pcs: [desk], status: new Map([[id, answered]]), accountOff: new Set<string>(), recheck: noop };
  const selector = ".shell-pc-off > span:first-child";
  renders(<ShellPcs {...props} />, selector, "On");
  renders(<ShellPcs {...props} status={new Map([[id, off]])} />, selector, "Off", ["Check again"]);
  const failures = new Map<string, RelayFailure>([[id, "pc-unresponsive"]]);
  renders(<ShellPcs {...props} failures={failures} />, selector, "Could not reach this machine", ["Check again"]);
  renders(<ShellPcs {...props} failures={failures} reasons={new Map([[id, "new_pc"]])} />, selector, "New PC");
});

it("the tree reads its actual relay session, not the directory or a synthetic check", async () => {
  const draw = async (patch: Partial<Machine>, word: string) => {
    await view(tree([{ ...machine, ...patch }]));
    expect(page.one(".machine-group .machine-state").textContent).toBe(word);
    expect(page.container.querySelector(".machine-recheck, .account-pc-add")).toBeNull();
  };
  await draw({}, "On"); await draw({ state: "disconnected" }, "Off"); await draw({ state: "reconnecting" }, "Reconnecting…");

});

it("the page heading for an offline or unresponsive PC matches the corresponding link row", () => {
  for (const [failure, word] of [["pc-offline", "Off"], ["pc-unresponsive", "Could not reach this machine"]] as const) {
    renders(<RelayShellCardContent props={{ state: { kind: "failed", failure, name: "Desk", detail: null }, scoped: true, iosTab: false,
      onPair: noop, onRetry: noop, onCancel: noop, onBack: noop, onForget: noop, onUpdate: noop, onMatch: noop,
      onCodeStart: noop, onCodeSubmit: noop, onCodeMatch: noop }} />, "h1", word);
  }
});

it("Manage uses a directory heartbeat, not a live session; the new window outranks either heartbeat", () => {
  const pc = { server_id: id, label: "Desk", added_at: seen, last_seen_at: seen, public_key: null, relay: null, admitted_at: null, new_until: null };
  const now = Date.parse(seen);
  renders(<Manage.DirectoryPcRow pc={pc} now={now} prompt={null} />, ".visually-hidden", "Seen recently");
  renders(<Manage.DirectoryPcRow pc={pc} now={now + 3_600_000} prompt={null} />, ".visually-hidden", "Off");
  renders(<Manage.DirectoryPcRow pc={{ ...pc, new_until: seen }} now={now} prompt={null} />, ".visually-hidden", "New PC");
});

it("the account sidebar offers Add for a ready PC, never while held, offline or updating", () => {
  const draw = (state: AccountPcState, word: string, held: boolean | "unreadable" = false) => renders(<Sidebar.AccountPcRow
    pc={{ server_id: id, name: "Desk", ...desk.join!, new_until: held === true ? seen : null, ...(held === "unreadable" ? { new_until_unreadable: true as const } : {}) }} tail={undefined} hidden={false}
    declined={false} failedWith={undefined} opens={false} onAdd={noop}
    pcs={{ pcs: [], added: () => undefined, stateOf: () => state, pairing: null, failure: null, add: async () => {} }} />,
    ".machine-state", word, word === "On" ? ["Add to this PC"] : []);
  draw("ready", "On"); draw("offline", "Off"); draw("outdated", "Update needed"); draw("ready", "New PC", true); draw("ready", "New PC", "unreadable");
});

it("My PCs and the account list identify both twins with the same relay ID tails", () => {
  const pcs = [desk, { ...desk, server_id: "bbbb".repeat(8) }];
  for (const [node, selector] of [[<MyPcs devices={[]} accountPcs={pcs} phone={phone} />, ".relay-add-saved-name"],
    [<AccountPcList pcs={pcs} />, ".relay-shell-pc-name"]] as const) {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(<SettingsProvider>{node}</SettingsProvider>);
    expect([...host.querySelectorAll(selector)].map((el) => el.textContent)).toEqual(["Desk · aaaa", "Desk · bbbb"]);
  }
});

it("never signals ready for a paired PC that My PCs could not check", () => {
  const pc = { ...desk, paired: true };
  const devices = [{ server_id: id, name: "Desk", outdated: false }];
  const row = relayTabPcs(devices, [pc], {}, new Map(), { unread: true })[0]!;
  const host = markup(<MyPcs devices={devices} accountPcs={[pc]} accountUnread phone={phone} />);
  expect([row.display.word, row.display.dot, host.querySelector(".my-pc .status-dot")]).toEqual(["unknown", undefined, null]);
});

it("shows the failed path, not a pairing dot, after a relay check fails", () => {
  const status = new Map<string, PcStatus>([[id, { kind: "offline", reason: "relay", at: 1 }]]);
  for (const last_seen_at of [null, seen]) {
    const host = markup(<AccountPcList pcs={[{ ...desk, paired: true, last_seen_at }]} status={status} />);
    expect([host.querySelector(".connection-text")?.textContent, host.querySelector(".status-dot")?.getAttribute("data-state")])
      .toEqual(["Could not reach this machine", "failed"]);
  }
});

it("keeps the quiet relay failure reason beside the word in the tooltip and accessible status", async () => {
  await view(tree([{ ...machine, state: "reconnecting", error: "The PC did not finish the connection" }]));
  expect(page.one(".machine-group .machine-dot").classList.contains("is-error")).toBe(true);
  const wordAndReason = "Could not reach this machine · Desk answered but did not finish connecting in time. It may be busy or restarting. Try again; if it keeps happening, restart Ovis on Desk.";
  expect([page.one(".machine-group .machine-dot").title, page.one(".machine-group .machine-state").textContent]).toEqual([wordAndReason, wordAndReason]);
});

it("does not claim a resting session or a manually disconnected SSH PC is off", async () => {
  const resting: Machine = { ...machine, id: `shell-pc-${id}`, state: "disconnected" };
  const manual: Machine = { ...machine, kind: "ssh", state: "disconnected", enabled: false };
  Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: (run: FrameRequestCallback) => { run(0); return 1; } });
  await view(tree([resting, manual]));
  expect([...page.container.querySelectorAll(".machine-group .machine-state")].map(el => el.textContent)).toEqual(["Disconnected", "Disconnected"]);
  expect(page.container.querySelector(".machine-group")!.querySelector(".machine-dot")).toBeNull();
});

it("puts the update word in the tree dot without repeating the notice below it", async () => {
  const pc: Machine = { ...machine, state: "reconnecting", action_required: "update_bridge" };
  Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: (run: FrameRequestCallback) => { run(0); return 1; } });
  await view(tree([pc]));
  expect(page.one(".machine-group .machine-dot").title).toBe("Update needed");
  expect(page.one(".machine-group .machine-state").classList.contains("visually-hidden")).toBe(true);
  expect(page.one(".machine-group .machine-state-word").textContent).toBe("");
});

it("keeps the directory heartbeat dot in both account lists", () => {
  const pc = { server_id: id, label: "Desk", added_at: seen, last_seen_at: seen, public_key: null, relay: null, admitted_at: null, new_until: null };
  for (const node of [<Manage.DirectoryPcRow pc={pc} now={Date.parse(seen)} prompt={null} />, <AccountPcList pcs={[{ ...desk, paired: true }]} />]) {
    const host = markup(node);
    expect(host.textContent).toContain("Seen recently");
    expect(host.querySelector(".status-dot")?.getAttribute("data-state")).toBe("ready");
  }
});

it("gives Settings, the header switch and the map the same non-reach word for manual disconnect", async () => {
  page.window.happyDOM.setViewport({ width: 390, height: 844 });
  const remote: Machine = { ...machine, kind: "ssh", state: "disconnected", enabled: false };
  const machines = [{ ...machine, id: "here", name: "Local" }, remote];
  await view(<><MyPcRow machine={remote} outside={false} items={[]} /><HeaderPcSwitch machines={machines} name="Local" className="test" selectedMachineId="here" onPick={noop} /></>);
  const anchor = page.one<HTMLButtonElement>(".pc-switch");
  anchor.getBoundingClientRect = () => new page.window.DOMRect(10, 10, 120, 40);
  await act(async () => anchor.click());
  const map = buildOrbitModel({ machines, devices: [], relayStatus: null, watching: false, guest: false, t: (key, vars) => translate("en", key, vars) });
  expect([page.one(".settings-description").textContent, document.querySelector(`[data-item="pc:${id}"] .menu-item-hint, [data-item="pc:${id}"] .row-sheet-hint`)?.textContent,
    map.nodes.find(node => node.targetId === id)?.subtitle]).toEqual(["Disconnected", "Disconnected", "Disconnected"]);
});

it("keeps a held account twin as a New PC link next to its namesake tree", async () => {
  const twin = "bbbb".repeat(8);
  page.window.history.replaceState({}, "", `/s/${"c".repeat(32)}/`);
  document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
  const saved = spyOn(indexedDeviceStore, "list").mockResolvedValue([]);
  const probe = spyOn(probes, "checkPc").mockResolvedValue(answered);
  const others = new OtherPcs({ hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: key => key,
    open: async () => { throw Error("held links must not open a session"); }, events: () => noop,
    account: { read: async () => true, rows: () => [{ server_id: twin, name: "Desk", relay: "wss://relay.example", server_public_key: "key", open: false, off: false, reason: "new_pc" }] } });
  await others.readAccount();
  installOtherPcs(others);
  try {
    await view(tree([machine]));
    expect(page.one(".machine-group .machine-kind:not([data-way])").textContent).toContain("aaaa");
    const link = page.one(`a[href="/s/${twin}/"]`).closest("li")!;
    expect(link.textContent).toContain("bbbb");
    expect(link.querySelector(".shell-pc-reason")?.textContent).toBe("New PC");
    expect(link.querySelector("button")).toBeNull();
  } finally { await page.render(null); installOtherPcs(null); probe.mockRestore(); saved.mockRestore(); }
});
