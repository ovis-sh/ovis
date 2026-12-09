import { describe, expect, it } from "bun:test";

import type { PairedDevice } from "../../shared/access.ts";
import type { Machine } from "../../shared/machines.ts";
import { pcLinks, pcLinksDeviceKey, type PcLinks } from "../../shared/pc-links.ts";
import { orbitSummary } from "../components/RelayOrbitMap.tsx";
import { translate } from "./i18n.ts";
import { exportAccountKey } from "../../shared/account-records.ts";
import { FakeAccountService } from "../../shared/account-service-fake.ts";
import { AccountService } from "./account/service.ts";
import { memoryAccountStore, memoryLock } from "./account/store.ts";
import { placeSatellites } from "./orbitSatelliteLayout.ts";
import { satelliteFold } from "./orbitSatellites.ts";
import { orbitCounts, orbitInventory } from "./orbitInventory.ts";
import { pcLinksShown } from "./relay/pcLinksCache.ts";
import { pcRow } from "./relay/pcRow.ts";
import { pcSession } from "./relay/pcSession.ts";
import { buildOrbitModel, layoutOrbit, type OrbitModel } from "./relayOrbitLayout.ts";

const t = (key: string, vars?: Record<string, string | number>) => translate("en", key, vars);
const sessionRow = (machine: Machine) => pcRow({ session: pcSession(machine) });
const [A, B, C] = ["a", "b", "c"].map(c => c.repeat(32)) as [string, string, string];
const now = Date.parse("2026-12-09T03:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const machine = (m: Partial<Machine> & Pick<Machine, "id" | "name" | "kind">): Machine => ({ enabled: true, state: "connected", error: null, snapshot: null, ...m });
const device = (d: Partial<PairedDevice> & Pick<PairedDevice, "id" | "label">): PairedDevice =>
  ({ role: "drive", created_at: iso(now - 86_400_000), last_seen_at: iso(now - 3_600_000), current: false, ...d });

// A's own: two SSH PCs of its own (one on, one refusing), an SSH link that reaches the account's PC B, a code-paired browser
const rosterA = [machine({ id: "local", kind: "local", name: "A", server_id: A }),
  machine({ id: "build", kind: "ssh", name: "Build", target: { destination: "me@build.lan" } }),
  machine({ id: "nas", kind: "ssh", name: "Nas", target: { destination: "me@nas.lan" }, state: "reconnecting", error: "ssh: connect to host nas.lan port 22: Connection refused" }),
  machine({ id: "to-b", kind: "ssh", name: "To B", target: { destination: "me@b.lan" }, server_id: B })];
const devicesA = [device({ id: "chrome", label: "Chrome", connection: { route: "lan", rtt_ms: 3, since: iso(now) } })];
const rosterB = [machine({ id: "local", kind: "local", name: "B", server_id: B })];
const accountPcs = (ids: readonly string[], word: "on" | "off" = "on") => ids.map(server_id => ({ kind: "account" as const, server_id, name: server_id.slice(0, 1).toUpperCase(),
  row: pcRow(word === "on" ? { probe: { kind: "answered", route: "relay", rttMs: 9 } } : { probe: { kind: "offline", reason: "pc", at: now } }) }));
const view = (entries: readonly (readonly [string, PcLinks, boolean])[], connected: readonly string[] = []) =>
  ({ byPc: new Map(entries.map(([id, answer, live]) => [id, pcLinksShown(answer, live, now)])), connectedDevices: new Set(connected) });
function draw(machines: Machine[], devices: PairedDevice[], links: ReturnType<typeof accountPcs>, pcLinksView: ReturnType<typeof view>,
  accountDevices: Parameters<typeof buildOrbitModel>[0]["accountDevices"] = []): OrbitModel {
  return buildOrbitModel({ machines, devices, links, pcLinks: pcLinksView, accountDevices, rowOf: sessionRow, relayStatus: null, watching: false, guest: false, t, now });
}
const facts = (model: OrbitModel) => model.satellites.map(s => [s.id, s.label, s.state, s.status, s.dimmed, s.folded]).sort();

describe("satellites", () => {
  it("draws one PC's own links and browsers the same from any center, and a link to an account PC as a line between nodes", () => {
    const fromA = draw(rosterA, devicesA, accountPcs([B]), view([[B, pcLinks(rosterB, []), true]]));
    const fromB = draw(rosterB, [], accountPcs([A]), view([[A, pcLinks(rosterA, devicesA), true]]));
    expect(facts(fromA)).toEqual(facts(fromB));
    expect(facts(fromA)).toEqual([
      [`${A}:browser:chrome`, "Chrome", "Connected", "ready", false, false],
      [`${A}:link:build`, "Build", "On", "ready", false, false],
      [`${A}:link:nas`, "Nas", "Could not reach this machine", "failed", false, false],
    ]);
    // the PCs themselves are the account's, on both maps; A's SSH PCs are no longer nodes of the ring on A's own map
    expect([fromA.nodes.map(n => n.id), fromB.nodes.map(n => n.id)]).toEqual([[`account:${B}`], [`account:${A}`]]);
    // the link to B: on A's map the host's own line to B (its registration), on B's map a line from A's node to the center
    expect(fromA.ties).toEqual([]);
    expect(fromA.nodes[0]?.hostRoutes).toEqual(["ssh"]);
    expect(fromB.ties).toEqual([{ id: `${A}:${B}:ssh`, from: `account:${A}`, to: "center", route: "ssh" }]);
    // only lines depend on the center: the browser's line is the host's route to it, the SSH PC's is A's own tunnel
    expect(Object.fromEntries(fromA.satellites.map(s => [s.label, s.lines]))).toEqual({ Chrome: [{ from: "center", line: "direct" }], Build: [{ from: "center", line: "ssh" }], Nas: [] });
    expect(Object.fromEntries(fromB.satellites.map(s => [s.label, s.lines]))).toEqual({ Chrome: [], Build: [{ from: `account:${A}`, line: "ssh" }], Nas: [] });
    // a list row to scroll to only where the list draws one: the host's own
    expect(fromA.satellites.map(s => s.targetKind).sort()).toEqual(["device", "machine", "machine"]);
    expect(fromB.satellites.map(s => s.targetKind)).toEqual([null, null, null]);
  });

  it("dims an Off or unanswered PC's satellites with when they were last checked, never On", () => {
    const answer = { ...pcLinks(rosterA, devicesA), checked_at: iso(now - 600_000) };
    const model = draw(rosterB, [], accountPcs([A], "off"), view([[A, answer, false]]));
    expect(model.satellites.map(s => [s.label, s.state, s.status, s.dimmed, s.lines])).toEqual([
      ["Build", "Unknown", null, true, []], ["Nas", "Unknown", null, true, []], ["Chrome", "Last seen 1 h ago", null, true, []],
    ]);
    expect(new Set(model.satellites.map(s => s.subtitle))).toEqual(new Set([expect.stringMatching(/^Last checked /)]));
    expect(model.ties).toEqual([]);
  });

  it("folds more than three satellites, and a browser not seen for 30 days, into +N", () => {
    const links = Array.from({ length: 4 }, (_, i) => ({ id: `ssh-${i}`, name: `SSH ${i}`, kind: "ssh" as const, state: "connected" as const }));
    const browsers = [{ id: "new", label: "New", connected: false, last_seen_at: iso(now - 86_400_000) },
      { id: "old", label: "Old", connected: false, last_seen_at: iso(now - 31 * 86_400_000) }];
    const model = draw(rosterB, [], accountPcs([A]), view([[A, { v: 1, checked_at: iso(now), links, browsers, devices: [] }, true]]));
    expect(model.satellites.filter(s => s.folded).map(s => s.label)).toEqual(["Old"]);
    const collapsed = satelliteFold(model.satellites, false), open = satelliteFold(model.satellites, true);
    expect([collapsed.shown.map(s => s.label), collapsed.more]).toEqual([["SSH 0", "SSH 1", "SSH 2"], 3]);
    expect([open.shown.length, open.more]).toEqual([6, 0]);
    const two = satelliteFold(model.satellites.filter(s => s.label !== "SSH 3" && s.label !== "SSH 2" && s.label !== "SSH 1"), false);
    expect([two.shown.map(s => s.label), two.more]).toEqual([["SSH 0", "New"], 1]);

    for (const [width, height] of [[960, 480], [390, 320]] as const) {
      const layout = layoutOrbit(model.nodes, width, height, { compact: width < 460 });
      const placed = placeSatellites(layout, model, new Set());
      expect([placed.satellites.length, placed.chips.map(c => c.more)]).toEqual([3, [3]]);
      for (const at of [...placed.satellites, ...placed.chips]) {
        expect(at.x).toBeGreaterThan(0);
        expect(at.x).toBeLessThan(width);
        expect(at.y).toBeGreaterThan(0);
        expect(at.y).toBeLessThan(height);
      }
      expect(new Set([...placed.satellites, ...placed.chips].map(at => `${at.x},${at.y}`)).size).toBe(4);
      expect(placeSatellites(layout, model, new Set([`account:${A}`])).satellites).toHaveLength(6);
    }
  });

  it("draws one machine two PCs reach as one satellite, with a line from each PC that has it connected, by server ID only", () => {
    const N = "e".repeat(32);
    const link = (id: string, state: "connected" | "reconnecting", server_id?: string) =>
      ({ id, name: "Nas", kind: "ssh" as const, state, ...(server_id === undefined ? {} : { server_id }) });
    const answer = (links: ReturnType<typeof link>[]): PcLinks => ({ v: 1, checked_at: iso(now), links, browsers: [], devices: [] });
    const shared = draw(rosterB, [], accountPcs([A, C]), view([[A, answer([link("n-a", "reconnecting", N)]), true], [C, answer([link("n-c", "connected", N)]), true]]));
    expect(shared.satellites.map(s => [s.id, s.label, s.state, s.owner, s.lines])).toEqual([
      [`server:${N}`, "Nas", "On", `account:${A}`, [{ from: `account:${C}`, line: "ssh" }]],
    ]);
    // the same machine in this PC's own roster too: still one, and the line from here is this PC's own
    const own = draw([...rosterB, machine({ id: "nas", kind: "ssh", name: "Nas", target: { destination: "me@nas.lan" }, server_id: N })], [], accountPcs([A, C]),
      view([[A, answer([link("n-a", "reconnecting", N)]), true], [C, answer([link("n-c", "connected", N)]), true]]));
    expect(own.satellites.map(s => [s.id, s.lines.map(l => l.from).sort()])).toEqual([[`server:${N}`, ["center", `account:${C}`].sort()]]);
    expect(own.satellites[0]?.targetId).toBe("nas");
    // no server ID: nothing says they are one machine, whatever their names
    const apart = draw(rosterB, [], accountPcs([A, C]), view([[A, answer([link("n-a", "connected")]), true], [C, answer([link("n-c", "connected")]), true]]));
    expect(apart.satellites.map(s => s.id).sort()).toEqual([`${A}:link:n-a`, `${C}:link:n-c`]);
  });

  it("words an account's device the same from any viewer by the account's last-used day, and only a viewer's own device In use now", async () => {
    const service = new FakeAccountService();
    service.opensAll = service.deviceRemoval = true;
    const spki = async () => exportAccountKey((await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])).publicKey);
    const viewers = await Promise.all(["Viewer A", "Viewer B"].map(async label => ({ label, token: service.issueToken("acct", { twoStep: true }), key: await spki() })));
    for (const viewer of viewers) service.registerSessionKey(viewer.token, viewer.key, viewer.label);
    const phone = await spki();
    service.registerDevice("acct", phone, "Phone");
    // the day a PC of the account last saw each, as the account keeps it
    service.reportUsedDay("acct", phone, "2026-12-08");
    service.reportUsedDay("acct", viewers[0]!.key, "2026-12-09");
    service.reportUsedDay("acct", viewers[1]!.key, "2026-12-07");
    const devicesOf = async (token: string) => {
      const store = memoryAccountStore();
      await store.set("session", { service: "https://account.test", account: "acct", provider: "google", access_token: token, refresh_token: "r", expires_at: Date.now() + 3_600_000, sign_in_id: token });
      return (await new AccountService({ store, fetch: service.fetch, lock: memoryLock() }).registeredDevices())!.rows;
    };
    const seen = await Promise.all(viewers.map(async ({ token }, i) => {
      const model = draw(i ? rosterB : rosterA, [], accountPcs([i ? A : B]), view([]), await devicesOf(token));
      return Object.fromEntries(model.nodes.filter(n => n.id.startsWith("account-device:")).map(n => [n.label, [n.state, n.status]]));
    }));
    expect(seen).toEqual([
      { Phone: ["Last used 2026-12-08", null], "Viewer A": ["In use now", "ready"], "Viewer B": ["Last used 2026-12-07", null] },
      { Phone: ["Last used 2026-12-08", null], "Viewer A": ["Last used 2026-12-09", null], "Viewer B": ["In use now", "ready"] },
    ]);
  });

  it("dots an account device only from live answers of PCs that are on, and this device always, and counts the dots", () => {
    const keys = ["viewer", "phone", "tablet"];
    const accountDevices = keys.map((key, i) => ({ key, no: i + 1, label: key, os: null, lastUse: "2026-12-08", current: key === "viewer" }));
    const model = draw(rosterB, [], accountPcs([A, C]), view([], [pcLinksDeviceKey("phone")]), accountDevices);
    expect(model.nodes.filter(n => n.id.startsWith("account-device:")).map(n => [n.label, n.state, n.status])).toEqual([
      ["phone", "Last used 2026-12-08", "ready"], ["tablet", "Last used 2026-12-08", null], ["viewer", "In use now", "ready"],
    ]);
    const inventory = orbitInventory(rosterB, [], accountPcs([A, C]), { accountDevices, read: view([], [pcLinksDeviceKey("phone")]), now });
    const counts = orbitCounts(inventory, sessionRow);
    expect(counts).toEqual({ connected: 2, total: 5, devices: 3, devicesOn: 2 });
    expect(orbitSummary(t, [], counts)).toBe("2 of 2 PCs on · 2 of 3 devices on");
    expect([model.center.connectedCount, model.center.deviceCount, model.center.devicesOnCount]).toEqual([2, 3, 2]);
  });
});
