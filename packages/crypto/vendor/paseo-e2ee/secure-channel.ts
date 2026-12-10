// Ovis fork of getpaseo/paseo@1aef1ec6 packages/relay/src/secure-channel.ts (Apache-2.0), modified by Ovis: enableRekey() and epochs() on the channel, strict transport cipher states, a failing protected channel closes its transport with the failure's code before its close callbacks run, and the hybrid suite 2 (NKhfs) beside NK: the dual offer under `ovis`, its selection and refusals, payload version 2, suite() and handshakeHash() on the channel, and handshake secrets wiped on every path, a failed construction or send included.
/// <reference lib="dom" />
/**
 * Endpoint security for relay-carried daemon sessions.
 *
 * This is the one entrypoint both endpoints use to secure a transport. It owns
 * the handshake, record protection, counters, retries, termination, and the
 * negotiated security mode. Relay adapters own routing and physical I/O;
 * daemon admission owns credentials and authorization.
 *
 * Two modes exist during migration:
 *
 * - "protected": conforming Noise_NK_25519_ChaChaPoly_SHA256 bound to the
 *   daemon's static key, with authenticated record framing. Handshake
 *   messages travel byte-exact (base64) inside the existing `e2ee_hello` /
 *   `e2ee_ready` JSON envelopes under `protected`.
 * - "legacy": the pre-existing ephemeral-static box construction in
 *   `encrypted-channel.ts`. It has no replay protection. Chosen only when the
 *   peer omits `protected` (an older peer) and policy allows it.
 *
 * A present but invalid `protected` field never falls back to legacy.
 *
 * Ovis: beside `protected`, a client may offer suite 2, Noise_NKhfs_25519+MLKEM768_ChaChaPoly_SHA256, under
 * `ovis` (`{ v: 2, suites, m2 }`), and a daemon that runs it answers `ovis` (`{ v: 2, suite: 2, m2 }`) instead of
 * `protected`. Its prologue binds the offered suite ids and the classical message 1 of the same hello. A well-formed
 * suite 2 offer whose handshake fails, at any step, fails the handshake: it is never answered with `protected`, and a
 * client whose suite 2 handshake failed never retries with the classical offer alone. The client closes with 4002 a
 * failure it detects itself while its carrier is open; a failure on the daemon's side closes the carrier, and reaches
 * the client as a closed transport, never as a diagnosis a relay could forge.
 *
 * See docs/relay-endpoint-security.md for the byte-level mapping.
 */

import {
  EncryptedChannel,
  base64EncryptedWireByteLength,
  maxBase64EncryptedPlaintextByteLength,
  type EncryptedChannelEvents,
  type Transport,
  type TransportMessage,
} from "./encrypted-channel.js";
import {
  deriveSharedKey,
  exportPublicKey,
  generateKeyPair,
  importPublicKey,
  type KeyPair,
} from "./crypto.js";
import { arrayBufferToBase64, base64ToArrayBuffer } from "./base64.js";
import {
  createNoiseInitiator,
  createNoiseResponder,
  DH_BYTES,
  KEM_PUBLIC_KEY_BYTES,
  NOISE_TAG_BYTES,
  NoiseProtocolError,
  type CipherState,
  type NoiseHandshake,
} from "./noise/index.js";
import {
  decodeProtectedRecord,
  encodeProtectedRecord,
  protectedRecordByteLength,
} from "./protected-records.js";

export type SecurityMode = "legacy" | "protected";

export type SecureChannelEvents = EncryptedChannelEvents;

export interface SecureChannel {
  send(data: string | ArrayBuffer): Promise<void>;
  close(code?: number, reason?: string): void;
  isOpen(): boolean;
  securityMode(): SecurityMode;
  /** Bytes the transport will carry for `data`, including protection overhead. */
  outboundWireByteLength(data: string | ArrayBuffer): number;
  /**
   * Protected mode only: rekey both directions every `every` records (Noise spec 11.3), from now on, for good.
   * Throws, and closes the channel with {@link PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE}, when a counter is already at or
   * past `every`: the peer would have switched at a record this end has already handled.
   */
  enableRekey(every: number): void;
  /** Rekeys done in each direction. */
  epochs(): { send: number; receive: number };
  /** The Noise suite of a protected channel: 1 for NK, 2 for NKhfs. Undefined in legacy mode and before open. */
  suite(): number | undefined;
  /** A copy of the Noise handshake hash of a protected channel. Undefined in legacy mode and before open. */
  handshakeHash(): Uint8Array | undefined;
  onTransitionToOpen(cb: () => void): void;
  onClose(cb: () => void): void;
}

export interface ClientSecureChannelOptions {
  daemonPublicKeyB64: string;
  /** Lowest mode this client accepts. "protected" refuses a daemon that only offers legacy. */
  minimumMode?: SecurityMode;
  /** Offer suite 2 beside the classical message (`ovis`). Off by default: the hello is then upstream's. */
  hybrid?: boolean;
  events?: SecureChannelEvents;
}

export interface DaemonSecureChannelOptions {
  daemonKeyPair: KeyPair;
  /**
   * Lowest mode this daemon admits. "protected" refuses a client that only
   * offers legacy. A function is evaluated when the hello arrives so a policy
   * change applies to every admission from that moment on.
   */
  minimumMode?: SecurityMode | (() => SecurityMode);
  /**
   * Answer a well-formed suite 2 offer with suite 2. A function is read at most once per connection, when a hello
   * that offers suite 2 arrives. Off by default.
   */
  hybrid?: boolean | (() => boolean);
  events?: SecureChannelEvents;
}

/** Thrown by {@link openDaemonSecureChannel} when the handshake is refused; carries the close to send. */
export class SecureChannelRejectedError extends Error {
  constructor(
    message: string,
    readonly closeCode: number,
    readonly closeReason: string,
  ) {
    super(message);
    this.name = "SecureChannelRejectedError";
  }
}

export const PROTECTED_MODE_REQUIRED_CLOSE_CODE = 1008;
export const PROTECTED_MODE_REQUIRED_CLOSE_REASON = "protected endpoint security required";
/** Client-side close when a protected handshake fails. Browser-safe (4000-4999). */
export const PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE = 4002;
/**
 * Client-side close when an inbound record fails authentication or framing.
 * Browser WebSocket.close accepts only 1000 or 3000-4999, so a client must
 * never try to send a 1011.
 */
export const PROTECTED_RECORD_FAILED_CLOSE_CODE = 4003;
/** Daemon-side close for the same failures; the daemon runs on Node's ws. */
const DAEMON_RECORD_FAILURE_CLOSE_CODE = 1011;
const REHANDSHAKE_REJECTION_CODE = 1008;
const REHANDSHAKE_MISMATCH_CLOSE_REASON = "E2EE re-handshake transcript mismatch";

const NOISE_PROLOGUE = new TextEncoder().encode("paseo-relay-e2ee/1");
const PROTECTED_ENVELOPE_VERSION = 1;
const PARAMS_VERSION = 0x01;
const PARAM_FLAG_BINARY_CIPHERTEXT = 0x01;
const PARAM_FLAGS_KNOWN = PARAM_FLAG_BINARY_CIPHERTEXT;
const HANDSHAKE_RETRY_MS = 1000;
const MAX_PENDING_SENDS = 200;

const SUITE_NK = 1;
const SUITE_NKHFS = 2;
/** Stays 2 for good: a later suite is a new id in `suites` with a message field of its own, never a new `v`. */
const OVIS_ENVELOPE_VERSION = 2;
const OVIS_SUITES_MAX = 8;
const OVIS_SUITE_ID_MAX = 255;
const HYBRID_PROLOGUE_LABEL = new TextEncoder().encode("ovis-relay-e2ee/2");
const PARAMS_VERSION_HYBRID = 0x02;
/** Suite 2's message 1: `e`, the sealed KEM public key, the sealed two-byte payload. */
const HYBRID_MESSAGE_1_BYTES = DH_BYTES + KEM_PUBLIC_KEY_BYTES + NOISE_TAG_BYTES + 2 + NOISE_TAG_BYTES;

interface ProtectedEnvelope {
  v: number;
  message: string;
}

/** A well-formed suite 2 offer: `m2`, its message 1 decoded, is there whenever `suites` lists 2. */
interface OvisOffer {
  suites: number[];
  m2?: Uint8Array;
}

interface OvisAnswer {
  v: number;
  suite: number;
  m2: string;
}

interface HelloEnvelope {
  type: "e2ee_hello";
  key: string;
  capabilities?: { binaryCiphertext?: boolean };
  protected?: ProtectedEnvelope;
  /** Judged by {@link ovisOffer}: an unknown `v` reads as absent, a malformed `v` 2 is refused. */
  ovis?: unknown;
}

interface ReadyEnvelope {
  type: "e2ee_ready";
  capabilities?: { binaryCiphertext?: boolean };
  protected?: ProtectedEnvelope;
  ovis?: OvisAnswer;
}

interface NegotiatedParams {
  binaryCiphertext: boolean;
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

/**
 * Secures a transport as the initiator. Resolves once the hello has been sent;
 * `events.onopen` fires when the channel is usable. Sends queued before open
 * are flushed in order after the handshake, capped at {@link MAX_PENDING_SENDS}.
 */
export async function openClientSecureChannel(
  transport: Transport,
  options: ClientSecureChannelOptions,
): Promise<SecureChannel> {
  const events = options.events ?? {};
  const minimumMode = options.minimumMode ?? "legacy";
  const daemonPublicKey = importPublicKey(options.daemonPublicKeyB64);

  const { channel, helloText } = startClient(transport, events, options.hybrid === true, daemonPublicKey, minimumMode);

  let retry: ReturnType<typeof setInterval> | null = null;
  const emitSendError = (error: unknown) => {
    events.onerror?.(error instanceof Error ? error : new Error(String(error)));
  };
  const sendHello = () => {
    try {
      const result = transport.send(helloText);
      if (result) void result.catch(emitSendError);
    } catch (error) {
      // Daemon restarts move the socket through CLOSING/CLOSED; report, never throw from timers.
      emitSendError(error);
    }
  };
  const clearRetry = () => {
    if (retry) {
      clearInterval(retry);
      retry = null;
    }
  };
  channel.onTransitionToOpen(clearRetry);
  channel.onClose(clearRetry);

  sendHello();
  retry = setInterval(() => {
    if (channel.isOpen()) {
      clearRetry();
      return;
    }
    sendHello();
  }, HANDSHAKE_RETRY_MS);
  unref(retry);

  return channel;
}

/**
 * Ovis: the client's hello, with NK's first message and, with `hybrid`, suite 2's, which runs in a handshake state and
 * with ephemeral keys of its own, bound to the classical message beside it; and the channel that takes those states
 * over. Until that channel exists one scope owns every secret made here, and a throw at any step wipes them all.
 */
function startClient(
  transport: Transport,
  events: SecureChannelEvents,
  hybrid: boolean,
  daemonPublicKey: Uint8Array,
  minimumMode: SecurityMode,
): { channel: ClientSecureChannel; helloText: string } {
  const offered: NegotiatedParams = { binaryCiphertext: true };
  const suites = [SUITE_NKHFS, SUITE_NK];
  let noise: NoiseHandshake | null = null;
  let hybridNoise: NoiseHandshake | null = null;
  let legacySecret: Uint8Array | null = null;
  let legacySharedKey: Uint8Array | null = null;
  try {
    noise = createNoiseInitiator({ remoteStatic: daemonPublicKey, prologue: NOISE_PROLOGUE });
    const msg1 = noise.writeMessage(encodeParams(offered));
    hybridNoise = hybrid
      ? createNoiseInitiator({ remoteStatic: daemonPublicKey, prologue: hybridPrologue(suites, msg1), pattern: "NKhfs" })
      : null;
    const hybridMsg1 = hybridNoise?.writeMessage(encodeParams(offered, PARAMS_VERSION_HYBRID));
    // Separate ephemeral keys per protocol: the legacy box key is routing and
    // compatibility input only; the Noise ephemeral lives inside the handshake.
    // Only a client that may fall back to legacy keeps the box's shared key, and no client keeps its secret half.
    const legacyKeyPair = generateKeyPair();
    legacySecret = legacyKeyPair.secretKey;
    legacySharedKey = minimumMode === "protected" ? null : deriveSharedKey(legacySecret, daemonPublicKey);
    const hello: HelloEnvelope = {
      type: "e2ee_hello",
      key: exportPublicKey(legacyKeyPair.publicKey),
      capabilities: { binaryCiphertext: true },
      protected: { v: PROTECTED_ENVELOPE_VERSION, message: arrayBufferToBase64(toArrayBuffer(msg1)) },
      ...(hybridMsg1
        ? { ovis: { v: OVIS_ENVELOPE_VERSION, suites, m2: arrayBufferToBase64(toArrayBuffer(hybridMsg1)) } }
        : {}),
    };
    const helloText = JSON.stringify(hello);
    const channel = new ClientSecureChannel(transport, events, {
      minimumMode,
      noise,
      hybrid: hybridNoise,
      offered,
      legacySharedKey,
    });
    return { channel, helloText };
  } catch (error) {
    noise?.discard();
    hybridNoise?.discard();
    legacySharedKey?.fill(0);
    throw error;
  } finally {
    legacySecret?.fill(0);
  }
}

interface ClientHandshakeState {
  minimumMode: SecurityMode;
  noise: NoiseHandshake;
  /** Suite 2's handshake, when this client offered it. */
  hybrid: NoiseHandshake | null;
  offered: NegotiatedParams;
  /** Kept only by a client that may fall back to legacy; handed to the legacy channel, or wiped. */
  legacySharedKey: Uint8Array | null;
}

/**
 * Client channel: waits for the daemon's ready, selects the mode, then
 * delegates records to the mode's implementation.
 */
class ClientSecureChannel implements SecureChannel {
  private state: "handshaking" | "open" | "closed" = "handshaking";
  private closeNotified = false;
  private inner: InnerChannel | null = null;
  private pendingSends: Array<string | ArrayBuffer> = [];
  private readonly onOpenCallbacks: Array<() => void> = [];
  private readonly onCloseCallbacks: Array<() => void> = [];
  private handshake: ClientHandshakeState | null;

  constructor(
    private readonly transport: Transport,
    private readonly events: SecureChannelEvents,
    handshake: ClientHandshakeState,
  ) {
    this.handshake = handshake;
    Object.assign(transport, {
      onmessage: (message: TransportMessage) => this.handleHandshakeMessage(message),
      onclose: (code: number, reason: string) => this.handleTransportClose(code, reason),
      onerror: (error: Error) => this.events.onerror?.(error),
    });
  }

  private handleHandshakeMessage(message: TransportMessage): void {
    if (this.state !== "handshaking" || !this.handshake) return;
    let parsed: unknown;
    try {
      if (message.isBinary) return;
      parsed = JSON.parse(decodeTransportText(message.data));
    } catch {
      return; // not handshake traffic; ignore while handshaking
    }
    if (!isRecord(parsed) || parsed.type !== "e2ee_ready") return;

    try {
      // A ready the daemon recognizably sent but that fails validation is a
      // broken or tampered handshake, never unrelated traffic to wait past.
      if (!isReadyEnvelope(parsed)) throw new NoiseProtocolError("malformed ready envelope");
      const ready: ReadyEnvelope = parsed;
      if (ready.protected !== undefined && ready.ovis !== undefined) {
        throw new NoiseProtocolError("ready answers two suites");
      }
      if (ready.ovis !== undefined) {
        this.openHybrid(ready.ovis);
      } else if (ready.protected !== undefined) {
        this.openProtected(ready.protected);
      } else {
        this.openLegacy(ready);
      }
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      // reported first, as upstream does; the wipe and the close do not depend on the report returning
      try {
        this.events.onerror?.(err);
      } finally {
        this.fail(PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE, err.message);
      }
    }
  }

  private openProtected(envelope: ProtectedEnvelope): void {
    const handshake = this.handshake!;
    if (envelope.v !== PROTECTED_ENVELOPE_VERSION) {
      throw new NoiseProtocolError("unsupported protected envelope version");
    }
    handshake.hybrid?.discard();
    const msg2 = new Uint8Array(base64ToArrayBuffer(envelope.message));
    this.openNoise(handshake.noise, decodeParams(handshake.noise.readMessage(msg2)), SUITE_NK);
  }

  private openHybrid(envelope: OvisAnswer): void {
    const handshake = this.handshake!;
    if (envelope.v !== OVIS_ENVELOPE_VERSION) throw new NoiseProtocolError("unsupported ovis envelope version");
    if (envelope.suite !== SUITE_NKHFS || !handshake.hybrid) {
      throw new NoiseProtocolError("daemon selected an unoffered suite");
    }
    handshake.noise.discard();
    const msg2 = new Uint8Array(base64ToArrayBuffer(envelope.m2));
    const payload = handshake.hybrid.readMessage(msg2);
    this.openNoise(handshake.hybrid, decodeParams(payload, PARAMS_VERSION_HYBRID), SUITE_NKHFS);
  }

  private openNoise(noise: NoiseHandshake, selected: NegotiatedParams, suite: number): void {
    if (selected.binaryCiphertext && !this.handshake!.offered.binaryCiphertext) {
      throw new NoiseProtocolError("daemon selected an unoffered parameter");
    }
    const handshakeHash = noise.handshakeHash();
    const keys = noise.split();
    this.becomeOpen(
      new ProtectedChannel(this.transport, this.events, keys.send, keys.receive, selected, {
        retry: null,
        failureCloseCode: PROTECTED_RECORD_FAILED_CLOSE_CODE,
      }, { suite, handshakeHash }),
    );
  }

  private openLegacy(ready: ReadyEnvelope): void {
    const handshake = this.handshake!;
    if (handshake.minimumMode === "protected") {
      throw new Error("daemon offered only legacy endpoint security");
    }
    const legacy = new EncryptedChannel(this.transport, handshake.legacySharedKey!, this.events, {
      binaryCiphertext: ready.capabilities?.binaryCiphertext === true,
    });
    // the legacy channel owns the key from here: dropHandshake() must not wipe it
    handshake.legacySharedKey = null;
    legacy.setState("open");
    this.becomeOpen(new LegacyInner(legacy));
  }

  /** Wipes what is left of both handshake states: the suite that was not chosen, or both when none was. */
  private dropHandshake(): void {
    this.handshake?.noise.discard();
    this.handshake?.hybrid?.discard();
    this.handshake?.legacySharedKey?.fill(0);
    this.handshake = null;
  }

  private becomeOpen(inner: InnerChannel): void {
    this.dropHandshake();
    this.inner = inner;
    this.state = "open";
    // The mode implementation now owns the transport callbacks; mirror its close.
    inner.onClose(() => this.notifyClosed());
    this.events.onopen?.();
    for (const cb of this.onOpenCallbacks) cb();
    const pending = this.pendingSends;
    this.pendingSends = [];
    void (async () => {
      try {
        for (const item of pending) await inner.send(item);
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.events.onerror?.(err);
        this.fail(PROTECTED_RECORD_FAILED_CLOSE_CODE, err.message);
      }
    })();
  }

  /** Transport closed while this wrapper still owned its callbacks (handshaking). */
  private handleTransportClose(code: number, reason: string): void {
    try {
      this.events.onclose?.(code, reason);
    } finally {
      this.notifyClosed();
    }
  }

  private notifyClosed(): void {
    this.state = "closed";
    this.dropHandshake();
    if (this.closeNotified) return;
    this.closeNotified = true;
    for (const cb of this.onCloseCallbacks) cb();
  }

  private fail(code: number, reason: string): void {
    if (this.state === "closed") return;
    this.state = "closed";
    this.dropHandshake();
    try {
      this.transport.close(code, reason);
    } catch {
      // ignore
    }
  }

  async send(data: string | ArrayBuffer): Promise<void> {
    if (this.state === "handshaking") {
      if (this.pendingSends.length >= MAX_PENDING_SENDS) this.pendingSends.shift();
      this.pendingSends.push(data);
      return;
    }
    if (this.state !== "open" || !this.inner) throw new Error("Channel not open");
    await this.inner.send(data);
  }

  close(code = 1000, reason = "Normal closure"): void {
    try {
      if (this.inner) {
        this.inner.close(code, reason);
      } else {
        this.transport.close(code, reason);
      }
    } finally {
      this.state = "closed";
      this.dropHandshake();
    }
  }

  isOpen(): boolean {
    return this.state === "open" && this.inner?.isOpen() === true;
  }

  suite(): number | undefined {
    return this.inner?.suite();
  }

  handshakeHash(): Uint8Array | undefined {
    return this.inner?.handshakeHash();
  }

  securityMode(): SecurityMode {
    if (!this.inner) throw new Error("security mode is unknown until the channel opens");
    return this.inner.mode;
  }

  enableRekey(every: number): void {
    if (!this.inner) throw new Error("rekey needs an open channel");
    this.inner.enableRekey(every);
  }

  epochs(): { send: number; receive: number } {
    return this.inner?.epochs() ?? { send: 0, receive: 0 };
  }

  outboundWireByteLength(data: string | ArrayBuffer): number {
    if (this.inner) return this.inner.outboundWireByteLength(data);
    // Mode unknown while handshaking: report the larger of the two so callers stay within limits.
    const plaintextBytes = typeof data === "string" ? utf8ByteLength(data) : data.byteLength;
    return Math.max(
      base64EncryptedWireByteLength(plaintextBytes),
      4 * Math.ceil(protectedRecordByteLength(plaintextBytes) / 3),
    );
  }

  onTransitionToOpen(cb: () => void): void {
    this.onOpenCallbacks.push(cb);
  }

  onClose(cb: () => void): void {
    this.onCloseCallbacks.push(cb);
  }
}

// ---------------------------------------------------------------------------
// Daemon
// ---------------------------------------------------------------------------

/**
 * Secures a transport as the responder. Resolves once the peer's hello has
 * been accepted and the ready sent. Rejects with
 * {@link SecureChannelRejectedError} when policy refuses the peer, and with a
 * plain error for malformed or failed handshakes; the caller closes the socket.
 */
export async function openDaemonSecureChannel(
  transport: Transport,
  options: DaemonSecureChannelOptions,
): Promise<SecureChannel> {
  const events = options.events ?? {};
  const minimumMode = (): SecurityMode =>
    typeof options.minimumMode === "function"
      ? options.minimumMode()
      : (options.minimumMode ?? "legacy");
  return new Promise((resolve, reject) => {
    const buffered: TransportMessage[] = [];

    const handleHello = async (message: TransportMessage): Promise<void> => {
      try {
        if (message.isBinary) throw new Error("Invalid hello message (binary frame)");
        const helloText = decodeTransportText(message.data);
        let parsed: unknown;
        try {
          parsed = JSON.parse(helloText);
        } catch {
          throw new Error(`Invalid hello message: ${preview(helloText)}`);
        }
        if (!isHelloEnvelope(parsed))
          throw new Error(`Invalid hello message: ${preview(helloText)}`);
        const ovis = ovisOffer(parsed);
        // suite 2's prologue binds the classical message 1: an offer without it is broken, never legacy
        if (ovis && parsed.protected === undefined) {
          throw new NoiseProtocolError("ovis offer without the classical message");
        }

        // Buffer traffic that arrives while the ready is in flight so an early
        // record is not mistaken for a second hello.
        Object.assign(transport, { onmessage: (next: TransportMessage) => buffered.push(next) });

        const runHybrid =
          ovis?.suites.includes(SUITE_NKHFS) === true &&
          (typeof options.hybrid === "function" ? options.hybrid() : options.hybrid === true);
        const channel =
          parsed.protected !== undefined
            ? runHybrid
              ? await acceptHybridHello(
                  transport,
                  events,
                  options.daemonKeyPair,
                  parsed,
                  ovis!,
                  helloText,
                )
              : await acceptProtectedHello(
                  transport,
                  events,
                  options.daemonKeyPair,
                  parsed,
                  helloText,
                )
            : await acceptLegacyHello(
                transport,
                events,
                options.daemonKeyPair,
                parsed,
                minimumMode(),
              );

        events.onopen?.();
        // The channel now owns the transport: buffered records are decoded and a
        // buffered hello retry gets the same exact-transcript answer as a live one.
        for (const next of buffered) transport.onmessage?.(next);
        resolve(channel);
      } catch (error) {
        reject(error);
      }
    };

    Object.assign(transport, {
      onmessage: handleHello,
      onerror: (error: Error) => reject(error),
      onclose: (code: number, reason: string) =>
        reject(new Error(`Connection closed during handshake: ${code} ${reason}`)),
    });
  });
}

async function acceptProtectedHello(
  transport: Transport,
  events: SecureChannelEvents,
  daemonKeyPair: KeyPair,
  hello: HelloEnvelope,
  helloText: string,
): Promise<SecureChannel> {
  const envelope = hello.protected!;
  if (envelope.v !== PROTECTED_ENVELOPE_VERSION) {
    throw new NoiseProtocolError("unsupported protected envelope version");
  }
  const noise = createNoiseResponder({ localStatic: daemonKeyPair, prologue: NOISE_PROLOGUE });
  try {
    const msg1 = new Uint8Array(base64ToArrayBuffer(envelope.message));
    const offered = decodeParams(noise.readMessage(msg1));
    const selected: NegotiatedParams = { binaryCiphertext: offered.binaryCiphertext };
    const msg2 = noise.writeMessage(encodeParams(selected));
    const ready: ReadyEnvelope = {
      type: "e2ee_ready",
      protected: { v: PROTECTED_ENVELOPE_VERSION, message: arrayBufferToBase64(toArrayBuffer(msg2)) },
    };
    const readyText = JSON.stringify(ready);
    await transport.send(readyText);
    const handshakeHash = noise.handshakeHash();
    const keys = noise.split();
    return new ProtectedChannel(transport, events, keys.send, keys.receive, selected, {
      retry: { helloText, readyText },
      failureCloseCode: DAEMON_RECORD_FAILURE_CLOSE_CODE,
    }, { suite: SUITE_NK, handshakeHash });
  } catch (error) {
    // Ovis: a failed read, write or ready send leaves no handshake secret behind
    noise.discard();
    throw error;
  }
}

/**
 * Answers a suite 2 offer with suite 2. Any failure, from a malformed message to a KEM public key that fails the
 * modulus check, throws: the caller closes the carrier, and nothing here answers with `protected` in its place.
 */
async function acceptHybridHello(
  transport: Transport,
  events: SecureChannelEvents,
  daemonKeyPair: KeyPair,
  hello: HelloEnvelope,
  offer: OvisOffer,
  helloText: string,
): Promise<SecureChannel> {
  const nkMessage1 = new Uint8Array(base64ToArrayBuffer(hello.protected!.message));
  const noise = createNoiseResponder({
    localStatic: daemonKeyPair,
    prologue: hybridPrologue(offer.suites, nkMessage1),
    pattern: "NKhfs",
  });
  try {
    const offered = decodeParams(noise.readMessage(offer.m2!), PARAMS_VERSION_HYBRID);
    const selected: NegotiatedParams = { binaryCiphertext: offered.binaryCiphertext };
    const msg2 = noise.writeMessage(encodeParams(selected, PARAMS_VERSION_HYBRID));
    const ready: ReadyEnvelope = {
      type: "e2ee_ready",
      ovis: { v: OVIS_ENVELOPE_VERSION, suite: SUITE_NKHFS, m2: arrayBufferToBase64(toArrayBuffer(msg2)) },
    };
    const readyText = JSON.stringify(ready);
    await transport.send(readyText);
    const handshakeHash = noise.handshakeHash();
    const keys = noise.split();
    return new ProtectedChannel(transport, events, keys.send, keys.receive, selected, {
      retry: { helloText, readyText },
      failureCloseCode: DAEMON_RECORD_FAILURE_CLOSE_CODE,
    }, { suite: SUITE_NKHFS, handshakeHash });
  } catch (error) {
    noise.discard();
    throw error;
  }
}

async function acceptLegacyHello(
  transport: Transport,
  events: SecureChannelEvents,
  daemonKeyPair: KeyPair,
  hello: HelloEnvelope,
  minimumMode: SecurityMode,
): Promise<SecureChannel> {
  if (minimumMode === "protected") {
    throw new SecureChannelRejectedError(
      "client offered only legacy endpoint security",
      PROTECTED_MODE_REQUIRED_CLOSE_CODE,
      PROTECTED_MODE_REQUIRED_CLOSE_REASON,
    );
  }
  const clientPublicKey = importPublicKey(hello.key);
  const sharedKey = deriveSharedKey(daemonKeyPair.secretKey, clientPublicKey);
  const binaryCiphertext = hello.capabilities?.binaryCiphertext === true;
  await transport.send(
    JSON.stringify({
      type: "e2ee_ready",
      ...(binaryCiphertext ? { capabilities: { binaryCiphertext: true } } : {}),
    } satisfies ReadyEnvelope),
  );
  const legacy = new EncryptedChannel(transport, sharedKey, events, {
    daemonKeyPair,
    binaryCiphertext,
  });
  legacy.setState("open");
  return new LegacyInner(legacy);
}

// ---------------------------------------------------------------------------
// Mode implementations
// ---------------------------------------------------------------------------

interface InnerChannel extends SecureChannel {
  readonly mode: SecurityMode;
}

class LegacyInner implements InnerChannel {
  readonly mode = "legacy" as const;
  constructor(readonly legacy: EncryptedChannel) {}
  send(data: string | ArrayBuffer): Promise<void> {
    return this.legacy.send(data);
  }
  close(code?: number, reason?: string): void {
    this.legacy.close(code, reason);
  }
  isOpen(): boolean {
    return this.legacy.isOpen();
  }
  securityMode(): SecurityMode {
    return this.mode;
  }
  outboundWireByteLength(data: string | ArrayBuffer): number {
    return this.legacy.outboundWireByteLength(data);
  }
  enableRekey(): void {
    throw new Error("rekey needs protected endpoint security");
  }
  epochs(): { send: number; receive: number } {
    return { send: 0, receive: 0 };
  }
  suite(): undefined {
    return undefined;
  }
  handshakeHash(): undefined {
    return undefined;
  }
  onTransitionToOpen(cb: () => void): void {
    this.legacy.onTransitionToOpen(cb);
  }
  onClose(cb: () => void): void {
    this.legacy.onClose(cb);
  }
}

interface DaemonRetryTranscript {
  helloText: string;
  readyText: string;
}

/**
 * Protected records over an open transport. Every inbound record is
 * authenticated and framing-checked before delivery; any failure closes the
 * channel and clears the keys.
 */
class ProtectedChannel implements InnerChannel {
  readonly mode = "protected" as const;
  private state: "open" | "closed" = "open";
  private readonly onCloseCallbacks: Array<() => void> = [];

  constructor(
    private readonly transport: Transport,
    private readonly events: SecureChannelEvents,
    private readonly sender: CipherState,
    private readonly receiver: CipherState,
    private readonly params: NegotiatedParams,
    private readonly role: {
      /** Daemon side only: exact transcript used to answer identical retries. */
      retry: DaemonRetryTranscript | null;
      failureCloseCode: number;
    },
    private readonly handshake: { suite: number; handshakeHash: Uint8Array },
  ) {
    // A cleared state must never pass a record through in the clear.
    sender.strict();
    receiver.strict();
    Object.assign(transport, {
      onmessage: (message: TransportMessage) => this.handleMessage(message),
      onclose: (code: number, reason: string) => {
        this.markClosed();
        this.events.onclose?.(code, reason);
      },
      onerror: (error: Error) => this.events.onerror?.(error),
    });
  }

  private async handleMessage(message: TransportMessage): Promise<void> {
    if (this.state !== "open") return;
    try {
      const handshake = !message.isBinary ? parseHandshakeEnvelope(message.data) : null;
      if (handshake) {
        await this.handleHandshakeTraffic(handshake);
        return;
      }
      const record = message.isBinary
        ? new Uint8Array(requireArrayBuffer(message.data))
        : new Uint8Array(base64ToArrayBuffer(decodeTransportText(message.data)));
      const frame = decodeProtectedRecord(record, this.receiver);
      const plaintext =
        frame.kind === "text"
          ? new TextDecoder("utf-8", { fatal: true }).decode(frame.data)
          : toArrayBuffer(frame.data);
      this.events.onmessage?.(plaintext);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.fail(this.role.failureCloseCode, err.message);
    }
  }

  private async handleHandshakeTraffic(
    handshake: { kind: "hello"; text: string } | { kind: "ready" },
  ): Promise<void> {
    if (handshake.kind === "ready") return; // client ignores duplicate ready after open
    if (!this.role.retry) return; // a client never answers hellos
    if (handshake.text === this.role.retry.helloText) {
      await this.transport.send(this.role.retry.readyText);
      return;
    }
    this.fail(REHANDSHAKE_REJECTION_CODE, REHANDSHAKE_MISMATCH_CLOSE_REASON);
  }

  async send(data: string | ArrayBuffer): Promise<void> {
    if (this.state !== "open") throw new Error("Channel not open");
    const kind = typeof data === "string" ? "text" : "binary";
    const frame = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
    let wire: Uint8Array;
    try {
      // Synchronous up to here: the nonce is reserved before any await.
      wire = encodeProtectedRecord(kind, frame, this.sender);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.fail(this.role.failureCloseCode, err.message);
      throw err;
    }
    if (this.params.binaryCiphertext && kind === "binary") {
      await this.transport.send(toArrayBuffer(wire));
      return;
    }
    await this.transport.send(arrayBufferToBase64(toArrayBuffer(wire)));
  }

  enableRekey(every: number): void {
    try {
      if (this.state !== "open") throw new Error("Channel not open");
      if (!Number.isSafeInteger(every) || every < 1) throw new NoiseProtocolError("invalid rekey interval");
      const interval = BigInt(every);
      // Checked for both before either switches, so a refusal leaves neither direction half on.
      if (this.sender.nonce() >= interval || this.receiver.nonce() >= interval) {
        throw new NoiseProtocolError("rekey enabled past its first boundary");
      }
      this.sender.rekeyEvery(interval);
      this.receiver.rekeyEvery(interval);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.fail(PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE, err.message);
      throw err;
    }
  }

  epochs(): { send: number; receive: number } {
    return { send: Number(this.sender.epoch()), receive: Number(this.receiver.epoch()) };
  }

  suite(): number {
    return this.handshake.suite;
  }

  handshakeHash(): Uint8Array {
    return this.handshake.handshakeHash.slice();
  }

  outboundWireByteLength(data: string | ArrayBuffer): number {
    const plaintextBytes = typeof data === "string" ? utf8ByteLength(data) : data.byteLength;
    const wireBytes = protectedRecordByteLength(plaintextBytes);
    if (this.params.binaryCiphertext && typeof data !== "string") return wireBytes;
    return 4 * Math.ceil(wireBytes / 3);
  }

  close(code = 1000, reason = "Normal closure"): void {
    this.markClosed();
    this.transport.close(code, reason);
  }

  private fail(code: number, reason: string): void {
    if (this.state !== "open") return;
    // The close callbacks may close the transport themselves (a session ending with 4000): the failure's code goes first.
    try {
      this.transport.close(code, reason);
    } catch {
      // ignore
    }
    this.markClosed();
  }

  private markClosed(): void {
    if (this.state === "closed") return;
    this.state = "closed";
    this.sender.clear();
    this.receiver.clear();
    for (const cb of this.onCloseCallbacks) cb();
  }

  isOpen(): boolean {
    return this.state === "open";
  }

  securityMode(): SecurityMode {
    return this.mode;
  }

  onTransitionToOpen(cb: () => void): void {
    cb();
  }

  onClose(cb: () => void): void {
    this.onCloseCallbacks.push(cb);
  }
}

/**
 * Largest plaintext that fits in `wireBytes` as a base64 text frame in either
 * mode. Callers size payloads before the mode is known, so take the tighter bound.
 */
export function maxSecuredPlaintextByteLength(wireBytes: number): number {
  const legacy = maxBase64EncryptedPlaintextByteLength(wireBytes);
  const base64Capacity = Math.floor(wireBytes / 4) * 3;
  let protectedBound = base64Capacity;
  while (protectedBound > 0 && protectedRecordByteLength(protectedBound) > base64Capacity) {
    protectedBound = base64Capacity - (protectedRecordByteLength(protectedBound) - protectedBound);
  }
  return Math.max(0, Math.min(legacy, protectedBound));
}

// ---------------------------------------------------------------------------
// Envelope parsing and parameter encoding
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCapabilities(value: unknown): value is { binaryCiphertext?: boolean } {
  return (
    value === undefined ||
    (isRecord(value) &&
      (value.binaryCiphertext === undefined || typeof value.binaryCiphertext === "boolean"))
  );
}

function isProtectedEnvelope(value: unknown): value is ProtectedEnvelope {
  return (
    isRecord(value) &&
    typeof value.v === "number" &&
    typeof value.message === "string" &&
    value.message.length > 0
  );
}

function isHelloEnvelope(value: unknown): value is HelloEnvelope {
  return (
    isRecord(value) &&
    value.type === "e2ee_hello" &&
    typeof value.key === "string" &&
    value.key.trim().length > 0 &&
    isCapabilities(value.capabilities) &&
    (value.protected === undefined || isProtectedEnvelope(value.protected))
  );
}

function isOvisAnswer(value: unknown): value is OvisAnswer {
  return (
    isRecord(value) &&
    typeof value.v === "number" &&
    typeof value.suite === "number" &&
    typeof value.m2 === "string" &&
    value.m2.length > 0
  );
}

function isReadyEnvelope(value: unknown): value is ReadyEnvelope {
  return (
    isRecord(value) &&
    value.type === "e2ee_ready" &&
    isCapabilities(value.capabilities) &&
    (value.protected === undefined || isProtectedEnvelope(value.protected)) &&
    (value.ovis === undefined || isOvisAnswer(value.ovis))
  );
}

/**
 * The suite 2 offer of a hello. Undefined when there is none or its `v` is not 2, which reads as an older or later
 * client: the daemon answers classical. A `v` 2 offer that is malformed throws, so it is refused, never downgraded,
 * whether or not this daemon runs suite 2: `suites` holds 1 to 8 distinct ids from 1 to 255 (unknown ids are ignored),
 * and when it lists 2, `m2` is canonical base64 of exactly the size of suite 2's message 1.
 */
function ovisOffer(hello: HelloEnvelope): OvisOffer | undefined {
  const ovis = hello.ovis;
  if (!isRecord(ovis) || ovis.v !== OVIS_ENVELOPE_VERSION) return undefined;
  const suites = ovis.suites;
  const valid =
    Array.isArray(suites) &&
    suites.length >= 1 &&
    suites.length <= OVIS_SUITES_MAX &&
    suites.every((id) => Number.isInteger(id) && id >= 1 && id <= OVIS_SUITE_ID_MAX) &&
    new Set(suites).size === suites.length;
  if (!valid) throw new NoiseProtocolError("malformed ovis offer");
  const list = suites as number[];
  if (!list.includes(SUITE_NKHFS)) return { suites: list };
  const m2 = typeof ovis.m2 === "string" ? canonicalBase64(ovis.m2, HYBRID_MESSAGE_1_BYTES) : undefined;
  if (!m2) throw new NoiseProtocolError("malformed ovis offer");
  return { suites: list, m2 };
}

/** The bytes of `text` when it is canonical padded base64 of exactly `length` bytes. */
function canonicalBase64(text: string, length: number): Uint8Array | undefined {
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return undefined;
  const bytes = new Uint8Array(base64ToArrayBuffer(text));
  return bytes.byteLength === length && arrayBufferToBase64(toArrayBuffer(bytes)) === text ? bytes : undefined;
}

/** Suite 2's prologue: "ovis-relay-e2ee/2" || 0x00 || u8(count) || suite ids || u32be(length) || NK message 1. */
function hybridPrologue(suites: readonly number[], nkMessage1: Uint8Array): Uint8Array {
  const head = HYBRID_PROLOGUE_LABEL.byteLength;
  const out = new Uint8Array(head + 2 + suites.length + 4 + nkMessage1.byteLength);
  out.set(HYBRID_PROLOGUE_LABEL);
  out[head] = 0x00;
  out[head + 1] = suites.length;
  out.set(suites, head + 2);
  new DataView(out.buffer).setUint32(head + 2 + suites.length, nkMessage1.byteLength);
  out.set(nkMessage1, head + 6 + suites.length);
  return out;
}

/** Classifies plaintext handshake traffic seen on an open channel; null for anything else. */
function parseHandshakeEnvelope(
  data: string | ArrayBuffer,
): { kind: "hello"; text: string } | { kind: "ready" } | null {
  let text: string;
  try {
    text = decodeTransportText(data);
  } catch {
    return null;
  }
  if (!text.trim().startsWith("{")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Received plaintext frame on encrypted channel");
  }
  if (isRecord(parsed) && parsed.type === "e2ee_hello") return { kind: "hello", text };
  if (isRecord(parsed) && parsed.type === "e2ee_ready") return { kind: "ready" };
  // Any other JSON is plaintext app traffic: the peer is not encrypting.
  throw new Error("Received plaintext frame on encrypted channel");
}

/** `version` is 1 for suite 1 and 2 for suite 2; the flags mean the same in both. */
function encodeParams(params: NegotiatedParams, version = PARAMS_VERSION): Uint8Array {
  return new Uint8Array([
    version,
    params.binaryCiphertext ? PARAM_FLAG_BINARY_CIPHERTEXT : 0,
  ]);
}

function decodeParams(payload: Uint8Array, version = PARAMS_VERSION): NegotiatedParams {
  if (payload.byteLength !== 2) throw new NoiseProtocolError("invalid parameter payload");
  if (payload[0] !== version) throw new NoiseProtocolError("unsupported parameter version");
  if ((payload[1] & ~PARAM_FLAGS_KNOWN) !== 0)
    throw new NoiseProtocolError("reserved parameter flag set");
  return { binaryCiphertext: (payload[1] & PARAM_FLAG_BINARY_CIPHERTEXT) !== 0 };
}

function preview(text: string): string {
  const compact = text.replace(/\s+/g, " ").trim();
  return JSON.stringify(compact.length > 160 ? `${compact.slice(0, 157)}...` : compact);
}

function decodeTransportText(data: string | ArrayBuffer): string {
  return typeof data === "string" ? data : new TextDecoder().decode(data);
}

function requireArrayBuffer(data: string | ArrayBuffer): ArrayBuffer {
  if (data instanceof ArrayBuffer) return data;
  throw new Error("Binary WebSocket frame did not contain bytes");
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function unref(timer: unknown): void {
  if (typeof timer === "object" && timer !== null && "unref" in timer) {
    (timer as { unref: () => void }).unref();
  }
}
