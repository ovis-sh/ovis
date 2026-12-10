import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { fromBase64Url, toBase64Url } from "../../../packages/crypto/relay-pair-sas.ts";
import { deriveServerId } from "../../../packages/crypto/relay-server-proof.ts";
import { signSuiteRecord, verifySuiteRecord } from "../../../packages/crypto/suite-record.ts";
import type { SuiteRecord } from "../../../packages/crypto/suite-record.ts";
import { OFFER_CHANGED_CLOSE, openRelayChannel, SecurityOfferChangedError } from "../../../packages/mux/relay-channel.ts";
import type { RelaySocket } from "../../../packages/mux/relay-channel.ts";
import type { RelayDevice, RelayDeviceStore } from "../../../packages/mux/relay-device.ts";
import {
  exportPublicKey, generateKeyPair, helloDigest, openClientSecureChannel, openDaemonSecureChannel, PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE,
} from "../../../packages/mux/relay-e2ee.ts";
import type { Transport, TransportMessage } from "../../../packages/mux/relay-e2ee.ts";
import { ACCOUNT_FEATURE, E2EE_REKEY, E2EE_SUITE, FrameType, MuxProtocolError, PAIR_INTENT_PC, PAIR_SAS_FEATURE } from "../../../packages/mux/relay-mux.ts";
import type { MuxFrame } from "../../../packages/mux/relay-mux.ts";
import type { RelayOffer } from "../../../packages/mux/relay-offer.ts";
import { DirectCarrier } from "./direct.ts";
import { loadRelayIdentity } from "./identity.ts";
import { RelaySession } from "./session.ts";
import { signedSuiteRecord } from "./suites.ts";
import { memoryDeviceStore, relayCarrier, relayPc } from "../../../packages/mux/relay-carrier.test-helpers.ts";
import { RELAY_COMPAT_TAGS, tagTree } from "../../../scripts/tag-tree.ts";
import { bounded, deferred, relayConnection, relayDevice, relayFixture, signedBy, TAPPED_RECORD_SEQ, tappedConnection } from "./test-helpers.ts";
import type { TappedPc } from "./test-helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

const connect = (options: Parameters<typeof tappedConnection>[1] = {}) => tappedConnection(cleanup, options);

function warnings(): () => string[] {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  cleanup.push(() => warn.mockRestore());
  return () => warn.mock.calls.map((call) => String(call[0]));
}

const digestOf = (text: string | undefined): string => toBase64Url(sha256(utf8ToBytes(text ?? "")));

describe("E-03 strip check and suite record, real host session and real phone channel", () => {
  it("states the digest of the hello the relay carried, and the phone stores the record over [1] with best 1", async () => {
    const log = warnings();
    const link = await connect();
    const channel = await link.opened();
    expect(channel.server.features).toContain(E2EE_SUITE);
    expect(helloDigest(link.daemon)).toBe(digestOf(link.tap.hello));
    expect(channel.security).toEqual({ suite: 1 });
    expect(link.saved?.suite?.best).toBe(1);
    expect(link.saved?.suite?.record).toEqual(signedBy(link.pc.keys, [1], TAPPED_RECORD_SEQ));
    expect(log()).toEqual([]);
  });

  // (d): the last three leave the JSON equal and change only its bytes
  it.each([
    ["changes key", (text: string) => JSON.stringify({ ...JSON.parse(text), key: exportPublicKey(generateKeyPair().publicKey) })],
    ["reorders two fields", (text: string) => { const { type, key, ...rest } = JSON.parse(text); return JSON.stringify({ key, type, ...rest }); }],
    ["appends a space", (text: string) => `${text} `],
    ["writes one letter of a field name as an escape", (text: string) => text.replace('"type"', '"t\\u0079pe"')],
  ])("refuses a hello the relay %s: SecurityOfferChangedError, a 4012 close, no stream and no store write", async (_, edit) => {
    const link = await connect({ editHello: edit });
    const refusal = await bounded(link.opening.then(() => undefined, (error: unknown) => error), 10_000, "the refused open");
    expect(refusal).toBeInstanceOf(SecurityOfferChangedError);
    expect(await bounded(link.tap.closed, 10_000, "the carrier's close")).toEqual({ by: "phone", code: OFFER_CHANGED_CLOSE });
    // the PC answered the hello it got: the refusal is the phone's, on the PC's own word
    expect(helloDigest(link.daemon)).toBe(digestOf(link.tap.hello));
    expect(link.read.every((type) => type === FrameType.HELLO || type === FrameType.AUTH)).toBe(true);
    expect(link.writes).toBe(0);
  });

  // (i)
  it.each([
    ["a flipped signature bit", (pc: TappedPc) => { const record = signedBy(pc.keys, [1], TAPPED_RECORD_SEQ + 1); const sig = fromBase64Url(record.sig); sig[0]! ^= 1; return { ...record, sig: toBase64Url(sig) }; }, false, "did not verify"],
    ["another key than the stored one", (pc: TappedPc) => signSuiteRecord(generateKeyPair().secretKey, pc.serverId, [1], TAPPED_RECORD_SEQ + 1), true, "other_key"],
    ["the stored seq with other suites", (pc: TappedPc) => signedBy(pc.keys, [2, 1], TAPPED_RECORD_SEQ), true, "same_seq_other_suites"],
    ["a lower seq", (pc: TappedPc) => signedBy(pc.keys, [1], TAPPED_RECORD_SEQ - 1), true, "lower_seq"],
  ] as const)("connects on a record with %s: stored or not, logged, never refused", async (_, record, stored, logged) => {
    const log = warnings();
    let sent: unknown;
    let before: SuiteRecord | undefined;
    const link = await connect({
      record: (pc) => (sent = record(pc)),
      suite: (pc) => ({ best: 1, record: before = signedBy(pc.keys, [1], TAPPED_RECORD_SEQ) }),
    });
    const channel = await link.opened();
    expect(channel.security).toEqual({ suite: 1 });
    expect(link.tap.ended).toBeUndefined();
    expect(link.saved?.suite).toEqual({ best: 1, record: (stored ? sent : before) as SuiteRecord });
    expect(log().filter((line) => line.includes(logged))).toHaveLength(1);
  });

  // (j)
  it("stores no record keyed by a small-order point with an all-zero signature, and connects", async () => {
    const log = warnings();
    const link = await connect({ record: (pc) => ({ v: 1, server_id: pc.serverId, suites: [1], seq: TAPPED_RECORD_SEQ,
      key: toBase64Url(Uint8Array.from([1, ...new Uint8Array(31)])), sig: toBase64Url(new Uint8Array(64)) }) });
    const channel = await link.opened();
    expect(channel.security).toEqual({ suite: 1 });
    expect(link.saved?.suite).toEqual({ best: 1 });
    expect(log().filter((line) => line.includes("did not verify"))).toHaveLength(1);
  });

  // (k): each value differs from the phone's digest, and the shape is judged before the comparison
  it.each([
    ["no hello_sha256", (welcome: Record<string, unknown>) => { const { hello_sha256: _, ...rest } = welcome; return rest; }],
    ["a hello_sha256 of 42 characters", (welcome: Record<string, unknown>) => ({ ...welcome, hello_sha256: String(welcome.hello_sha256).slice(0, 42) })],
    ["a hello_sha256 of 43 characters that does not encode back to itself", (welcome: Record<string, unknown>) => {
      const digest = String(welcome.hello_sha256);
      const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
      return { ...welcome, hello_sha256: digest.slice(0, 42) + alphabet[alphabet.indexOf(digest.at(-1)!) + 1] };
    }],
  ])("fails the open as a protocol error when a PC selects the check with %s: not a changed offer, no 4012", async (_, rewrite) => {
    const link = await connect({ editWelcome: rewrite });
    const refusal = await bounded(link.opening.then(() => undefined, (error: unknown) => error), 10_000, "the refused open");
    expect(refusal).toBeInstanceOf(MuxProtocolError);
    expect(refusal).not.toBeInstanceOf(SecurityOfferChangedError);
    expect((refusal as MuxProtocolError).code).toBe("protocol_error");
    const close = await bounded(link.tap.closed, 10_000, "the carrier's close");
    expect(close.by).toBe("phone");
    expect(close.code).not.toBe(OFFER_CHANGED_CLOSE);
    expect(link.writes).toBe(0);
  });

  it("reads a WELCOME without the check as an older PC: connects on suite 1, names it with a stored best of 2, and keeps best and record", async () => {
    const log = warnings();
    let before: SuiteRecord | undefined;
    const link = await connect({
      editWelcome: ({ hello_sha256: _, suite_record: __, ...welcome }) => ({ ...welcome, features: (welcome.features as string[]).filter((name) => name !== E2EE_SUITE) }),
      suite: (pc) => ({ best: 2, record: before = signedBy(pc.keys, [2, 1], TAPPED_RECORD_SEQ) }),
    });
    const channel = await link.opened();
    expect(channel.server.features).not.toContain(E2EE_SUITE);
    expect(channel.security).toEqual({ suite: 1, notice: "pc_older" });
    expect(link.saved?.suite).toEqual({ best: 2, record: before! });
    expect(log().filter((line) => line.includes("pc_older"))).toHaveLength(1);
  });

  // (m): the invariant that lets a WELCOME without the digest mean an older PC
  it("states the digest in a final WELCOME that selects the check, for every combination of what the PC selects", async () => {
    const offers = [[E2EE_SUITE], [E2EE_SUITE, E2EE_REKEY, ACCOUNT_FEATURE], [E2EE_SUITE, ACCOUNT_FEATURE, PAIR_SAS_FEATURE, PAIR_INTENT_PC]];
    const wrong: string[] = [];
    for (const signInOnly of [false, true]) for (const noSasPairing of [false, true]) for (const windowOpen of [false, true]) for (const features of offers) {
      const named = `signInOnly ${signInOnly}, noSasPairing ${noSasPairing}, window ${windowOpen ? "open" : "closed"}, offer ${features.join(" ")}`;
      const fixture = relayFixture();
      cleanup.push(() => fixture.close());
      const approvals = fixture.app.context.services.relay.approvals;
      if (windowOpen) approvals.openWindow();
      const connection = await relayConnection(fixture, { signInOnly, noSasPairing });
      if (windowOpen) approvals.closeWindow();
      const final = deferred<MuxFrame>();
      connection.onFrame = (frame) => { if (frame.type === FrameType.WELCOME && !frame.payload.provisional) final.resolve(frame); };
      await connection.hello(features);
      const welcome = await bounded(final.promise, 10_000, `the final WELCOME with ${named}`);
      const payload = welcome.type === FrameType.WELCOME ? welcome.payload : undefined;
      if (!payload?.features.includes(E2EE_SUITE) || payload.hello_sha256 !== helloDigest(connection.daemon)
        || helloDigest(connection.daemon) !== helloDigest(connection.channel)) wrong.push(named);
      connection.stop();
    }
    expect(wrong).toEqual([]);
  }, 30_000);
});

/**
 * A client and the PC's end of a Noise handshake, joined in memory, with the client's hello handed to the PC as `deliver`
 * makes it: as byte-backed text, as binary, with its bytes changed. What the PC sends, and the code it closes with, are kept.
 */
async function pcFedHello(deliver: (hello: string) => TransportMessage) {
  const keys = generateKeyPair();
  const sentByPc: (string | ArrayBuffer)[] = [];
  const pcClosed = deferred<number>();
  let hello: string | undefined;
  const client: Transport = {
    onmessage: null, onclose: null, onerror: null,
    send: (data) => {
      const first = hello === undefined && typeof data === "string";
      if (first) hello = data;
      pc.onmessage?.(first ? deliver(data) : { data, isBinary: typeof data !== "string" });
    },
    close: () => {},
  };
  const pc: Transport = {
    onmessage: null, onclose: null, onerror: null,
    send: (data) => { sentByPc.push(data); client.onmessage?.({ data, isBinary: typeof data !== "string" }); },
    close: (code = 1000, reason = "") => { pcClosed.resolve(code); pc.onclose?.(code, reason); },
  };
  const opening = openDaemonSecureChannel(pc, { daemonKeyPair: keys });
  const settled = opening.then(() => undefined, (error: unknown) => error);
  const clientChannel = await openClientSecureChannel(client, { daemonPublicKeyB64: exportPublicKey(keys.publicKey) });
  cleanup.push(() => clientChannel.close());
  return { opening, settled, clientChannel, sentByPc, pcClosed: pcClosed.promise, get hello() { return hello ?? ""; } };
}

const bytesOf = (text: string, before: readonly number[] = []): ArrayBuffer => Uint8Array.from([...before, ...utf8ToBytes(text)]).buffer;

/**
 * A client WebSocket written by hand over TCP, so that a text message can go out in several frames as RFC 6455 allows:
 * the first text it sends, the Noise hello, in `parts` frames, everything else in one. It reads the server's unfragmented
 * frames, answers a ping and a close, and holds what comes before anyone listens.
 */
async function handWrittenSocket(port: number, parts: number) {
  const frames: { readonly fin: boolean; readonly opcode: number; readonly payload: Uint8Array }[] = [];
  const upgraded = deferred<void>();
  const held: (string | ArrayBuffer)[] = [];
  let listener: RelaySocket["onmessage"] = null;
  let state = 0;
  let textSent = false;
  let buffered = new Uint8Array(0);
  let socket: Awaited<ReturnType<typeof Bun.connect>> | undefined;
  const write = (fin: boolean, opcode: number, payload: Uint8Array): void => {
    frames.push({ fin, opcode, payload: payload.slice() });
    const head = payload.length < 126 ? 2 : payload.length < 65_536 ? 4 : 10;
    const frame = new Uint8Array(head + 4 + payload.length);
    const view = new DataView(frame.buffer);
    frame[0] = (fin ? 0x80 : 0) | opcode;
    if (head === 2) frame[1] = 0x80 | payload.length;
    else if (head === 4) { frame[1] = 0x80 | 126; view.setUint16(2, payload.length); }
    else { frame[1] = 0x80 | 127; view.setBigUint64(2, BigInt(payload.length)); }
    const mask = crypto.getRandomValues(new Uint8Array(4));
    frame.set(mask, head);
    for (let at = 0; at < payload.length; at++) frame[head + 4 + at] = payload[at]! ^ mask[at % 4]!;
    socket?.write(frame);
  };
  const closed = (code: number): void => {
    if (state === 3) return;
    state = 3;
    relay.onclose?.(new CloseEvent("close", { code }));
  };
  const deliver = (data: string | ArrayBuffer): void => {
    if (listener) listener(new MessageEvent("message", { data }));
    else held.push(data);
  };
  const read = (): void => {
    if (state === 0) {
      const text = new TextDecoder("latin1").decode(buffered);
      const end = text.indexOf("\r\n\r\n");
      if (end < 0) return;
      if (!text.startsWith("HTTP/1.1 101")) { upgraded.reject(new Error(text.slice(0, text.indexOf("\r\n")))); return; }
      state = 1;
      buffered = buffered.slice(end + 4);
      upgraded.resolve();
    }
    for (;;) {
      if (buffered.length < 2) return;
      const view = new DataView(buffered.buffer, buffered.byteOffset, buffered.byteLength);
      const opcode = buffered[0]! & 0x0f;
      let length = buffered[1]! & 0x7f;
      let at = 2;
      if (length === 126) { if (buffered.length < 4) return; length = view.getUint16(2); at = 4; }
      else if (length === 127) { if (buffered.length < 10) return; length = Number(view.getBigUint64(2)); at = 10; }
      if (buffered.length < at + length) return;
      const payload = buffered.slice(at, at + length);
      buffered = buffered.slice(at + length);
      if (opcode === 1) deliver(new TextDecoder().decode(payload));
      else if (opcode === 2) deliver(payload.buffer);
      else if (opcode === 9) write(true, 10, payload);
      else if (opcode === 8) {
        const code = payload.length >= 2 ? new DataView(payload.buffer).getUint16(0) : 1005;
        if (state === 1) write(true, 8, payload.slice(0, 2));
        closed(code);
        socket?.end();
      }
    }
  };
  const relay: RelaySocket = {
    binaryType: "arraybuffer",
    get readyState() { return state; },
    send: (data) => {
      const payload = typeof data === "string" ? utf8ToBytes(data) : new Uint8Array(data);
      if (typeof data !== "string" || textSent) { write(true, typeof data === "string" ? 1 : 2, payload); return; }
      textSent = true;
      const size = Math.ceil(payload.length / parts);
      for (let part = 0; part < parts; part++) write(part === parts - 1, part === 0 ? 1 : 0, payload.subarray(part * size, (part + 1) * size));
    },
    close: (code = 1000) => {
      if (state !== 1) return;
      state = 2;
      const body = new Uint8Array(2);
      new DataView(body.buffer).setUint16(0, code);
      write(true, 8, body);
    },
    get onmessage() { return listener; },
    set onmessage(handler) {
      listener = handler;
      for (const data of held.splice(0)) handler?.(new MessageEvent("message", { data }));
    },
    onclose: null,
    onerror: null,
  };
  const key = toBase64Url(crypto.getRandomValues(new Uint8Array(16))).replace(/-/g, "+").replace(/_/g, "/") + "==";
  socket = await Bun.connect({ hostname: "127.0.0.1", port, socket: {
    open: (opened) => { opened.write(`GET /v1/ws?v=1 HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${key}\r\n\r\n`); },
    data: (_socket, chunk) => {
      const next = new Uint8Array(buffered.length + chunk.byteLength);
      next.set(buffered);
      next.set(chunk, buffered.length);
      buffered = next;
      read();
    },
    close: () => closed(1006),
    error: () => closed(1006),
  } });
  const opened = socket;
  cleanup.push(() => opened.end());
  await bounded(upgraded.promise, 10_000, "the direct carrier's switch to WebSocket");
  return { socket: relay, frames };
}

describe("E-03 the bytes that are hashed", () => {
  it("hashes the whole text message when the hello comes to the direct endpoint in three frames, and connects", async () => {
    const fixture = relayFixture();
    const identity = loadRelayIdentity(fixture.stateDir);
    const direct = new DirectCarrier({ identity, services: fixture.app.context.services, port: fixture.app.port,
      addresses: () => ["127.0.0.1"], preferredPort: 0, peerAllowed: () => true, suites: () => [2, 1], suiteRecord: (suites) => signedSuiteRecord(fixture.stateDir, identity, suites) });
    await direct.start();
    cleanup.push(() => fixture.close(), () => direct.stop());
    const device = await relayDevice(fixture);
    const offer: RelayOffer = { v: 1, server_id: identity.server_id, server_public_key: identity.public_key, relay: "wss://relay.ovis.example" };
    let saved: RelayDevice | undefined = { server_id: offer.server_id, device_id: device.id, private_key: device.keys.privateKey,
      public_spki: device.publicKey, label: "Phone", server_public_key: offer.server_public_key, relay: offer.relay };
    const store: RelayDeviceStore = {
      get: async () => saved, update: async (_id, change) => (saved = change(saved)),
      list: async () => saved ? [saved] : [], remove: async () => { saved = undefined; },
    };
    const raw = await handWrittenSocket(direct.port!, 3);
    const channel = await bounded(openRelayChannel(offer, { store, socket: () => raw.socket }), 10_000, "the phone's channel over the direct carrier");
    cleanup.push(() => channel.close());
    const hello = raw.frames.slice(0, 3);
    expect(hello.map(({ fin, opcode }) => [fin, opcode])).toEqual([[false, 1], [false, 0], [true, 0]]);
    expect(JSON.parse(new TextDecoder().decode(Uint8Array.from(hello.flatMap(({ payload }) => [...payload]))))).toMatchObject({ type: "e2ee_hello" });
    // the PC selected the check, and the phone found its own digest in it: what the PC hashed is the whole message
    expect(channel.server.features).toContain(E2EE_SUITE);
    expect(channel.security).toEqual({ suite: 2 });
    expect(saved?.suite?.record !== undefined && verifySuiteRecord(saved.suite.record, identity.server_id)).toBe(true);
  });

  it("hashes a hello handed to the PC as byte-backed text as it hashes the same hello as a string", async () => {
    const fed = await pcFedHello((hello) => ({ data: bytesOf(hello), isBinary: false }));
    const daemon = await bounded(fed.opening, 10_000, "the PC's protected channel");
    expect(helloDigest(daemon)).toBe(digestOf(fed.hello));
    expect(helloDigest(daemon)).toBe(helloDigest(fed.clientChannel));
  });

  it.each([
    ["behind a byte order mark", (hello: string) => bytesOf(hello, [0xef, 0xbb, 0xbf])],
    ["with one byte that is not UTF-8", (hello: string) => { const bytes = new Uint8Array(bytesOf(hello)); bytes[9] = 0xff; return bytes.buffer; }],
  ])("refuses a byte-backed hello %s as broken: no ready", async (_, bytes) => {
    const fed = await pcFedHello((hello) => ({ data: bytes(hello), isBinary: false }));
    expect(await bounded(fed.pcClosed, 10_000, "the PC's close")).toBe(PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE);
    expect(await bounded(fed.settled, 10_000, "the PC's refused handshake")).toBeInstanceOf(Error);
    expect(fed.sentByPc).toEqual([]);
  });

  it("refuses the hello's bytes as a binary message: no ready", async () => {
    const fed = await pcFedHello((hello) => ({ data: bytesOf(hello), isBinary: true }));
    expect(await bounded(fed.settled, 10_000, "the PC's refused handshake")).toBeInstanceOf(Error);
    expect(fed.sentByPc).toEqual([]);
  });
});

/** The hello without its suite 2 offer, as a relay that strips it would pass it on. */
const stripOvis = (text: string): string => { const { ovis: _, ...rest } = JSON.parse(text) as Record<string, unknown>; return JSON.stringify(rest); };
const envelope = (text: string | undefined): Record<string, unknown> => JSON.parse(text ?? "null") as Record<string, unknown>;

describe("E-03 with suite 2 on the wire", () => {
  // (a)
  it("runs suite 2 on first contact, states the digest of the hello the relay carried, and stores best 2 and the record", async () => {
    const log = warnings();
    const link = await connect({ pcSuites: [2, 1] });
    const channel = await link.opened();
    expect(envelope(link.tap.hello)).toHaveProperty("ovis.suites", [2, 1]);
    expect(envelope(link.tap.ready)).toHaveProperty("ovis.suite", 2);
    expect(channel.security).toEqual({ suite: 2 });
    expect(helloDigest(link.daemon)).toBe(digestOf(link.tap.hello));
    expect(link.saved?.suite).toEqual({ best: 2, record: signedBy(link.pc.keys, [2, 1], TAPPED_RECORD_SEQ) });
    expect(log()).toEqual([]);
  });

  // (b)
  it.each([
    ["nothing stored of its suites", undefined],
    ["best 2 and its record over [2, 1] stored", (pc: TappedPc) => ({ best: 2, record: signedBy(pc.keys, [2, 1], TAPPED_RECORD_SEQ) })],
    ["best 1 stored", () => ({ best: 1 })],
  ] as const)("refuses a hello whose suite 2 offer the relay removed, with %s: a 4012 before any stream, and no store write", async (_, suite) => {
    const link = await connect({ pcSuites: [2, 1], editHello: stripOvis, ...(suite ? { suite } : {}) });
    const refusal = await bounded(link.opening.then(() => undefined, (error: unknown) => error), 10_000, "the refused open");
    expect(refusal).toBeInstanceOf(SecurityOfferChangedError);
    expect(await bounded(link.tap.closed, 10_000, "the carrier's close")).toEqual({ by: "phone", code: OFFER_CHANGED_CLOSE });
    // the PC saw no suite 2 offer, answered classically, and stated the digest of what it saw
    expect(envelope(link.tap.hello)).not.toHaveProperty("ovis");
    expect(envelope(link.tap.ready)).toHaveProperty("protected");
    expect(helloDigest(link.daemon)).toBe(digestOf(link.tap.hello));
    expect(link.read.every((type) => type === FrameType.HELLO || type === FrameType.AUTH)).toBe(true);
    expect(link.writes).toBe(0);
  });

  // (c)
  it("refuses a stripped offer whatever stale state the phone holds: a stored record with a higher seq over [1]", async () => {
    const link = await connect({
      pcSuites: [2, 1], editHello: stripOvis,
      suite: (pc) => ({ best: 1, record: signedBy(pc.keys, [1], TAPPED_RECORD_SEQ + 1) }),
      record: (pc) => signedBy(pc.keys, [2, 1], TAPPED_RECORD_SEQ),
    });
    expect(await bounded(link.opening.then(() => undefined, (error: unknown) => error), 10_000, "the refused open")).toBeInstanceOf(SecurityOfferChangedError);
    expect(await bounded(link.tap.closed, 10_000, "the carrier's close")).toEqual({ by: "phone", code: OFFER_CHANGED_CLOSE });
    expect(link.writes).toBe(0);
  });

  it("refuses a hello whose ovis.suites the relay cut to [1]: the PC answers classically, and the phone closes with 4012", async () => {
    const dropTwo = (text: string): string => { const hello = JSON.parse(text) as { ovis: Record<string, unknown> }; return JSON.stringify({ ...hello, ovis: { ...hello.ovis, suites: [1] } }); };
    const link = await connect({ pcSuites: [2, 1], editHello: dropTwo });
    expect(await bounded(link.opening.then(() => undefined, (error: unknown) => error), 10_000, "the refused open")).toBeInstanceOf(SecurityOfferChangedError);
    expect(await bounded(link.tap.closed, 10_000, "the carrier's close")).toEqual({ by: "phone", code: OFFER_CHANGED_CLOSE });
    expect(envelope(link.tap.ready)).toHaveProperty("protected");
    expect(link.writes).toBe(0);
  });

  // (f)
  it("connects on suite 1 to a PC whose owner turned suite 2 off: pc_suite_off once, best drops to 1, the next connection shows nothing", async () => {
    const log = warnings();
    const first = await connect({ pcSuites: [1], suite: (pc) => ({ best: 2, record: signedBy(pc.keys, [2, 1], TAPPED_RECORD_SEQ - 1) }) });
    const channel = await first.opened();
    expect(envelope(first.tap.hello)).toHaveProperty("ovis");
    expect(envelope(first.tap.ready)).not.toHaveProperty("ovis");
    expect(channel.security).toEqual({ suite: 1, notice: "pc_suite_off" });
    expect(first.saved?.suite).toEqual({ best: 1, record: signedBy(first.pc.keys, [1], TAPPED_RECORD_SEQ) });
    const next = await connect({ pcSuites: [1], keys: first.pc.keys, suite: () => first.saved?.suite });
    expect((await next.opened()).security).toEqual({ suite: 1 });
    expect(log().filter((line) => line.includes("pc_suite_off"))).toHaveLength(1);
  });

  it("reads the PC's suites once per connection, as the hello arrives, for the selection and the record", async () => {
    const readings: (readonly number[])[] = [[2, 1], [1]];
    let reads = 0;
    const link = await connect({ pcSuites: () => readings[reads++]! });
    const channel = await link.opened();
    expect(reads).toBe(1);
    expect(channel.security).toEqual({ suite: 2 });
    expect(link.saved?.suite?.record?.suites).toEqual([2, 1]);
  });

  // (g)
  it("connects on suite 1 with no refusal and no notice when the phone leaves suite 2 out of its hello", async () => {
    const log = warnings();
    const link = await connect({ pcSuites: [2, 1], noHybrid: true, suite: (pc) => ({ best: 2, record: signedBy(pc.keys, [2, 1], TAPPED_RECORD_SEQ) }) });
    const channel = await link.opened();
    expect(envelope(link.tap.hello)).not.toHaveProperty("ovis");
    expect(envelope(link.tap.ready)).toHaveProperty("protected");
    expect(channel.security).toEqual({ suite: 1 });
    expect(link.saved?.suite).toEqual({ best: 2, record: signedBy(link.pc.keys, [2, 1], TAPPED_RECORD_SEQ) });
    expect(log()).toEqual([]);
  });

  // (h)
  it("connects on suite 1 with no refusal when the phone's hello carries a later ovis.v: the PC reads it as absent", async () => {
    const stringify = JSON.stringify;
    // the phone's own hello says v 3, before the wrapper keeps its bytes: as a later client would write it
    const later = spyOn(JSON, "stringify").mockImplementation(((value: unknown, ...rest: [never?, never?]) => {
      const hello = value as { type?: unknown; ovis?: Record<string, unknown> } | null;
      return stringify(hello?.type === "e2ee_hello" && hello.ovis ? { ...hello, ovis: { ...hello.ovis, v: 3 } } : value, ...rest);
    }) as typeof JSON.stringify);
    cleanup.push(() => later.mockRestore());
    const link = await connect({ pcSuites: [2, 1] });
    const channel = await link.opened();
    expect(envelope(link.tap.hello)).toHaveProperty("ovis.v", 3);
    expect(envelope(link.tap.ready)).toHaveProperty("protected");
    expect(channel.security).toEqual({ suite: 1 });
    expect(link.tap.ended).toBeUndefined();
  });

  // (e)
  it("connects on suite 1 with pc_older to a PC rolled back to v0.5.16 on the same identity, and on suite 2 again once it is updated, with no new pairing", async () => {
    const log = warnings();
    const commit = RELAY_COMPAT_TAGS.find(([tag]) => tag === "v0.5.16")![1];
    const tree = await tagTree("v0.5.16", commit, ["server/relay/test-helpers.ts"]);
    cleanup.push(() => tree.remove());
    const old = {
      helpers: await import(join(tree.root, "server/relay/test-helpers.ts")) as { relayFixture(serveOnly: boolean, options: { stateDir: string }): { readonly app: { readonly port: number; readonly context: { readonly services: unknown }; stop(): void | Promise<void> } } },
      session: await import(join(tree.root, "server/relay/session.ts")) as { RelaySession: new (options: Record<string, unknown>) => { receive(data: string | ArrayBuffer): void } },
      e2ee: await import(join(tree.root, "shared/relay-e2ee.ts")) as Pick<typeof import("../../../packages/mux/relay-e2ee.ts"), "openDaemonSecureChannel">,
    };
    // one state directory, so both releases read the same devices.json: the phone is paired once, on the new PC
    const stateDir = mkdtempSync(join(tmpdir(), "ovis-relay-rollback-"));
    cleanup.push(() => rmSync(stateDir, { recursive: true, force: true }));
    const keys = generateKeyPair();
    const serverId = deriveServerId(keys.publicKey);
    const offer: RelayOffer = { v: 1, server_id: serverId, server_public_key: exportPublicKey(keys.publicKey), relay: "wss://relay.ovis.example" };
    const store = memoryDeviceStore();
    const sessionOptions = { serverId, minSupportedClient: "0.4.20", routingOverhead: 0, maxWireMessageBytes: 64 * 1024 };
    const newPc = () => {
      const fixture = relayFixture(false, { stateDir });
      const services = fixture.app.context.services;
      return { fixture, stop: () => fixture.app.stop(), open: (carrier: ReturnType<typeof relayCarrier>) => relayPc(
        (deliver) => openDaemonSecureChannel(carrier.pc, { daemonKeyPair: keys, suites: () => [2, 1], events: { onmessage: deliver } }),
        (channel) => new RelaySession({ channel, services, port: fixture.app.port, serverVersion: "0.5.17", ...sessionOptions,
          suiteRecord: (suites) => signedBy(keys, suites, TAPPED_RECORD_SEQ) })) };
    };
    const signIn = async (open: (carrier: ReturnType<typeof relayCarrier>) => Promise<unknown>) => {
      const carrier = relayCarrier();
      cleanup.push(() => carrier.close());
      const [channel] = await bounded(Promise.all([openRelayChannel(offer, { store, socket: () => carrier.socket }), open(carrier)]), 10_000, "the sign-in");
      cleanup.push(() => channel.close());
      carrier.close();
      return channel;
    };

    const updated = newPc();
    const device = await relayDevice(updated.fixture);
    await store.update(serverId, () => ({ server_id: serverId, device_id: device.id, private_key: device.keys.privateKey, public_spki: device.publicKey,
      label: "Phone", server_public_key: offer.server_public_key, relay: offer.relay }));
    const before = await signIn(updated.open);
    expect(before.security).toEqual({ suite: 2 });
    await updated.stop();

    const rolledBack = old.helpers.relayFixture(false, { stateDir });
    const oldServices = rolledBack.app.context.services;
    const during = await signIn((carrier) => relayPc(
      (deliver) => old.e2ee.openDaemonSecureChannel(carrier.pc, { daemonKeyPair: keys, events: { onmessage: deliver } }),
      (channel) => new old.session.RelaySession({ channel, services: oldServices, port: rolledBack.app.port, serverVersion: "0.5.16", ...sessionOptions })));
    expect(during.security).toEqual({ suite: 1, notice: "pc_older" });
    expect((await store.get(serverId))?.suite?.best).toBe(2);
    expect(log().filter((line) => line.includes("pc_older"))).toHaveLength(1);
    await rolledBack.app.stop();

    const again = newPc();
    cleanup.push(() => again.stop());
    const after = await signIn(again.open);
    expect(after.security).toEqual({ suite: 2 });
    expect(after.device.device_id).toBe(device.id);
    expect([before.device.device_id, during.device.device_id]).toEqual([device.id, device.id]);
  }, 60_000);
});
