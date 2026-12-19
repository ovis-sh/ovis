import { expect, it } from "bun:test";
import { openRelayChannel, openRelayChannelWithFallback, orderDirectRoutes, RelayPcOfflineError, RelayUnreachableError, type RelayChannel, type RelayChannelOptions } from "./relay-channel.ts";
import { exportPublicKey, generateKeyPair, importPublicKey, openDaemonSecureChannel } from "./relay-e2ee.ts";
import { deriveServerId } from "../crypto/relay-server-proof.ts";
import { GLOBAL_RELAY, SEOUL_RELAY } from "../protocol/relay-regions.ts";
import { getDevice } from "./relay-device.ts";
import type { RelayDevice } from "./relay-device.ts";
import { decodeFrame, FrameType } from "./relay-mux.ts";
import type { RelayOffer } from "./relay-offer.ts";
import { memoryDeviceStore, relayCarrier, within } from "./relay-carrier.test-helpers.ts";

const lan = "ws://192.168.1.20:7319";
const lan2 = "ws://10.0.0.5:7319";
const tailnet = "ws://100.101.102.103:7319";

it.each([
  ["same-network addresses before Tailscale ones, whatever order the PC named them in", [tailnet, lan, lan2], undefined, [lan, lan2, tailnet]],
  ["the carrier that worked last first among its kind", [lan, lan2, tailnet], lan2, [lan2, lan, tailnet]],
  ["a Tailscale carrier that worked last still after the same network's", [lan, tailnet], tailnet, [lan, tailnet]],
] as const)("orders direct routes: %s", (_name, carriers, worked, expected) => {
  expect(orderDirectRoutes(carriers, worked)).toEqual([...expected]);
});

it("falls back from a regional relay to the global relay once on unreachable or PC offline, and never trades a global or self-hosted relay", async () => {
  const key = generateKeyPair().publicKey;
  const server_public_key = exportPublicKey(key);
  const server_id = deriveServerId(importPublicKey(server_public_key));
  const fakeChannel = { close() {} } as unknown as RelayChannel;

  // Regional -> Global fallback on RelayPcOfflineError
  const triedRegional: string[] = [];
  const leaveChecks: boolean[] = [];
  const regionalOpened = await openRelayChannelWithFallback<Pick<RelayChannelOptions, "carrier" | "leavePcOffline">>(
    { v: 1, server_id, server_public_key, relay: SEOUL_RELAY },
    {},
    async (offer, options) => {
      const target = options.carrier ?? offer.relay;
      triedRegional.push(target);
      leaveChecks.push(options.leavePcOffline?.() ?? false);
      if (target === SEOUL_RELAY) throw new RelayPcOfflineError();
      return fakeChannel;
    },
  );
  expect(triedRegional).toEqual([SEOUL_RELAY, GLOBAL_RELAY]);
  expect(leaveChecks).toEqual([true, false]);
  expect(regionalOpened).toEqual({ channel: fakeChannel, relay: GLOBAL_RELAY, candidates: [SEOUL_RELAY, GLOBAL_RELAY], missed: SEOUL_RELAY });

  // Regional -> Global fallback on RelayUnreachableError
  const triedUnreachable: string[] = [];
  const unreachableOpened = await openRelayChannelWithFallback<Pick<RelayChannelOptions, "carrier" | "leavePcOffline">>(
    { v: 1, server_id, server_public_key, relay: SEOUL_RELAY },
    {},
    async (offer, options) => {
      const target = options.carrier ?? offer.relay;
      triedUnreachable.push(target);
      if (target === SEOUL_RELAY) throw new RelayUnreachableError(1006);
      return fakeChannel;
    },
  );
  expect(triedUnreachable).toEqual([SEOUL_RELAY, GLOBAL_RELAY]);
  expect(unreachableOpened.relay).toBe(GLOBAL_RELAY);
  expect(unreachableOpened.missed).toBe(SEOUL_RELAY);

  // Global relay has no fallback
  const triedGlobal: string[] = [];
  await expect(openRelayChannelWithFallback<Pick<RelayChannelOptions, "carrier" | "leavePcOffline">>(
    { v: 1, server_id, server_public_key, relay: GLOBAL_RELAY },
    {},
    async (offer, options) => {
      triedGlobal.push(options.carrier ?? offer.relay);
      throw new RelayPcOfflineError();
    },
  )).rejects.toThrow(RelayPcOfflineError);
  expect(triedGlobal).toEqual([GLOBAL_RELAY]);

  // Self-hosted relay has no fallback
  const triedSelf: string[] = [];
  await expect(openRelayChannelWithFallback<Pick<RelayChannelOptions, "carrier" | "leavePcOffline">>(
    { v: 1, server_id, server_public_key, relay: "wss://self-hosted.example" },
    {},
    async (offer, options) => {
      triedSelf.push(options.carrier ?? offer.relay);
      throw new RelayUnreachableError(1006);
    },
  )).rejects.toThrow(RelayUnreachableError);
  expect(triedSelf).toEqual(["wss://self-hosted.example"]);
});

// relay-mux.ts refuses a HELLO with more than 16 feature names, or one requiring a feature it does not offer:
// no set of options may make this client send either, or refuse its own HELLO
it("offers at most 16 features in HELLO with every combination of options", async () => {
  const keys = generateKeyPair();
  const base: RelayOffer = { v: 1, server_id: "cd".repeat(16), server_public_key: exportPublicKey(keys.publicKey), relay: "wss://relay.example" };
  const paired: RelayDevice = { ...await getDevice(base, memoryDeviceStore()), device_id: "ab".repeat(8) };
  const options = ["code", "paired", "accountOpensAll", "resumable", "offerDirect", "offerTailnet"] as const;
  const wrong: string[] = [];
  for (let set = 0; set < 1 << options.length; set++) {
    const on = (option: typeof options[number]): boolean => (set & 1 << options.indexOf(option)) !== 0;
    const named = options.filter(on).join(", ") || "no option";
    const store = memoryDeviceStore();
    if (on("paired")) await store.update(base.server_id, () => paired);
    const carrier = relayCarrier();
    const hello = Promise.withResolvers<readonly string[]>();
    void openDaemonSecureChannel(carrier.pc, { daemonKeyPair: keys, events: { onmessage: (data) => {
      if (typeof data === "string") return;
      try {
        const frame = decodeFrame(new Uint8Array(data));
        if (frame.type === FrameType.HELLO) hello.resolve(frame.payload.features);
      } catch (error) { hello.reject(error); }
    } } }).catch(() => {});
    const opening = openRelayChannel(on("code") ? { ...base, code: "123456" } : base, {
      store, socket: () => carrier.socket,
      accountOpensAll: on("accountOpensAll"), resumable: on("resumable"),
      offerDirect: on("offerDirect"), offerTailnet: on("offerTailnet"),
    });
    const ended = opening.then(() => { throw new Error(`Opened with ${named} and no PC behind the carrier`); }, (error: unknown) => error);
    let sent: readonly string[] | undefined;
    let end: unknown;
    try {
      const first = await within(Promise.race([hello.promise, ended.then((error) => ({ error }))]), `HELLO with ${named}`);
      if (Array.isArray(first)) sent = first;
    } finally {
      carrier.close();
      end = await within(ended, `the channel's end with ${named}`);
    }
    if (sent === undefined) wrong.push(`${named}: no HELLO, ended with ${String(end)}`);
    else if (sent.length > 16) wrong.push(`${named}: ${sent.length} features`);
  }
  expect(wrong).toEqual([]);
}, 30_000);
