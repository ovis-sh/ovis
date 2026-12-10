import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { unitHerdrOnly } from "../../../../scripts/test-herdr.ts";
import { bounded, relayConnection, relayDevice, relayFixture, TestClock } from "../../../host/relay/test-helpers.ts";
import type { SuiteNotice } from "../../../../packages/crypto/suite-record.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { openRelayTransport, type RelayTransport } from "../lib/relay/transport.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { installOtherPcs, OtherPcs, otherPcId, type OtherPcTransport } from "../lib/relay/otherPcs.ts";
import { nativeTransport, setTransport } from "../lib/transport.ts";
import { SecurityNotice } from "./SecurityNotice.tsx";

let restoreHerdr: (() => void) | undefined;
beforeAll(() => { restoreHerdr = unitHerdrOnly(); });
afterAll(() => { restoreHerdr?.(); restoreHerdr = undefined; });

let browser: Page;
const cleanups: (() => unknown)[] = [];
beforeEach(() => { browser = openPage(); });
afterEach(async () => {
  // unmounted first: closing the transport tells its listeners the carrier is gone
  await browser.close();
  for (const step of cleanups.splice(0).reverse()) await step();
  setTransport(nativeTransport);
});

const offer = { v: 1 as const, server_id: "0123456789abcdef0123456789abcdef", server_public_key: "", relay: "wss://relay.example" };
const shown = (): string => browser.container.textContent ?? "";
const draw = (pc: string | undefined, machineId = "local"): Promise<void> => browser.render(createElement(SettingsProvider, null, createElement(SecurityNotice, { machineId, pc })));

/** A relay transport whose every carrier reports `notice`, as the channel does after a weaker suite than this device had. */
async function relayWith(notice: SuiteNotice) {
  const app = relayFixture();
  cleanups.push(() => app.close());
  const device = await relayDevice(app);
  const clock = new TestClock();
  const connections: Awaited<ReturnType<typeof relayConnection>>[] = [];
  const transport = await openRelayTransport(offer, {
    clock,
    openChannel: async (_offer, config = {}) => {
      const connection = await relayConnection(app, {});
      connections.push(connection);
      await connection.auth(device);
      const notify = config.onClose ?? (() => {});
      void connection.closed.then(() => notify(new TypeError("Carrier dropped")));
      return {
        carrierOpen: true, mux: connection.mux, role: "drive", connectionId: "ef".repeat(16), sessionId: "ab".repeat(16),
        server: { version: "0.5.16", relayProtocol: 1 },
        device: { server_id: offer.server_id, device_id: device.id, private_key: device.keys.privateKey, public_spki: device.publicKey, label: "Test", server_public_key: "", relay: offer.relay },
        security: { suite: 1, notice },
        close: () => connection.stop(),
      };
    },
  });
  cleanups.push(() => transport.close());
  return { transport, clock, connections };
}

/** Settles once the transport has a carrier up again that is not `before`'s. */
function nextCarrier(transport: RelayTransport, before: RelayTransport["security"]): Promise<void> {
  return bounded(new Promise<void>((resolve) => {
    const stop = transport.onRouteChange(() => { if (transport.security !== undefined && transport.security !== before) { stop(); resolve(); } });
  }));
}

describe("the notice of a weaker security suite", () => {
  it("shows what the relay carrier up now reports, with the PC's name, and comes back with the next carrier after a dismiss", async () => {
    const { transport, clock, connections } = await relayWith("pc_older");
    setTransport(transport);
    await draw("Desk PC");
    expect(shown()).toBe("Security downgraded. Update Ovis on Desk PC.");
    expect(browser.one("[data-security-notice]").getAttribute("data-security-notice")).toBe("pc_older");
    await act(async () => { browser.one<HTMLButtonElement>("button").click(); });
    expect(shown()).toBe("");
    const first = transport.security;
    const back = nextCarrier(transport, first);
    await act(async () => {
      connections[0]!.stop();
      await bounded(connections[0]!.closed);
      clock.advance(60_000);
      await back;
    });
    expect(shown()).toBe("Security downgraded. Update Ovis on Desk PC.");
  });

  it("says the PC turned the stronger suite off, and says nothing without a notice", async () => {
    setTransport({ ...nativeTransport, security: { suite: 1, notice: "pc_suite_off" } });
    await draw("Desk PC");
    expect(shown()).toBe("Security downgraded: Desk PC turned its stronger encryption off.");
    await browser.render(null);
    setTransport({ ...nativeTransport, security: { suite: 1 } });
    await draw("Desk PC");
    expect(shown()).toBe("");
    await browser.render(null);
    setTransport(nativeTransport);
    await draw(undefined);
    expect(shown()).toBe("");
  });
  it("marks a one-time notice as presented once it is drawn, and never while nothing is drawn", async () => {
    let presented = 0;
    const security = { suite: 1, notice: "pc_suite_off" as const, presented: async () => { presented += 1; } };
    setTransport({ ...nativeTransport, security: { suite: 1, presented: async () => { presented += 1; } } });
    await draw("Desk PC");
    expect({ shown: shown(), presented }).toEqual({ shown: "", presented: 0 });
    await browser.render(null);
    setTransport({ ...nativeTransport, security });
    await draw("Desk PC");
    expect({ shown: shown(), presented }).toEqual({ shown: "Security downgraded: Desk PC turned its stronger encryption off.", presented: 1 });
  });

  it("shows the notice of a sidebar PC's session while that PC is selected, not the page's own healthy one, until dismissed", async () => {
    const security = { suite: 1, notice: "pc_older" as const };
    const transport = { route: "relay", security, close: () => {}, fetch: async () => Response.json({}), onRouteChange: () => () => {} } as unknown as OtherPcTransport;
    let opened: Promise<OtherPcTransport> | undefined;
    const pcs = new OtherPcs({
      open: () => (opened = Promise.resolve(transport)), events: () => () => {}, hidden: () => false, onVisibility: () => () => {},
      setTimeout: () => () => {}, storage: null, foldKey: (machineId) => machineId,
    });
    pcs.setCandidates([{ server_id: "pc1", name: "Laptop", relay: "wss://relay.ovis.sh" }]);
    pcs.setInUse(otherPcId("pc1"));
    // the list's own handler of the open is registered on its promise first: awaiting it after runs after that handler
    await opened;
    installOtherPcs(pcs);
    cleanups.push(() => installOtherPcs(null));
    setTransport({ ...nativeTransport, security: { suite: 1 } });
    await draw("Desk PC");
    expect(shown()).toBe("");
    await browser.render(null);
    await draw("Laptop", otherPcId("pc1"));
    expect(shown()).toBe("Security downgraded. Update Ovis on Laptop.");
    await act(async () => { browser.one<HTMLButtonElement>("button").click(); });
    expect(shown()).toBe("");
  });
});
