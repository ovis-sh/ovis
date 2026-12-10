import { afterAll, afterEach, describe, expect, test, mock } from "bun:test";
import * as curves from "@noble/curves/ed25519.js";
import * as hmacModule from "@noble/hashes/hmac.js";
import * as mlKem from "@noble/post-quantum/ml-kem.js";
import * as legacyCrypto from "./vendor/paseo-e2ee/crypto.ts";

// Copied before mocking: Bun swaps a mocked module's exports in place, so these names would point at the wrappers.
const real = { curves: { ...curves }, hmac: { ...hmacModule }, kem: { ...mlKem }, legacy: { ...legacyCrypto } };
const realX = real.curves.x25519;
const realKem = real.kem.ml_kem768;

// Every secret the handshake code is handed, the same arrays it holds: each must read zero once it is done with them.
const seen = { ephemerals: [] as Uint8Array[], dh: [] as Uint8Array[], kemSecrets: [] as Uint8Array[], kemShared: [] as Uint8Array[],
  legacySecrets: [] as Uint8Array[], legacyShared: [] as Uint8Array[] };
// What a test makes fail: the DH or KEM call itself, or the HKDF call that mixes its output in.
const fail = { keygen: false, encapsulate: false, mixAfterDh: 0, mixAfterKem: false, armed: false };

const x25519 = {
  ...realX,
  utils: { ...realX.utils, randomSecretKey: () => { const key = realX.utils.randomSecretKey(); seen.ephemerals.push(key); return key; } },
  getSharedSecret: (secret: Uint8Array, pub: Uint8Array) => {
    const shared = realX.getSharedSecret(secret, pub);
    seen.dh.push(shared);
    if (fail.mixAfterDh === seen.dh.length) fail.armed = true;
    return shared;
  },
};
await mock.module("@noble/curves/ed25519.js", () => ({ ...real.curves, x25519 }));
await mock.module("@noble/post-quantum/ml-kem.js", () => ({
  ...real.kem,
  ml_kem768: {
    ...realKem,
    keygen: (seed?: Uint8Array) => {
      if (fail.keygen) throw new Error("keygen made to fail");
      const pair = realKem.keygen(seed);
      seen.kemSecrets.push(pair.secretKey);
      return pair;
    },
    encapsulate: (publicKey: Uint8Array, message?: Uint8Array) => {
      if (fail.encapsulate) throw new Error("encapsulation made to fail");
      const out = realKem.encapsulate(publicKey, message);
      seen.kemShared.push(out.sharedSecret);
      if (fail.mixAfterKem) fail.armed = true;
      return out;
    },
    decapsulate: (cipherText: Uint8Array, secretKey: Uint8Array) => {
      const shared = realKem.decapsulate(cipherText, secretKey);
      seen.kemShared.push(shared);
      if (fail.mixAfterKem) fail.armed = true;
      return shared;
    },
  },
}));
const hmac = Object.assign((...args: Parameters<typeof real.hmac.hmac>) => {
  if (fail.armed) { fail.armed = false; throw new Error("HKDF made to fail"); }
  return real.hmac.hmac(...args);
}, real.hmac.hmac);
await mock.module("@noble/hashes/hmac.js", () => ({ ...real.hmac, hmac }));
await mock.module("./vendor/paseo-e2ee/crypto.ts", () => ({
  ...real.legacy,
  generateKeyPair: () => { const pair = real.legacy.generateKeyPair(); seen.legacySecrets.push(pair.secretKey); return pair; },
  deriveSharedKey: (secret: Uint8Array, pub: Uint8Array) => { const key = real.legacy.deriveSharedKey(secret, pub); seen.legacyShared.push(key); return key; },
}));
const { openClientSecureChannel, openDaemonSecureChannel, exportPublicKey } = await import("./vendor/paseo-e2ee/e2ee.ts");
const { SymmetricState } = await import("./vendor/paseo-e2ee/noise/symmetric-state.ts");
type Transport = import("./vendor/paseo-e2ee/e2ee.ts").Transport;
// The test run shares one module registry: put the real modules back for every file that runs after this one.
afterAll(async () => {
  await mock.module("@noble/curves/ed25519.js", () => real.curves);
  await mock.module("@noble/post-quantum/ml-kem.js", () => real.kem);
  await mock.module("@noble/hashes/hmac.js", () => real.hmac);
  await mock.module("./vendor/paseo-e2ee/crypto.ts", () => real.legacy);
});

afterEach(() => {
  for (const list of Object.values(seen)) list.length = 0;
  Object.assign(fail, { keygen: false, encapsulate: false, mixAfterDh: 0, mixAfterKem: false, armed: false });
});

const zero = (bytes: Uint8Array): boolean => bytes.every((byte) => byte === 0);
/** Every secret array the handshake was handed, by kind, that does not read zero. */
const unwiped = (kinds: readonly (keyof typeof seen)[] = ["ephemerals", "dh", "kemSecrets", "kemShared", "legacySecrets", "legacyShared"]) =>
  Object.fromEntries(kinds.map((kind) => [kind, seen[kind].filter((bytes) => !zero(bytes)).length]).filter(([, count]) => count !== 0));

/** The PC's static key pair, made apart from the recorded calls, and a copy to check it is never wiped. */
function pcKeys() {
  const secretKey = new Uint8Array(32).fill(0x33);
  return { keys: { secretKey, publicKey: realX.getPublicKey(secretKey) }, copy: secretKey.slice() };
}

/**
 * Two transports joined in memory; `toClient` may rewrite what the PC sends, `pcSend` replaces the PC's send. A close
 * from either end is heard by both, once, as a socket's is.
 */
function joined(toClient: (data: string | ArrayBuffer) => string | ArrayBuffer = (data) => data, pcSend?: () => never) {
  let closed = false;
  const close = (code = 1000, reason = ""): void => {
    if (closed) return;
    closed = true;
    client.onclose?.(code, reason);
    pc.onclose?.(code, reason);
  };
  const client: Transport = { onmessage: null, onclose: null, onerror: null,
    send: (data) => { pc.onmessage?.({ data, isBinary: typeof data !== "string" }); }, close };
  const pc: Transport = { onmessage: null, onclose: null, onerror: null,
    send: pcSend ?? ((data) => { const sent = toClient(data); client.onmessage?.({ data: sent, isBinary: typeof sent !== "string" }); }), close };
  return { client, pc };
}

const settle = (promise: Promise<unknown>): Promise<unknown> => promise.then(() => undefined, (error: unknown) => error);

/** The client's open, and whether its channel opened or closed. */
async function clientOf(transport: Transport, publicKey: Uint8Array, hybrid = true) {
  const done = Promise.withResolvers<"open" | "closed">();
  const channel = await openClientSecureChannel(transport, { daemonPublicKeyB64: exportPublicKey(publicKey), hybrid,
    events: { onopen: () => done.resolve("open"), onclose: () => done.resolve("closed") } });
  channel.onClose(() => done.resolve("closed"));
  return { channel, ended: done.promise };
}

describe("hybrid handshake secrets are wiped on every path", () => {
  test.each([
    ["the NK message's es mix", { mixAfterDh: 1 }],
    ["the suite 2 KEM key generation", { keygen: true }],
    ["the suite 2 message's es mix", { mixAfterDh: 2 }],
  ] as const)("a throw at %s, while the client builds its offers, leaves no secret", async (_, step) => {
    Object.assign(fail, step);
    const { keys } = pcKeys();
    expect(await settle(clientOf(joined().client, keys.publicKey))).toBeInstanceOf(Error);
    expect(seen.ephemerals.length).toBeGreaterThan(0);
    expect(unwiped()).toEqual({});
  });

  test("a PC that answers suite 1 leaves the client nothing of suite 2, nor the legacy box key, and keeps its static key", async () => {
    const { keys, copy } = pcKeys();
    const { client, pc } = joined();
    const daemon = openDaemonSecureChannel(pc, { daemonKeyPair: keys });
    const { channel, ended } = await clientOf(client, keys.publicKey);
    expect(await ended).toBe("open");
    expect(channel.suite()).toBe(1);
    await daemon;
    expect(seen.kemSecrets).toHaveLength(1);
    expect(seen.legacyShared).toHaveLength(1);
    expect(unwiped(["kemSecrets", "dh", "legacySecrets", "legacyShared"])).toEqual({});
    // all three ephemerals, the client's suite 2 one among them, wiped with the state that was not chosen
    expect(seen.ephemerals).toHaveLength(3);
    expect(seen.ephemerals.filter(zero)).toHaveLength(3);
    expect(keys.secretKey).toEqual(copy);
  });

  test.each([
    ["a ready naming a suite it did not offer", (data: string | ArrayBuffer) => typeof data === "string" ? data.replace('"suite":2', '"suite":3') : data],
    ["a ready whose KEM ciphertext was changed", (data: string | ArrayBuffer) => {
      if (typeof data !== "string") return data;
      const ready = JSON.parse(data) as { ovis: { m2: string } };
      const m2 = Uint8Array.from(Buffer.from(ready.ovis.m2, "base64"));
      m2[40]! ^= 1;
      return JSON.stringify({ ...ready, ovis: { ...ready.ovis, m2: Buffer.from(m2).toString("base64") } });
    }],
  ] as const)("a client refusing %s wipes both handshakes", async (_, edit) => {
    const { keys, copy } = pcKeys();
    const { client, pc } = joined(edit);
    void settle(openDaemonSecureChannel(pc, { daemonKeyPair: keys, hybrid: true }));
    const { ended } = await clientOf(client, keys.publicKey);
    expect(await ended).toBe("closed");
    expect(unwiped(["kemSecrets", "legacySecrets", "legacyShared", "dh"])).toEqual({});
    expect(seen.ephemerals.slice(0, 2).every(zero)).toBe(true);
    expect(keys.secretKey).toEqual(copy);
  });

  test("a client closed before any ready wipes both handshakes", async () => {
    const { keys } = pcKeys();
    const { channel } = await clientOf({ onmessage: null, onclose: null, onerror: null, send: () => {}, close: () => {} }, keys.publicKey);
    channel.close();
    expect(seen.ephemerals).toHaveLength(2);
    expect(unwiped()).toEqual({});
  });

  test("the PC wipes the KEM output when mixing it in throws, and keeps its static key", async () => {
    const { keys, copy } = pcKeys();
    // the PC encapsulates before the client decapsulates anything: the armed failure is the PC's mix
    fail.mixAfterKem = true;
    const { client, pc } = joined();
    const daemon = settle(openDaemonSecureChannel(pc, { daemonKeyPair: keys, hybrid: true }));
    await clientOf(client, keys.publicKey);
    expect(await daemon).toBeInstanceOf(Error);
    expect(seen.kemShared).toHaveLength(1);
    expect(unwiped(["kemShared", "dh"])).toEqual({});
    expect(zero(seen.ephemerals[2]!)).toBe(true);
    expect(keys.secretKey).toEqual(copy);
  });

  test("the client wipes the KEM output and its KEM secret when mixing the output in throws", async () => {
    const { keys } = pcKeys();
    const { client, pc } = joined((data) => { fail.mixAfterKem = true; return data; });
    void settle(openDaemonSecureChannel(pc, { daemonKeyPair: keys, hybrid: true }));
    const { ended } = await clientOf(client, keys.publicKey);
    expect(await ended).toBe("closed");
    expect(seen.kemShared.length).toBeGreaterThanOrEqual(1);
    expect(unwiped(["kemShared", "kemSecrets"])).toEqual({});
  });

  test("a PC whose classical ready cannot be sent wipes its handshake and keeps its static key", async () => {
    const { keys, copy } = pcKeys();
    const { client, pc } = joined(undefined, () => { throw new Error("carrier gone"); });
    const daemon = settle(openDaemonSecureChannel(pc, { daemonKeyPair: keys }));
    await clientOf(client, keys.publicKey, false);
    expect(await daemon).toBeInstanceOf(Error);
    // the client's ephemeral and the PC's: the PC's is wiped although no keys were split
    expect(seen.ephemerals).toHaveLength(2);
    expect(zero(seen.ephemerals[1]!)).toBe(true);
    expect(keys.secretKey).toEqual(copy);
  });

  test("mixKey wipes the chaining key it replaces", () => {
    const state = new SymmetricState("Noise_NK_25519_ChaChaPoly_SHA256");
    const before = (state as unknown as { ck: Uint8Array }).ck;
    state.mixKey(new Uint8Array(32).fill(7));
    expect(zero(before)).toBe(true);
    expect(zero((state as unknown as { ck: Uint8Array }).ck)).toBe(false);
  });
});
