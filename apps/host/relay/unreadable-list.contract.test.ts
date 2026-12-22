/**
 * A PC that cannot tell who its devices are, and a phone nobody removed. The page deletes its key for good on
 * `auth_failed` and `auth_revoked` (forgetsDevice in apps/web/src/lib/relay/shellState.ts), so neither may be the
 * answer. Nobody gets in meanwhile.
 */
import { afterEach, expect, it, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBunRelay } from "../../relay/bun.ts";
import { failureOf, forgetsDevice } from "../../web/src/lib/relay/shellState.ts";
import { openRelayTransport } from "../../web/src/lib/relay/transport.ts";
import { MuxProtocolError } from "../../../packages/mux/relay-mux.ts";
import type { RelayDevice, RelayDeviceStore } from "../../../packages/mux/relay-device.ts";
import { decodeOffer } from "../../../packages/mux/relay-offer.ts";
import { createListedPc } from "../account/listed-pc.test-helpers.ts";
import { createServer } from "../index.ts";
import { privateStateFs } from "../platform/private-state.ts";
import type { DeviceStore } from "../services/access/devices.ts";
import { RelayService } from "./service.ts";
import { bounded, deferred, relayConnection, relayDevice, relayFixture } from "./test-helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

class Store implements RelayDeviceStore {
  private readonly rows = new Map<string, RelayDevice>();
  async get(id: string) { return this.rows.get(id); }
  async update(id: string, change: (current: RelayDevice | undefined) => RelayDevice) { const next = change(this.rows.get(id)); this.rows.set(id, next); return next; }
  async list() { return [...this.rows.values()]; }
  async remove(id: string) { this.rows.delete(id); }
}

type Pc = ReturnType<typeof relayFixture>;
type Phone = Awaited<ReturnType<typeof relayDevice>>;

function pcWithStep2(): Pc {
  const pc = relayFixture(false, { accountOpensAll: true });
  cleanup.push(() => pc.close());
  return pc;
}

/** The store as a PC that fails closed has it, until the returned call. */
function failClosed(devices: DeviceStore): () => void {
  Object.defineProperty(devices, "failsClosed", { configurable: true, get: () => true });
  return () => { Reflect.deleteProperty(devices, "failsClosed"); };
}

async function signIn(pc: Pc, phone: Phone): Promise<string> {
  const link = await relayConnection(pc);
  return await link.auth(phone).then(() => "admitted", () => bounded(link.serverError));
}

it("a PC that cannot read devices.json does not tell a paired phone that it was removed, and lets it in again once the file is back", async () => {
  const relay = startBunRelay({ port: 0 });
  cleanup.push(() => relay.stop());
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-unreadable-"));
  cleanup.push(() => rmSync(stateDir, { recursive: true, force: true }));
  const local = (url: string) => { const target = new URL(url); return `ws://127.0.0.1:${relay.port}${target.pathname}${target.search}`; };
  const start = async () => {
    const synced = deferred<void>();
    const service = new RelayService({
      stateDir, relay: `wss://127.0.0.1:${relay.port}`,
      connect: (url) => {
        const socket = new WebSocket(local(url));
        socket.addEventListener("message", (event) => { if (typeof event.data === "string" && JSON.parse(event.data).type === "sync") synced.resolve(); });
        return socket;
      },
    });
    const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "", tailscaleOwner: null, sidecar: false, relay: service, accountOpensAll: false });
    let ended = false;
    const stop = async () => { if (ended) return; ended = true; await service.shutdown(); await app.stop(); };
    cleanup.push(stop);
    const base = `http://127.0.0.1:${app.port}`;
    const post = (path: string) => fetch(`${base}/api/relay${path}`, { method: "POST", headers: { origin: base, "x-herdr-update": "1" } });
    return { app, synced: synced.promise, post, stop };
  };
  const store = new Store();
  const open = (offer: NonNullable<ReturnType<typeof decodeOffer>>) => bounded(openRelayTransport(offer, { store, label: "phone", socket: (url) => new WebSocket(local(url)) as never }));

  let pc = await start();
  expect((await pc.post("/start")).status).toBe(200);
  await bounded(pc.synced);
  const offer = decodeOffer(((await (await pc.post("/offer")).json()) as { url: string }).url)!;
  (await open(offer)).close();
  const { code: _, ...saved } = offer;
  (await open(saved)).close();
  await pc.stop();

  const registry = join(stateDir, "devices.json");
  const intact = readFileSync(registry, "utf8");
  writeFileSync(registry, "not JSON", { mode: 0o600 });
  pc = await start();
  await bounded(pc.synced);
  expect(pc.app.context.services.devices.error).not.toBeNull();
  const refused = await open(saved).then((transport) => { transport.close(); return null; }, (error: unknown) => error);
  expect(refused).toBeInstanceOf(MuxProtocolError);
  const failure = failureOf(refused, { code: false, paired: true });
  expect({ failure, forgets: forgetsDevice(failure) }).toEqual({ failure: "pc-offline", forgets: false });
  expect(readFileSync(registry, "utf8")).toBe("not JSON");
  await pc.stop();

  writeFileSync(registry, intact, { mode: 0o600 });
  pc = await start();
  await bounded(pc.synced);
  (await open(saved)).close();
});

it("a removal the disk did not take: the other phones are kept out without a word against their keys, live or signing in", async () => {
  const { fixture: pc, member } = await createListedPc((close) => cleanup.push(close));
  const { devices } = pc.app.context.services;
  const phone = await relayDevice(pc);
  const live = await relayConnection(pc);
  await live.auth(phone);
  const fault = (() => {
    const rename = privateStateFs.renameSync;
    return spyOn(privateStateFs, "renameSync").mockImplementation((from, to) => {
      if (String(to).endsWith("account-tombstones.json")) throw new Error("disk full");
      rename(from, to);
    });
  })();
  try { expect(() => devices.revoke(member.id)).toThrow("disk full"); } finally { fault.mockRestore(); }
  expect(devices.failsClosed).toBe(true);

  const request = live.open("/api/health");
  const answer = request.response.then(() => "answered", () => "refused");
  expect(await bounded(live.serverError)).toBe("internal_error");
  expect(await answer).toBe("refused");
  expect(await signIn(pc, phone)).toBe("internal_error");

  devices.revoke(member.id);
  expect(devices.failsClosed).toBe(false);
  expect(await signIn(pc, phone)).toBe("admitted");
  expect(await signIn(pc, member)).toBe("auth_failed");
});

it("every id hears the same while the PC fails closed, so the answer tells nobody which ids have a row", async () => {
  const pc = pcWithStep2();
  const phone = await relayDevice(pc);
  const stranger = { ...await relayDevice(pc), id: "0000000000000000" };
  failClosed(pc.app.context.services.devices);
  expect([await signIn(pc, phone), await signIn(pc, stranger), await signIn(pc, { ...stranger, id: phone.id })]).toEqual(["internal_error", "internal_error", "internal_error"]);
});

it("a PC that can tell again before the sign-in ends still says nothing against the key it did not look up", async () => {
  const pc = pcWithStep2();
  const { devices } = pc.app.context.services;
  const phone = await relayDevice(pc);
  const opens = failClosed(devices);
  const asAccountRow = devices.matchAccountRelay.bind(devices);
  using _ = spyOn(devices, "matchAccountRelay").mockImplementation((...args) => { opens(); return asAccountRow(...args); });
  expect(await signIn(pc, phone)).toBe("internal_error");
  expect(devices.failsClosed).toBe(false);
  expect(await signIn(pc, phone)).toBe("admitted");
});

it("a PC that fails closed between the proof and AUTH_OK ends the sign-in without a word against the key", async () => {
  const pc = pcWithStep2();
  const { devices } = pc.app.context.services;
  const phone = await relayDevice(pc);
  const row = devices.sessionRow.bind(devices);
  let looks = 0;
  using _ = spyOn(devices, "sessionRow").mockImplementation((id) => {
    const found = row(id);
    if (++looks === 1) failClosed(devices);
    return found;
  });
  expect(await signIn(pc, phone)).toBe("internal_error");
});

it("a PC that fails closed while it asks whether its account still lists it says nothing against the key", async () => {
  const { fixture: pc, device, serverId } = await createListedPc((close) => cleanup.push(close));
  const { devices, accountMailbox } = pc.app.context.services;
  using _ = spyOn(accountMailbox, "confirmsListing").mockImplementation(async () => { failClosed(devices); return "confirmed"; });
  const link = await relayConnection(pc, { serverId });
  expect(await link.auth(device).then(() => "admitted", () => bounded(link.serverError))).toBe("internal_error");
});
