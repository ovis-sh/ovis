import { afterAll, afterEach, beforeAll, expect, it } from "bun:test";
import { join } from "node:path";
import { RELAY_COMPAT_TAGS, tagTree } from "../../scripts/tag-tree.ts";
import { unitHerdrOnly } from "../../scripts/test-herdr.ts";
import { memoryDeviceStore, pingOverWs, relayCarrier, relayPc } from "./relay-carrier.test-helpers.ts";
import { openRelayChannel } from "./relay-channel.ts";
import type { SecureChannel } from "./relay-e2ee.ts";
import type { RelayOffer } from "./relay-offer.ts";

/** What these tests use of a tag's PC: its own relay test helpers, its relay session and its end of the Noise channel. */
interface TagServices {
  readonly devices: { startPairing(): { readonly code: string } };
  readonly core: { readonly socketHandlers: unknown };
}
interface TagHelpers {
  bounded<T>(promise: Promise<T>, milliseconds?: number, what?: string): Promise<T>;
  relayFixture(): { readonly app: { readonly port: number; readonly context: { readonly services: TagServices } }; close(): void | Promise<void> };
}
interface TagSession {
  readonly RelaySession: new (options: {
    channel: SecureChannel; services: TagServices; port: number; serverId: string; serverVersion: string; minSupportedClient: string;
    routingOverhead: number; maxWireMessageBytes: number; websocket: unknown;
  }) => { receive(data: string | ArrayBuffer): void };
}
type TagE2ee = Pick<typeof import("./relay-e2ee.ts"), "exportPublicKey" | "generateKeyPair" | "openDaemonSecureChannel">;

let restoreHerdr: (() => void) | undefined;
beforeAll(() => { restoreHerdr = unitHerdrOnly(); });
afterAll(() => { restoreHerdr?.(); restoreHerdr = undefined; });

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

for (const tag of RELAY_COMPAT_TAGS) {
  it(`pairs with and signs in to a PC from ${tag} on the classical protected handshake, and echoes on a WS stream`, async () => {
    const tree = await tagTree(tag, ["server/relay/test-helpers.ts"]);
    cleanups.push(() => tree.remove());
    const helpers: TagHelpers = await import(join(tree.root, "server/relay/test-helpers.ts"));
    const { RelaySession }: TagSession = await import(join(tree.root, "server/relay/session.ts"));
    const e2ee: TagE2ee = await import(join(tree.root, "shared/relay-e2ee.ts"));
    const wait = <T>(promise: Promise<T>, what: string): Promise<T> => helpers.bounded(promise, 10_000, `${what}, with a PC from ${tag}`);
    const fixture = helpers.relayFixture();
    cleanups.push(() => fixture.close());
    const services = fixture.app.context.services;
    const keys = e2ee.generateKeyPair();
    const offer: RelayOffer = { v: 1, server_id: "cd".repeat(16), server_public_key: e2ee.exportPublicKey(keys.publicKey), relay: "wss://relay.example" };
    const store = memoryDeviceStore();

    const connect = async (through: RelayOffer) => {
      const carrier = relayCarrier();
      const pc = relayPc((deliver) => e2ee.openDaemonSecureChannel(carrier.pc, { daemonKeyPair: keys, events: { onmessage: deliver } }),
        (channel) => new RelaySession({
          channel, services, port: fixture.app.port, serverId: through.server_id, serverVersion: tag.slice(1), minSupportedClient: "0.4.20",
          routingOverhead: 0, maxWireMessageBytes: 64 * 1024, websocket: services.core.socketHandlers,
        }));
      const channel = await wait(openRelayChannel(through, { store, socket: () => carrier.socket }), "admission");
      cleanups.push(() => channel.close());
      const { channel: secure } = await wait(pc, "the PC's channel");
      // the old PC answered on the classical suite, in protected mode
      expect(carrier.ready).toMatchObject({ type: "e2ee_ready", protected: { v: 1 } });
      expect(carrier.ready).not.toHaveProperty("ovis");
      expect(secure.securityMode()).toBe("protected");
      return channel;
    };

    const paired = await connect({ ...offer, code: services.devices.startPairing().code });
    paired.close();
    const signedIn = await connect(offer);
    expect(signedIn.device.device_id).toBe(paired.device.device_id);
    expect(await pingOverWs(signedIn.mux, wait)).toEqual({ type: "pong", id: 7 });
  }, 60_000);
}
