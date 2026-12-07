import { afterEach, beforeEach, expect, it } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Machine } from "../../shared/machines.ts";
import type { AppActions } from "../lib/actions.ts";
import type { MyPc } from "../lib/account/myPcs.ts";
import type { AccountPcState } from "../lib/api.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import type { PcStatus } from "../lib/relay/pcStatus.ts";
import type { RelayFailure } from "../lib/relay/shellState.ts";
import { SettingsProvider } from "../lib/settings.ts";
import * as Manage from "./AccountManage.tsx";
import { AccountPcList, AccountPcRows } from "./AccountPcs.tsx";
import { MyPcs } from "./ConnectStart.tsx";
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

// Read only the rendered status and real controls. A list-wide refresh or a manual pairing flow is not a row recheck/add.
function renders(node: ReactNode, selector: string, word: string, actions: ("Check again" | "Add to this PC")[] = []) {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<SettingsProvider>{node}</SettingsProvider>);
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
  const pc: Machine = { id, kind: "relay", name: "Desk", state: "connected", enabled: true, error: null, snapshot: null };
  const actions = new Proxy({}, { get: () => noop }) as AppActions;
  const draw = async (patch: Partial<Machine>, word: string) => {
    await page.render(<SettingsProvider><MachineSidebar machines={[{ ...pc, ...patch }]} actions={actions}
    selectedMachineId={id} selectedPaneId={null} activity={{ seqs: () => new Map(), status: () => undefined }}
    onSelect={noop} onNew={noop} onSetup={noop} onUsageLogin={noop} /></SettingsProvider>);
    expect(page.one(".machine-group .machine-state").textContent).toBe(word);
    expect(page.container.querySelector(".machine-recheck, .account-pc-add")).toBeNull();
  };
  await draw({}, "On"); await draw({ state: "disconnected" }, "Off"); await draw({ state: "reconnecting" }, "Reconnecting…");
  await draw({ state: "reconnecting", error: "The PC did not finish the connection" }, "Could not reach this machine");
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
  const draw = (state: AccountPcState, word: string, held = false) => renders(<Sidebar.AccountPcRow
    pc={{ server_id: id, name: "Desk", ...desk.join!, new_until: held ? seen : null }} tail={undefined} hidden={false}
    declined={false} failedWith={undefined} opens={false} onAdd={noop}
    pcs={{ pcs: [], added: () => undefined, stateOf: () => state, pairing: null, failure: null, add: async () => {} }} />,
    ".machine-state", word, word === "On" ? ["Add to this PC"] : []);
  draw("ready", "On"); draw("offline", "Off"); draw("outdated", "Update needed"); draw("ready", "New PC", true);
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
