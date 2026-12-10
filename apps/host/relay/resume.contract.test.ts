import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { CipherState } from "../../../packages/crypto/vendor/paseo-e2ee/noise/cipher-state.ts";
import { deriveServerId } from "../../../packages/crypto/relay-server-proof.ts";
import { openRelayChannel, RelayResumeRefusedError } from "../../../packages/mux/relay-channel.ts";
import type { RelayChannel, RelaySocket } from "../../../packages/mux/relay-channel.ts";
import type { RelayDevice, RelayDeviceStore } from "../../../packages/mux/relay-device.ts";
import { exportPublicKey, generateKeyPair, openDaemonCarrier } from "../../../packages/mux/relay-e2ee.ts";
import type { Transport } from "../../../packages/mux/relay-e2ee.ts";
import type { WsStream } from "../../../packages/mux/relay-mux-engine.ts";
import { E2EE_RESUME } from "../../../packages/mux/relay-mux.ts";
import type { RelayOffer } from "../../../packages/mux/relay-offer.ts";
import { nextResumeStep, RESUME_ANSWER_MS, RESUME_CONFIRM_MS, RESUME_WINDOW_MS } from "../../../packages/mux/relay-resume.ts";
import type { AttemptReport, ClientResumeAttempt, SuspensionUse } from "../../../packages/mux/relay-resume.ts";
import { RESUME_STALE_GENERATION, RESUME_UNKNOWN_SESSION } from "../../../packages/crypto/resume-keys.ts";
import { ResumeTable } from "./resume.ts";
import type { ResumeEvent } from "./resume.ts";
import { RelaySession } from "./session.ts";
import { bounded, deferred, relayDevice, relayFixture, TestClock } from "./test-helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

const DIRECT = "ws://192.168.1.20:7444";
/** Every wait here is for an event that comes in a few microtasks: well inside bun's own 5 s per test, so a stuck one names itself. */
const WAIT = 3_000;
type Direction = "toPc" | "toPhone";

interface TapPlan {
  /** `manual`: the carrier's `assigned` waits for `assign()`, as a direct socket that is slow to open. */
  readonly assigned?: "auto" | "manual";
  /** What the relay's `assigned` says of the PC; absent from an older relay. */
  readonly pcOnline?: boolean;
  /** The app named the socket: it reads OPEN before its `assigned`. */
  readonly named?: boolean;
  /** Set on the tap before its socket is handed to the client. */
  readonly setup?: (tap: Tap) => void;
}

/** What a tap does with one message: deliver it, keep it until `release`, drop it, or deliver it twice. */
type TapVerdict = "pass" | "hold" | "swallow" | "twice";

/**
 * One carrier between the phone's socket and the PC's end, as a relay or a direct carrier joins them. Every message
 * is delivered in a later microtask, in order. A direction can hold (kept until `release`) or swallow what passes,
 * texts and records apart, and the tap counts both.
 */
class Tap {
  readonly texts: { readonly from: "phone" | "pc"; readonly text: string }[] = [];
  readonly records: Record<Direction, number> = { toPc: 0, toPhone: 0 };
  readonly hold: Record<Direction, boolean> = { toPc: false, toPhone: false };
  readonly holdRecords: Record<Direction, boolean> = { toPc: false, toPhone: false };
  readonly swallow: Record<Direction, boolean> = { toPc: false, toPhone: false };
  readonly swallowTexts: Record<Direction, boolean> = { toPc: false, toPhone: false };
  readonly kept: Record<Direction, (string | ArrayBuffer)[]> = { toPc: [], toPhone: [] };
  phoneOpen = true;
  pcOpen = true;
  named: boolean;
  pcClosedWith: number | undefined;
  /** Decides each message before the hold and swallow flags do. */
  rule: ((direction: Direction, data: string | ArrayBuffer) => TapVerdict | undefined) | undefined;
  /** Runs after a message was let through, in the same turn: a later microtask follows its delivery. */
  afterPass: ((direction: Direction, data: string | ArrayBuffer) => void) | undefined;
  /** The phone's close never reaches the PC: the client noticed the loss first. */
  deafPc = false;
  /** A close began: nothing more is sent, and what was on its way is still delivered before it. */
  private ending = false;
  private listener: RelaySocket["onmessage"] = null;
  private assignedSent = false;
  readonly phone: RelaySocket;
  readonly pc: Transport;

  constructor(readonly route: "relay" | "direct", private readonly plan: TapPlan) {
    this.named = plan.named ?? true;
    const tap = this;
    this.phone = {
      binaryType: "arraybuffer",
      get readyState() { return tap.phoneOpen && !tap.ending ? (tap.named ? 1 : 0) : 3; },
      send: (data) => {
        if (!this.phoneOpen || this.ending) throw new Error("Tap socket closed");
        this.pass("toPc", data);
      },
      close: () => this.end("phone"),
      get onmessage() { return tap.listener; },
      set onmessage(handler) {
        tap.listener = handler;
        if (handler && plan.assigned !== "manual") tap.assign();
      },
      onclose: null, onerror: null,
    };
    this.pc = {
      send: (data) => { this.pass("toPhone", data); },
      close: (code = 1000) => { this.pcClosedWith ??= code; this.end("pc"); },
      onmessage: null, onclose: null, onerror: null,
    };
  }

  /** The carrier's `assigned`, once. */
  assign(): void {
    if (this.assignedSent) return;
    this.assignedSent = true;
    this.named = true;
    const assigned = JSON.stringify({ type: "assigned", connection_id: "0".repeat(32), ...this.plan.pcOnline === undefined ? {} : { pc_online: this.plan.pcOnline } });
    queueMicrotask(() => { if (this.phoneOpen) this.listener?.(new MessageEvent("message", { data: assigned })); });
  }

  /** A frame on the phone's socket, as the carrier delivers it. */
  deliverToPhone(data: string | ArrayBuffer): void {
    queueMicrotask(() => { if (this.phoneOpen) this.listener?.(new MessageEvent("message", { data })); });
  }

  /** The first text the phone sent, parsed. */
  get opening(): { type?: string } | undefined {
    const first = this.texts.find((text) => text.from === "phone");
    return first && JSON.parse(first.text);
  }

  textsFrom(from: "phone" | "pc"): string[] { return this.texts.filter((text) => text.from === from).map((text) => text.text); }

  /** Delivers what was kept for `direction` and matches `which`, and keeps holding the rest. */
  releaseWhere(direction: Direction, which: (data: string | ArrayBuffer) => boolean): void {
    const kept = this.kept[direction].splice(0);
    for (const data of kept) {
      if (which(data)) this.deliver(direction, data);
      else this.kept[direction].push(data);
    }
  }

  release(direction: Direction): void {
    this.hold[direction] = false;
    this.holdRecords[direction] = false;
    for (const data of this.kept[direction].splice(0)) this.deliver(direction, data);
  }

  /** The PC's side alone went: its end hears a close, and the phone's socket hears nothing yet. */
  pcGone(): void {
    const open = this.pcOpen;
    this.pcOpen = false;
    queueMicrotask(() => { if (open) this.pc.onclose?.(1001, "client gone"); });
  }

  /** The phone's side alone went: its socket hears a close, and the PC's end hears nothing. */
  phoneGone(): void {
    if (this.ending) return;
    this.ending = true;
    queueMicrotask(() => {
      const open = this.phoneOpen;
      this.phoneOpen = false;
      if (open) this.phone.onclose?.(new CloseEvent("close", { code: 1006, reason: "" }));
    });
  }

  /** The network under this carrier went: both ends hear a close. */
  cut(): void {
    this.end("network");
  }

  private pass(direction: Direction, data: string | ArrayBuffer): void {
    if (this.ending) return;
    if (typeof data === "string") this.texts.push({ from: direction === "toPc" ? "phone" : "pc", text: data });
    else this.records[direction]++;
    const verdict = this.rule?.(direction, data);
    if (verdict === "swallow") return;
    if (verdict === "hold") { this.kept[direction].push(data); return; }
    if (verdict === undefined) {
      if (typeof data === "string" ? this.swallowTexts[direction] : this.swallow[direction]) return;
      if (this.hold[direction] || typeof data !== "string" && this.holdRecords[direction]) { this.kept[direction].push(data); return; }
    }
    this.deliver(direction, data);
    if (verdict === "twice") this.deliver(direction, data);
    this.afterPass?.(direction, data);
  }

  private deliver(direction: Direction, data: string | ArrayBuffer): void {
    queueMicrotask(() => {
      if (direction === "toPc") { if (this.pcOpen) void this.pc.onmessage?.({ data, isBinary: typeof data !== "string" }); }
      else if (this.phoneOpen) this.listener?.(new MessageEvent("message", { data }));
    });
  }

  private end(by: "phone" | "pc" | "network"): void {
    if (this.ending) return;
    this.ending = true;
    queueMicrotask(() => {
      const phone = this.phoneOpen;
      const pc = this.pcOpen;
      this.phoneOpen = false;
      this.pcOpen = false;
      if (pc && by !== "pc" && !(by === "phone" && this.deafPc)) this.pc.onclose?.(1001, "client gone");
      if (phone && by !== "phone") this.phone.onclose?.(new CloseEvent("close", { code: 1012, reason: "server gone" }));
      else if (phone) this.phone.onclose?.(new CloseEvent("close", { code: 4000, reason: "" }));
      if (pc && by === "pc") this.pc.onclose?.(this.pcClosedWith ?? 1000, "");
    });
  }
}

async function setup({ windowMs = RESUME_WINDOW_MS, resumable = true }: { windowMs?: number; resumable?: boolean } = {}) {
  const fixture = relayFixture();
  cleanup.push(() => fixture.close());
  const device = await relayDevice(fixture);
  const keys = generateKeyPair();
  const offer: RelayOffer = { v: 1, server_id: deriveServerId(keys.publicKey), server_public_key: exportPublicKey(keys.publicKey), relay: "wss://relay.ovis.example" };
  let saved: RelayDevice | undefined = { server_id: offer.server_id, device_id: device.id, private_key: device.keys.privateKey,
    public_spki: device.publicKey, label: "Phone", server_public_key: offer.server_public_key, relay: offer.relay };
  const store: RelayDeviceStore = {
    get: async () => saved, update: async (_id, change) => (saved = change(saved)),
    list: async () => saved ? [saved] : [], remove: async () => { saved = undefined; },
  };
  const clock = new TestClock();
  const events: ResumeEvent[] = [];
  const listeners = new Set<(event: ResumeEvent) => void>();
  const table = new ResumeTable({ clock, windowMs, observe: (event) => { events.push(event); for (const listener of listeners) listener(event); } });
  const sessions: RelaySession[] = [];
  const taps: Tap[] = [];
  const plans: TapPlan[] = [];
  let wsOpens = 0;
  let pcStream: WsStream | undefined;
  const pcRead: string[] = [];
  const readWaiters = new Set<() => void>();
  const streamOpened = deferred<void>();
  const sessionClosed = deferred<void>();

  /** The PC's end of a carrier, as its link serves one: the first message decides between a resume and a hello. */
  const serve = (transport: Transport): void => {
    let ask: Uint8Array | undefined;
    let session: RelaySession | undefined;
    const early: (string | ArrayBuffer)[] = [];
    void openDaemonCarrier(transport, {
      daemonKeyPair: keys, onResumeKey: (key) => { ask = key; },
      events: { onmessage: (data) => { if (session) session.receive(data); else early.push(data); } },
      onResume: (text) => table.request(text, transport),
    }).then((channel) => {
      if (!channel) return;
      session = new RelaySession({
        channel, services: fixture.app.context.services, port: fixture.app.port, serverId: offer.server_id,
        serverVersion: "0.5.17", minSupportedClient: "0.4.20", routingOverhead: 0, maxWireMessageBytes: 256 * 1024, clock,
        resumeTable: table, ...ask ? { resumeKey: ask } : {},
        onClose: () => sessionClosed.resolve(),
        onWs: (stream) => {
          wsOpens++;
          pcStream = stream;
          stream.onMessage = (message) => {
            pcRead.push(typeof message === "string" ? message : new TextDecoder().decode(message));
            for (const waiter of readWaiters) waiter();
          };
          stream.accept();
          streamOpened.resolve();
        },
      });
      sessions.push(session);
      for (const data of early.splice(0)) session.receive(data);
    }, () => {});
  };

  const socket = (url: string): RelaySocket => {
    const plan = plans.shift() ?? {};
    const tap = new Tap(url.startsWith("ws://") ? "direct" : "relay", plan);
    plan.setup?.(tap);
    taps.push(tap);
    serve(tap.pc);
    return tap.phone;
  };

  const lost: number[] = [];
  let lostWaiter: (() => void) | undefined;
  const open = async (): Promise<RelayChannel> => {
    const channel = await bounded(openRelayChannel(offer, { store, socket, resumable, clock, onCarrierLost: () => { lost.push(clock.now()); lostWaiter?.(); } }), WAIT, "the phone's channel");
    cleanup.push(() => channel.close());
    return channel;
  };
  const channel = await open();
  const lines: string[] = [];
  const lineWaiters = new Set<() => void>();
  const stream = channel.mux.openWs({ target: "/ws", headers: [], protocols: [] });
  stream.onMessage = (message) => {
    lines.push(typeof message === "string" ? message : new TextDecoder().decode(message));
    for (const waiter of lineWaiters) waiter();
  };
  await bounded(streamOpened.promise, WAIT, "the PC's WS stream");

  const harness = {
    fixture, device, offer, store, clock, table, events, sessions, taps, plans, channel, lines, lost, stream, socket, open,
    get session(): RelaySession { return sessions[0]!; },
    get wsOpens() { return wsOpens; },
    /** The first session closed. */
    sessionClosed: sessionClosed.promise,
    get pcRead() { return pcRead; },
    /** The PC's pane prints line `n`. */
    print(...numbers: number[]) { for (const n of numbers) pcStream!.send(`line ${n}`); },
    /** Resolves once the phone read line `n`. */
    async line(n: number): Promise<void> {
      const want = `line ${n}`;
      if (lines.includes(want)) return;
      const seen = deferred<void>();
      const waiter = () => { if (lines.includes(want)) seen.resolve(); };
      lineWaiters.add(waiter);
      try { await bounded(seen.promise, WAIT, `line ${n} at the phone`); } finally { lineWaiters.delete(waiter); }
    },
    /** Both engines have nothing left to send, receipts included. */
    async quiet(): Promise<void> {
      for (let budget = 100; !channel.mux.senderIdle || !harness.session.mux.senderIdle; ) {
        if (--budget === 0) throw new Error("Relay senders did not quiesce");
        await bounded(Promise.all([channel.mux.flush(), harness.session.mux.flush()]), WAIT, "both senders idle");
      }
    },
    /** Resolves once the PC's pane read `text` from the phone. */
    async read(text: string): Promise<void> {
      if (pcRead.includes(text)) return;
      const seen = deferred<void>();
      const waiter = () => { if (pcRead.includes(text)) seen.resolve(); };
      readWaiters.add(waiter);
      try { await bounded(seen.promise, WAIT, `${text} at the PC`); } finally { readWaiters.delete(waiter); }
    },
    /** The next PC event of `type` (subscribe before you act). */
    next<T extends ResumeEvent["type"]>(type: T, match: (event: Extract<ResumeEvent, { type: T }>) => boolean = () => true): Promise<Extract<ResumeEvent, { type: T }>> {
      const found = deferred<Extract<ResumeEvent, { type: T }>>();
      const listener = (event: ResumeEvent): void => {
        if (event.type === type && match(event as Extract<ResumeEvent, { type: T }>)) { listeners.delete(listener); found.resolve(event as Extract<ResumeEvent, { type: T }>); }
      };
      listeners.add(listener);
      return bounded(found.promise, WAIT, `the PC's ${type} event`);
    },
    /** Cuts the live carrier and waits until both ends hold the session. */
    async cut(tap = taps.at(-1)!): Promise<void> {
      const suspended = harness.next("suspended");
      const kept = deferred<void>();
      lostWaiter = () => kept.resolve();
      tap.cut();
      await suspended;
      await bounded(kept.promise, WAIT, "the phone keeping its channel");
    },
    attempt(kind: "every" | "direct" = "every"): ClientResumeAttempt {
      const attempt = channel.resume?.attempt(clock.now(), kind);
      if (!attempt) throw new Error("No attempt");
      return attempt;
    },
    /** A lane of `attempt`: the relay, or the direct carrier. */
    lane(attempt: ClientResumeAttempt, plan: TapPlan & { direct?: boolean } = {}): Promise<RelayChannel> {
      plans.push(plan);
      const lane = openRelayChannel(offer, { store, socket, resume: attempt, ...plan.direct ? { direct: DIRECT } : {} });
      lane.catch(() => {});
      return lane;
    },
    get helloCarriers() { return taps.filter((tap) => tap.opening?.type === "e2ee_hello").length; },
    get resumeCarriers() { return taps.filter((tap) => tap.opening?.type === "e2ee_resume").length; },
    inspect() { return table.inspect(harness.session); },
    /** A carrier with nobody but the test on its phone end: what it sends and what the PC answers. */
    raw(): { tap: Tap; read: string[]; send(text: string): void; answered: Promise<string> } {
      const tap = new Tap("relay", {});
      taps.push(tap);
      serve(tap.pc);
      const read: string[] = [];
      const answered = deferred<string>();
      tap.phone.onmessage = (event) => {
        if (typeof event.data === "string" && !event.data.includes("\"assigned\"")) { read.push(event.data); answered.resolve(event.data); }
      };
      return { tap, read, send: (text) => tap.phone.send(text), answered: bounded(answered.promise, WAIT, "the PC's answer on a raw carrier") };
    },
  };
  return harness;
}

/** Takes out of the clock every timer due at `at`, and returns their callbacks: the clock reaches `at` with them not run. */
function withhold(clock: TestClock, at: number): (() => void)[] {
  const callbacks: (() => void)[] = [];
  for (const [id, task] of clock.tasks) if (task.at === at) { clock.tasks.delete(id); callbacks.push(task.callback); }
  return callbacks;
}

const linesUpTo = (n: number): string[] => Array.from({ length: n }, (_, i) => `line ${i + 1}`);

describe("E-02 resume, real host session and the shared client channel", () => {
  it("resumes a cut session on a new carrier: one hello, one resume, no new stream, lines 1 to 8 once and in order", async () => {
    const h = await setup();
    expect(h.channel.resumable).toBe(true);
    expect(h.channel.server.features).toContain(E2EE_RESUME);
    h.print(1, 2, 3);
    await h.line(3);
    // lines 4 and 5 leave the PC and never reach the phone
    h.taps[0]!.hold.toPhone = true;
    h.print(4, 5);
    await h.cut();
    h.print(6, 7, 8);
    const resumed = await bounded(h.lane(h.attempt()), WAIT, "the resume");
    expect(resumed).toBe(h.channel);
    await h.line(8);
    expect(h.lines).toEqual(linesUpTo(8));
    expect(h.helloCarriers).toBe(1);
    expect(h.resumeCarriers).toBe(1);
    expect(h.wsOpens).toBe(1);
    expect(h.channel.carrierOpen).toBe(true);
  });

  it("Three resumes: the same session is cut and resumed three times, every line once, hello carriers still 1", async () => {
    const h = await setup();
    let n = 0;
    for (let round = 0; round < 3; round++) {
      h.print(++n, ++n);
      await h.line(n);
      h.taps.at(-1)!.hold.toPhone = true;
      h.print(++n);
      await h.cut();
      h.print(++n);
      await bounded(h.lane(h.attempt()), WAIT, `resume ${round + 1}`);
      await h.line(n);
    }
    expect(h.lines).toEqual(linesUpTo(n));
    expect(h.helloCarriers).toBe(1);
    expect(h.resumeCarriers).toBe(3);
    expect(h.wsOpens).toBe(1);
  });
});

type Harness = Awaited<ReturnType<typeof setup>>;
const settle = (lane: Promise<RelayChannel>): Promise<RelayChannel | Error> => lane.then((channel) => channel, (error: unknown) => error as Error);
const refusal = async (lane: Promise<RelayChannel>): Promise<number | undefined> => {
  const outcome = await bounded(settle(lane), WAIT, "the lane's end");
  return outcome instanceof RelayResumeRefusedError ? outcome.refusal : undefined;
};
const resumeText = (tap: Tap): string => tap.textsFrom("phone").find((text) => text.includes("\"e2ee_resume\""))!;
const answers = (tap: Tap): string[] => tap.textsFrom("pc").filter((text) => text.includes("\"e2ee_resumed\""));

/** Lines 1 to 3 arrive, then the carrier is cut and both ends hold the session. */
async function suspended(h: Harness): Promise<void> {
  h.print(1, 2, 3);
  await h.line(3);
  await h.cut();
}

describe("E-02 resume on the PC: the gate, the candidates and the carrier", () => {
  it("Replay (Sol m3): an authenticated old request gets 4010 while its secret is held, 4011 once it is erased, and changes nothing", async () => {
    const h = await setup();
    await suspended(h);
    // attempt 1: the answer never reaches the phone, so the PC holds an accept of generation 1 under the base
    const reply = h.next("unresolved");
    const firstAccept = h.next("accepted");
    const first = h.lane(h.attempt(), { setup: (tap) => { tap.swallowTexts.toPhone = true; } });
    await firstAccept;
    h.clock.advance(RESUME_CONFIRM_MS);
    await reply;
    await bounded(settle(first), WAIT, "attempt 1's end");
    // attempt 2: accepted, its receipt held, so the PC keeps the base and the pending candidate
    const accepted = h.next("accepted");
    const second = h.lane(h.attempt(), { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await accepted;
    const old = resumeText(h.taps.at(-2)!);
    const current = resumeText(h.taps.at(-1)!);
    const before = h.inspect();
    expect(before).toMatchObject({ accepted: 2, carrier: { gen: 2, confirmed: false } });
    for (const text of [current, old]) {
      const raw = h.raw();
      raw.send(text);
      expect(JSON.parse(await raw.answered)).toEqual({ type: "e2ee_resume_refused", v: 1, code: 4010, reason: "stale_generation" });
      expect(raw.tap.pcClosedWith).toBe(RESUME_STALE_GENERATION);
      expect(h.inspect()).toEqual(before);
    }
    // the receipt goes through: the resume is confirmed and the base erased
    const confirmed = h.next("confirmed");
    h.taps.find((tap) => tap.textsFrom("phone")[0] === current)!.release("toPc");
    await confirmed;
    await bounded(second, WAIT, "attempt 2's resume");
    const raw = h.raw();
    raw.send(current);
    expect(JSON.parse(await raw.answered).code).toBe(RESUME_UNKNOWN_SESSION);
    expect(h.inspect()).toMatchObject({ accepted: 2, carrier: { gen: 2, confirmed: true } });
    h.print(4);
    await h.line(4);
    expect(h.lines).toEqual(linesUpTo(4));
  });

  it("Unknown: a wrong tag far above, an unknown rid and a request past the window get 4011, accepted never moves, and a fresh channel follows", async () => {
    const h = await setup();
    await suspended(h);
    const probe = h.lane(h.attempt(), { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await h.next("accepted");
    const probeTap = h.taps.at(-1)!;
    const request = JSON.parse(resumeText(probeTap)) as Record<string, unknown>;
    for (const forged of [{ ...request, gen: 1000 }, { ...request, rid: "A".repeat(22) }]) {
      const raw = h.raw();
      raw.send(JSON.stringify(forged));
      expect(JSON.parse(await raw.answered).code).toBe(RESUME_UNKNOWN_SESSION);
      expect(h.inspect()?.accepted).toBe(1);
    }
    probeTap.cut();
    await bounded(settle(probe), WAIT, "the probe's end");
    h.clock.advance(RESUME_WINDOW_MS + 1);
    const late = h.lane(h.attempt());
    expect(await refusal(late)).toBe(RESUME_UNKNOWN_SESSION);
    expect(h.table.size).toBe(0);
    h.channel.close();
    const fresh = await h.open();
    expect(fresh).not.toBe(h.channel);
    expect(h.helloCarriers).toBe(2);
  });

  it("Reply lost (Sol B1): the answer never arrives, the confirm timer retires only the carrier, and the next attempt resumes under the base", async () => {
    const h = await setup();
    await suspended(h);
    const unresolved = h.next("unresolved");
    const firstAccept = h.next("accepted");
    const lost = h.lane(h.attempt(), { setup: (tap) => { tap.swallowTexts.toPhone = true; } });
    await firstAccept;
    h.clock.advance(RESUME_CONFIRM_MS);
    await unresolved;
    await bounded(settle(lost), WAIT, "attempt 1's end");
    h.clock.advance(RESUME_WINDOW_MS / 2 - RESUME_CONFIRM_MS);
    const accepted = h.next("accepted");
    h.print(4);
    await bounded(h.lane(h.attempt()), WAIT, "the resume");
    expect((await accepted).under).toBe("base");
    await h.line(4);
    expect(h.lines).toEqual(linesUpTo(4));
    expect(h.helloCarriers).toBe(1);
  });

  it("Confirm lost (Sol B1): the phone ratcheted and its receipt never arrived; the next attempt resumes under the pending candidate", async () => {
    const h = await setup();
    await suspended(h);
    h.stream.send("c1");
    const unresolved = h.next("unresolved");
    const taken = h.lane(h.attempt(), { setup: (tap) => { tap.swallow.toPc = true; tap.afterPass = (direction, data) => { if (direction === "toPhone" && typeof data === "string") queueMicrotask(() => tap.cut()); }; } });
    await unresolved;
    await bounded(settle(taken), WAIT, "attempt 1's end");
    h.clock.advance(RESUME_WINDOW_MS / 2);
    const accepted = h.next("accepted");
    h.print(4);
    await bounded(h.lane(h.attempt()), WAIT, "the resume");
    expect((await accepted).under).toBe("pending");
    await h.line(4);
    await h.read("c1");
    expect(h.pcRead.filter((text) => text === "c1")).toHaveLength(1);
    expect(h.lines).toEqual(linesUpTo(4));
    expect(h.helloCarriers).toBe(1);
  });
});

/** Every array of a session's resume secrets as they stand: the id, and each held candidate with its two MAC keys. */
function secretsOf(session: RelaySession): Uint8Array[] {
  const candidates = (session as unknown as { candidates?: Record<string, unknown> }).candidates;
  if (!candidates) return [];
  const held = (key: string): Uint8Array[] => {
    const secret = candidates[key] as { secret: Uint8Array; macs: { request: Uint8Array; answer: Uint8Array } } | null;
    return secret ? [secret.secret, secret.macs.request, secret.macs.answer] : [];
  };
  return [(candidates["root"] as { rid: Uint8Array }).rid, ...held("base"), ...held("pending")];
}
const zero = (arrays: readonly Uint8Array[]): boolean => arrays.every((bytes) => bytes.every((byte) => byte === 0));

describe("E-02 resume on the PC: deadlines and callbacks", () => {
  it.each([[0, "refused"], [-1, "accepted"]] as const)("Deadline gate (Sol2 M3), a suspended session %pms from its deadline with the timer withheld: %s", async (offset, expected) => {
    const h = await setup();
    await suspended(h);
    const deadline = h.inspect()!.deadline!;
    const secrets = secretsOf(h.session);
    withhold(h.clock, deadline);
    h.clock.advance(deadline + offset - h.clock.now());
    const lane = h.lane(h.attempt());
    if (expected === "accepted") {
      await bounded(lane, WAIT, "the resume a millisecond before the deadline");
      return;
    }
    expect(await refusal(lane)).toBe(RESUME_UNKNOWN_SESSION);
    expect(h.table.size).toBe(0);
    expect(secrets.length).toBeGreaterThan(0);
    expect(zero(secrets)).toBe(true);
  });

  it("Deadline gate (Sol2 M3), an unconfirmed carrier at the deadline: its confirming record ends the session, and the PC sends nothing", async () => {
    const h = await setup();
    await suspended(h);
    const deadline = h.inspect()!.deadline!;
    h.clock.advance(deadline - 1_000 - h.clock.now());
    const accepted = h.next("accepted");
    const lane = h.lane(h.attempt(), { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await accepted;
    const tap = h.taps.at(-1)!;
    withhold(h.clock, deadline);
    h.clock.advance(1_000);
    const ended = h.next("ended");
    tap.release("toPc");
    expect((await ended).why).toBe("deadline");
    expect(tap.records.toPhone).toBe(0);
    expect(h.events.some((event) => event.type === "confirmed")).toBe(false);
    await bounded(settle(lane), WAIT, "the lane's end");
    expect(await refusal(h.lane(h.attempt()))).toBe(RESUME_UNKNOWN_SESSION);
  });

  it("Deadline gate (Sol2 M3), an unconfirmed carrier at its cutoff: the carrier goes, both candidates stay, and a newer request resumes", async () => {
    const h = await setup();
    await suspended(h);
    const deadline = h.inspect()!.deadline!;
    h.clock.advance(1_000);
    const attempt = h.attempt();
    // the accept a millisecond after the attempt began: its cutoff is apart from the attempt's deadline
    h.clock.advance(1);
    const accepted = h.next("accepted");
    const lane = h.lane(attempt, { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await accepted;
    const tap = h.taps.at(-1)!;
    withhold(h.clock, h.clock.now() + RESUME_CONFIRM_MS);
    withhold(h.clock, attempt.deadline);
    h.clock.advance(RESUME_CONFIRM_MS);
    const unresolved = h.next("unresolved");
    tap.release("toPc");
    await unresolved;
    expect(tap.records.toPhone).toBe(0);
    expect(h.inspect()).toMatchObject({ deadline, carrier: undefined });
    await bounded(settle(lane), WAIT, "the lane's end");
    const next = h.next("accepted");
    await bounded(h.lane(h.attempt()), WAIT, "the resume under the pending candidate");
    expect((await next).under).toBe("pending");
  });

  it("Fixed deadline (Sol B1): three accepts left unconfirmed never move the deadline, and the gate refuses 1 ms after it", async () => {
    const h = await setup();
    await suspended(h);
    const start = h.clock.now();
    const deadline = h.inspect()!.deadline!;
    expect(deadline).toBe(start + RESUME_WINDOW_MS);
    withhold(h.clock, deadline);
    for (const at of [10_000, 25_000, 40_000]) {
      h.clock.advance(start + at - h.clock.now());
      const accepted = h.next("accepted");
      const lane = h.lane(h.attempt(), { setup: (tap) => { tap.holdRecords.toPc = true; } });
      await accepted;
      h.clock.advance(RESUME_ANSWER_MS);
      await bounded(settle(lane), WAIT, `the attempt at ${at} ms`);
      expect(h.inspect()?.deadline).toBe(deadline);
    }
    h.clock.advance(deadline - 1 - h.clock.now());
    expect(h.inspect()).toBeDefined();
    h.clock.advance(2);
    expect(await refusal(h.lane(h.attempt()))).toBe(RESUME_UNKNOWN_SESSION);
  });

  it("Fixed deadline (Sol B1): when the phone noticed the loss first, the accept on the live session sets the deadline to the accept plus the window", async () => {
    const h = await setup();
    h.print(1);
    await h.line(1);
    h.taps[0]!.deafPc = true;
    h.channel.suspend?.();
    h.clock.advance(7_000);
    const accepted = h.next("accepted");
    const lane = h.lane(h.attempt(), { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await accepted;
    expect(h.inspect()?.deadline).toBe(h.clock.now() + RESUME_WINDOW_MS);
    h.taps.at(-1)!.release("toPc");
    await bounded(lane, WAIT, "the resume");
  });

  it("Stale callbacks (Sol B1): the late close and the due timer of an older carrier leave the newer one attached, with one retirement and no second deadline", async () => {
    const h = await setup();
    await suspended(h);
    const acceptOld = h.next("accepted");
    const old = h.lane(h.attempt(), { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await acceptOld;
    const oldTap = h.taps.at(-1)!;
    // at 4 s the phone loses that carrier without the PC hearing of it, and its next attempt is accepted on another
    h.clock.advance(4_000);
    oldTap.phoneGone();
    await bounded(settle(old), WAIT, "the older attempt's end");
    const acceptNew = h.next("accepted");
    const lane = h.lane(h.attempt(), { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await acceptNew;
    const newTap = h.taps.at(-1)!;
    h.clock.advance(1_000);
    expect(h.inspect()?.carrier).toEqual({ gen: 2, confirmed: false });
    oldTap.pc.onclose?.(1001, "late close");
    expect(h.inspect()?.carrier).toEqual({ gen: 2, confirmed: false });
    const confirmed = h.next("confirmed");
    newTap.release("toPc");
    await confirmed;
    await bounded(lane, WAIT, "the resume on the newer carrier");
    expect(h.inspect()?.carrier).toEqual({ gen: 2, confirmed: true });
    expect(h.events.filter((event) => event.type === "retired")).toHaveLength(1);
    expect(h.events.filter((event) => event.type === "suspended")).toHaveLength(1);
  });

  it("Stale callbacks (Sol3 m1): a confirm timer's callback taken before the confirmation does nothing after it; a real close then starts a new suspension", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    h.clock.advance(1);
    const accepted = h.next("accepted");
    const lane = h.lane(attempt, { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await accepted;
    const tap = h.taps.at(-1)!;
    const [timer] = withhold(h.clock, h.clock.now() + RESUME_CONFIRM_MS);
    const confirmed = h.next("confirmed");
    tap.release("toPc");
    await confirmed;
    await bounded(lane, WAIT, "the resume");
    const records = tap.records.toPhone;
    timer!();
    expect(h.inspect()).toMatchObject({ deadline: undefined, carrier: { gen: 1, confirmed: true } });
    expect(tap.records.toPhone).toBe(records);
    const again = h.next("suspended");
    tap.cut();
    expect((await again).deadline).toBe(h.clock.now() + RESUME_WINDOW_MS);
  });

  it("Stale expiry callback (Sol2 M3): the first suspension's expiry, called after a resume and a second suspension, ends nothing", async () => {
    const h = await setup();
    await suspended(h);
    const start = h.clock.now();
    const [expiry] = withhold(h.clock, h.inspect()!.deadline!);
    h.clock.advance(10_000);
    await bounded(h.lane(h.attempt()), WAIT, "the resume at 10 s");
    h.clock.advance(10_000);
    await h.cut();
    h.clock.advance(start + 61_000 - h.clock.now());
    expiry!();
    expect(h.inspect()).toBeDefined();
    h.clock.advance(9_000);
    await bounded(h.lane(h.attempt()), WAIT, "the resume at 70 s");
  });

  it("Nothing before confirmation (Sol M1): the PC sends no record on a resumed carrier before the phone's first record, then everything once", async () => {
    const h = await setup();
    await suspended(h);
    h.print(4, 5);
    const accepted = h.next("accepted");
    const lane = h.lane(h.attempt(), { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await accepted;
    const tap = h.taps.at(-1)!;
    expect(tap.records.toPhone).toBe(0);
    tap.release("toPc");
    await bounded(lane, WAIT, "the resume");
    await h.line(5);
    expect(h.lines).toEqual(linesUpTo(5));
  });

  it("Proof when idle (Sol2 M2): with nothing to send, the PC's first record after the receipt is its proof, and the phone resumes on it", async () => {
    const h = await setup();
    h.print(1);
    await h.line(1);
    await h.quiet();
    await h.cut();
    await bounded(h.lane(h.attempt()), WAIT, "the resume");
    expect(h.taps.at(-1)!.records.toPhone).toBe(1);
  });

  it("Repeated request and answer (Sol m3): the same request on the accepted carrier gets the same answer bytes and nothing else; the phone installs once", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    h.clock.advance(1);
    const accepted = h.next("accepted");
    const lane = h.lane(attempt, { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await accepted;
    const tap = h.taps.at(-1)!;
    const cutoff = h.clock.now() + RESUME_CONFIRM_MS;
    const timers = [...h.clock.tasks.values()].filter((task) => task.at === cutoff).length;
    void tap.pc.onmessage?.({ data: resumeText(tap), isBinary: false });
    expect(answers(tap)).toHaveLength(2);
    expect(answers(tap)[1]).toBe(answers(tap)[0]);
    expect(h.inspect()?.accepted).toBe(1);
    expect([...h.clock.tasks.values()].filter((task) => task.at === cutoff)).toHaveLength(timers);
    tap.release("toPc");
    await bounded(lane, WAIT, "the resume");
    // a second install would count from nonce 0 again under the same key: the PC would refuse the next record
    h.stream.send("c1");
    await h.read("c1");
    h.print(4);
    await h.line(4);
  });

  it.each(["cutoff", "deadline"] as const)("Repeated request and answer (Sol3 m2): a repeat handled at the %s draws no answer", async (at) => {
    const h = await setup();
    await suspended(h);
    const deadline = h.inspect()!.deadline!;
    if (at === "deadline") h.clock.advance(deadline - 1_000 - h.clock.now());
    const attempt = h.attempt();
    h.clock.advance(1);
    const accepted = h.next("accepted");
    void h.lane(attempt, { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await accepted;
    const tap = h.taps.at(-1)!;
    const cutoff = h.clock.now() + RESUME_CONFIRM_MS;
    withhold(h.clock, cutoff);
    withhold(h.clock, attempt.deadline);
    withhold(h.clock, deadline);
    h.clock.advance((at === "cutoff" ? cutoff : deadline) - h.clock.now());
    const outcome = h.next(at === "cutoff" ? "unresolved" : "ended");
    void tap.pc.onmessage?.({ data: resumeText(tap), isBinary: false });
    await outcome;
    expect(answers(tap)).toHaveLength(1);
    if (at === "cutoff") expect(h.inspect()).toMatchObject({ accepted: 1, carrier: undefined });
    else expect(h.table.size).toBe(0);
  });

  it("Revoked: revoking the device while suspended ends the session at once, zeroes its secrets, and a resume gets 4011", async () => {
    const h = await setup();
    await suspended(h);
    const secrets = secretsOf(h.session);
    h.fixture.app.context.services.devices.revoke(h.device.id);
    expect(h.table.size).toBe(0);
    expect(zero(secrets)).toBe(true);
    expect(await refusal(h.lane(h.attempt()))).toBe(RESUME_UNKNOWN_SESSION);
  });

  it("Wipes (Sol M1): every way a session ends zeroes its secrets: the deadline's timer, impossible counts, and an internal failure", async () => {
    const byTimer = await setup();
    await suspended(byTimer);
    const timerSecrets = secretsOf(byTimer.session);
    const ended = byTimer.next("ended");
    byTimer.clock.advance(RESUME_WINDOW_MS);
    expect((await ended).why).toBe("deadline");
    expect(zero(timerSecrets)).toBe(true);

    const byCounts = await setup();
    await suspended(byCounts);
    const countSecrets = secretsOf(byCounts.session);
    // a request with a valid tag that says the phone received more than the PC ever sent
    const impossible = byCounts.channel.resume!.keys.attempt()!.lane({ received: 1_000_000n, submitted: 0n }).request;
    const raw = byCounts.raw();
    const gone = byCounts.next("ended");
    raw.send(impossible);
    expect(JSON.parse(await raw.answered).code).toBe(RESUME_UNKNOWN_SESSION);
    expect((await gone).why).toBe("counts");
    expect(zero(countSecrets)).toBe(true);

    const byFailure = await setup();
    await suspended(byFailure);
    const failureSecrets = secretsOf(byFailure.session);
    byFailure.session.close("internal_error");
    expect(byFailure.table.size).toBe(0);
    expect(zero(failureSecrets)).toBe(true);
  });
});

const isRecord = (data: string | ArrayBuffer): boolean => typeof data !== "string";
const isAnswer = (data: string | ArrayBuffer): boolean => typeof data === "string" && data.includes("\"e2ee_resumed\"");

/** What the attempt rule says after `report`, with this harness's window and every generation left. */
function after(h: Harness, report: AttemptReport, used: SuspensionUse = { misses: 0, recovery: false }) {
  return nextResumeStep({ last: report, used, windowOver: h.channel.resume!.windowOver(h.clock.now()), genLeft: true, mayResume: true });
}

/**
 * A relay lane that lets the PC's genuine answer through and drops every record the phone sends after it; with
 * `close`, the relay then closes the phone's side at once. `receipt` resolves when the phone's receipt reached the tap.
 */
function dropping(close: boolean, pcOnline?: boolean): TapPlan & { receipt: Promise<void> } {
  const receipt = deferred<void>();
  return {
    receipt: receipt.promise, ...pcOnline === undefined ? {} : { pcOnline },
    setup: (tap) => {
      tap.rule = (direction, data) => {
        if (direction !== "toPc" || !isRecord(data)) return undefined;
        receipt.resolve();
        if (close) queueMicrotask(() => tap.cut());
        return "swallow";
      };
    },
  };
}

describe("E-02 resume in the shared client: whose message it is, the one deadline, the provisional carrier", () => {
  it("Stale answer (Sol4 M2), a repeat after the proof: the copy handled at the deadline is dropped, and the live carrier and its counter stand", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    withhold(h.clock, attempt.deadline);
    h.clock.advance(1);
    let copies = 0;
    const confirmed = h.next("confirmed");
    const lane = h.lane(attempt, { setup: (tap) => {
      tap.rule = (direction, data) => {
        // the relay repeats the request, so the PC repeats its cached answer; the second copy and the proof wait
        if (direction === "toPc" && typeof data === "string") return "twice";
        if (direction === "toPhone" && isAnswer(data)) return ++copies === 1 ? "pass" : "hold";
        return direction === "toPhone" && isRecord(data) ? "hold" : undefined;
      };
    } });
    await confirmed;
    const tap = h.taps.at(-1)!;
    h.clock.advance(attempt.deadline - 1 - h.clock.now());
    tap.releaseWhere("toPhone", isRecord);
    await bounded(lane, WAIT, "the resume 1 ms before the deadline");
    h.clock.advance(1);
    // the held copy, then whatever was held behind it, in the order it came
    tap.rule = undefined;
    tap.release("toPhone");
    h.stream.send("c1");
    await h.read("c1");
    expect(h.channel.carrierOpen).toBe(true);
    expect((await attempt.report).proven).toBe(true);
    expect(copies).toBe(2);
  });

  it("Stale answer (Sol4 M2), the copy while provisional at the deadline: dropped as a repeat, and the attempt ends by its deadline, not by the copy", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    withhold(h.clock, attempt.deadline);
    h.clock.advance(1);
    let copies = 0;
    const confirmed = h.next("confirmed");
    const lane = h.lane(attempt, { setup: (tap) => {
      tap.rule = (direction, data) => {
        if (direction === "toPc" && typeof data === "string") return "twice";
        if (direction === "toPhone" && isAnswer(data)) return ++copies === 1 ? "pass" : "hold";
        return direction === "toPhone" && isRecord(data) ? "hold" : undefined;
      };
    } });
    await confirmed;
    const tap = h.taps.at(-1)!;
    h.clock.advance(attempt.deadline - h.clock.now());
    expect(attempt.phase).toBe("provisional");
    // the copy first, then the proof, as they came: the copy is a repeat, and only the proof's gate ends the attempt
    expect(tap.kept.toPhone.findIndex(isAnswer)).toBeLessThan(tap.kept.toPhone.findIndex(isRecord));
    tap.release("toPhone");
    expect(await bounded(settle(lane), WAIT, "the lane's end")).toBeInstanceOf(Error);
    expect((await attempt.report).proven).toBe(false);
  });

  it("Stale answer (Sol4 M2), an old attempt's answer and refusal handed to its lane change nothing in the attempt that is current", async () => {
    const h = await setup();
    await suspended(h);
    const holdTexts = (tap: Tap): void => { tap.rule = (direction, data) => direction === "toPhone" && typeof data === "string" ? "hold" : undefined; };
    const oldAccept = h.next("accepted");
    const oldLane = h.lane(h.attempt(), { setup: holdTexts });
    await oldAccept;
    const oldTap = h.taps.at(-1)!;
    h.clock.advance(RESUME_ANSWER_MS);
    await bounded(settle(oldLane), WAIT, "the old attempt's end");
    const held = oldTap.kept.toPhone[0] as string;
    const current = h.attempt();
    const deadline = current.deadline;
    const accepted = h.next("accepted");
    const lane = h.lane(current, { setup: holdTexts });
    await accepted;
    const tap = h.taps.at(-1)!;
    oldTap.phone.onmessage?.(new MessageEvent("message", { data: held }));
    oldTap.phone.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "e2ee_resume_refused", v: 1, code: 4011, reason: "unknown_session" }) }));
    expect(oldTap.records.toPc + tap.records.toPc).toBe(0);
    expect(current.phase).toBe("open");
    expect(current.deadline).toBe(deadline);
    tap.release("toPhone");
    await bounded(lane, WAIT, "the current attempt's resume");
    expect(h.helloCarriers).toBe(1);
  });

  it.each([[0, "a miss"], [-1, "taken"]] as const)("Attempt deadline gate (Sol3 M3), an answer delivered %pms from the deadline with the timer withheld: %s", async (offset, expected) => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    withhold(h.clock, attempt.deadline);
    h.clock.advance(1);
    const accepted = h.next("accepted");
    const lane = h.lane(attempt, { setup: (tap) => { tap.hold.toPhone = true; } });
    await accepted;
    const tap = h.taps.at(-1)!;
    h.clock.advance(attempt.deadline + offset - h.clock.now());
    tap.release("toPhone");
    if (expected === "taken") {
      await bounded(lane, WAIT, "the resume");
      expect(tap.records.toPc).toBeGreaterThan(0);
      return;
    }
    expect(await bounded(settle(lane), WAIT, "the lane's end")).toBeInstanceOf(Error);
    expect(tap.records.toPc).toBe(0);
    const next = h.next("accepted");
    await bounded(h.lane(h.attempt()), WAIT, "the next attempt's resume");
    expect((await next).under).toBe("base");
  });

  it.each([[0, "a miss"], [-1, "taken"]] as const)("Attempt deadline gate (Sol3 M3), a proof delivered %pms from the deadline with the timer withheld: %s", async (offset, expected) => {
    const h = await setup();
    await suspended(h);
    h.stream.send("k1");
    const attempt = h.attempt();
    withhold(h.clock, attempt.deadline);
    h.clock.advance(1);
    const confirmed = h.next("confirmed");
    const lane = h.lane(attempt, { setup: (tap) => { tap.holdRecords.toPhone = true; } });
    await confirmed;
    const tap = h.taps.at(-1)!;
    h.clock.advance(attempt.deadline + offset - h.clock.now());
    tap.release("toPhone");
    if (expected === "taken") {
      await bounded(lane, WAIT, "the resume");
      await h.read("k1");
      return;
    }
    expect(await bounded(settle(lane), WAIT, "the lane's end")).toBeInstanceOf(Error);
    expect(tap.records.toPc).toBe(1);
    expect(h.channel.carrierOpen).toBe(false);
    expect(h.pcRead).not.toContain("k1");
    await bounded(h.lane(h.attempt()), WAIT, "the next attempt's resume");
    await h.read("k1");
    expect(h.pcRead.filter((text) => text === "k1")).toHaveLength(1);
  });

  it("Proof lost (Sol2 M2): the PC confirmed and its proof never arrived; the phone's next attempt resumes under the PC's one secret", async () => {
    const h = await setup();
    await suspended(h);
    const confirmed = h.next("confirmed");
    const lane = h.lane(h.attempt(), { setup: (tap) => { tap.swallow.toPhone = true; } });
    await confirmed;
    const tap = h.taps.at(-1)!;
    // what the PC sends on that carrier after its proof is never authenticated by the phone, and goes again
    h.print(4);
    const again = h.next("suspended");
    tap.cut();
    await again;
    expect(await bounded(settle(lane), WAIT, "the lane's end")).toBeInstanceOf(Error);
    const accepted = h.next("accepted");
    await bounded(h.lane(h.attempt()), WAIT, "the next attempt's resume");
    expect((await accepted).under).toBe("base");
    await h.line(4);
    expect(h.lines).toEqual(linesUpTo(4));
    expect(h.helloCarriers).toBe(1);
  });

  it("Nothing before the proof (Sol2 M2): before the proof is delivered the phone sent its receipt and nothing else; then its frames, each once", async () => {
    const h = await setup();
    await suspended(h);
    h.stream.send("c1");
    h.stream.send("c2");
    const confirmed = h.next("confirmed");
    const lane = h.lane(h.attempt(), { setup: (tap) => { tap.holdRecords.toPhone = true; } });
    await confirmed;
    const tap = h.taps.at(-1)!;
    expect(tap.records.toPc).toBe(1);
    tap.release("toPhone");
    await bounded(lane, WAIT, "the resume");
    await h.read("c2");
    expect(h.pcRead.filter((text) => text === "c1" || text === "c2")).toEqual(["c1", "c2"]);
  });

  it.each([true, false])("False success (Sol2 M2): a relay that passes the answer and drops the phone's records, closing %p, never makes a resume; the direct-only attempt does", async (close) => {
    const h = await setup();
    await suspended(h);
    h.stream.send("c1");
    const attempt = h.attempt();
    const accepted = h.next("accepted");
    const plan = dropping(close);
    const relay = h.lane(attempt, { ...plan, setup: (tap) => { plan.setup!(tap); tap.hold.toPhone = true; } });
    const relayTap = h.taps.at(-1)!;
    const direct = h.lane(attempt, { direct: true, assigned: "manual" });
    const directTap = h.taps.at(-1)!;
    await accepted;
    directTap.assign();
    expect(await refusal(direct)).toBe(RESUME_STALE_GENERATION);
    relayTap.release("toPhone");
    await bounded(plan.receipt, WAIT, "the phone's receipt");
    if (!close) h.clock.advance(RESUME_ANSWER_MS);
    expect(await bounded(settle(relay), WAIT, "the relay lane's end")).toBeInstanceOf(Error);
    expect(relayTap.records.toPc).toBe(1);
    expect(h.channel.carrierOpen).toBe(false);
    const report = await attempt.report;
    const step = after(h, report);
    expect(step.step).toBe("direct");
    const settled = h.next("accepted");
    await bounded(h.lane(h.attempt("direct"), { direct: true }), WAIT, "the direct-only resume");
    expect((await settled).under).toBe("pending");
    await h.read("c1");
    expect(h.pcRead.filter((text) => text === "c1")).toHaveLength(1);
    expect(h.helloCarriers).toBe(1);
  });
});

describe("E-02 resume in the shared client: direct lanes and the attempt rule", () => {
  it("Slow direct open (Sol3 M2): the relay's answer does not cancel a direct socket still opening; its `assigned` 1 s later is an open, and the recovery attempt resumes", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    const plan = dropping(false);
    void h.lane(attempt, plan);
    const direct = h.lane(attempt, { direct: true, assigned: "manual" });
    const directTap = h.taps.at(-1)!;
    await bounded(plan.receipt, WAIT, "the phone's receipt on the relay");
    h.clock.advance(1_000);
    directTap.assign();
    await bounded(settle(direct), WAIT, "the observer's end");
    expect(directTap.textsFrom("phone")).toEqual([]);
    expect(directTap.records.toPc).toBe(0);
    expect(directTap.phone.readyState).toBe(3);
    h.clock.advance(attempt.deadline - h.clock.now());
    const report = await attempt.report;
    expect(report.lanes.find((lane) => lane.route === "direct")?.direct).toBe("open");
    expect(after(h, report).step).toBe("direct");
    const recovery = h.attempt("direct");
    await bounded(h.lane(recovery, { direct: true }), WAIT, "the direct-only resume");
    expect(recovery.gen).toBe(attempt.gen + 1);
    expect(h.helloCarriers).toBe(1);
  });

  it("Open witness (Sol4 M1) and Slow direct open (Sol3 M2): a direct socket that is named and never assigned is a cut, twice a cut gives the recovery attempt", async () => {
    const h = await setup();
    await suspended(h);
    let used: SuspensionUse = { misses: 0, recovery: false };
    for (const expected of ["every", "direct"] as const) {
      const attempt = h.attempt();
      const plan = dropping(true);
      const relay = h.lane(attempt, plan);
      void h.lane(attempt, { direct: true, assigned: "manual", named: true });
      await bounded(settle(relay), WAIT, "the relay lane's end");
      const report = await attempt.report;
      expect(report.lanes.find((lane) => lane.route === "direct")?.direct).toBe("dialled");
      const next = after(h, report, used);
      used = next.used;
      expect(next.step).toBe(expected);
    }
    const recovery = h.attempt("direct");
    await bounded(h.lane(recovery, { direct: true }), WAIT, "the direct-only resume");
    expect(recovery.gen).toBe(3);
  });

  it("Open witness (Sol4 M1): an `assigned` handed to an observer after its attempt is over changes nothing; a first frame that is no `assigned` is a failed lane", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    const relay = h.lane(attempt, dropping(true));
    void h.lane(attempt, { direct: true, assigned: "manual" });
    const directTap = h.taps.at(-1)!;
    await bounded(settle(relay), WAIT, "the relay lane's end");
    const report = await attempt.report;
    expect(report.lanes.find((lane) => lane.route === "direct")?.direct).toBe("dialled");
    // the relay closed before `assigned`: the observer is closed, and its late frame belongs to no attempt
    directTap.phone.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "assigned", connection_id: "0".repeat(32) }) }));
    const second = h.attempt();
    const relay2 = h.lane(second, dropping(true));
    void h.lane(second, { direct: true, assigned: "manual" });
    const invalidTap = h.taps.at(-1)!;
    invalidTap.deliverToPhone("not an assignment");
    await bounded(settle(relay2), WAIT, "the second relay lane's end");
    const failed = await second.report;
    expect(failed.lanes.find((lane) => lane.route === "direct")?.direct).toBe("failed");
    // the first miss was a cut, the second has a failed lane and no cut: the hello
    expect(after(h, failed, after(h, report).used).step).toBe("hello");
  });

  it("Open witness (Sol4 M1): an observer's `assigned` handled at the attempt's deadline with the timer withheld is not an open", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    withhold(h.clock, attempt.deadline);
    const plan = dropping(false);
    void h.lane(attempt, plan);
    const observer = h.lane(attempt, { direct: true, assigned: "manual" });
    const directTap = h.taps.at(-1)!;
    await bounded(plan.receipt, WAIT, "the phone's receipt on the relay");
    h.clock.advance(attempt.deadline - h.clock.now());
    directTap.assign();
    directTap.deliverToPhone("a second frame");
    await bounded(settle(observer), WAIT, "the observer's one frame");
    const report = attempt.report;
    // what the withheld timer would do
    attempt.over();
    expect((await report).lanes.find((lane) => lane.route === "direct")?.direct).not.toBe("open");
  });

  it("Slow direct open (Sol3 M2): an honest resume ends the direct open at the proof, and no direct socket is left open", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    const relay = h.lane(attempt);
    void h.lane(attempt, { direct: true, assigned: "manual" });
    const directTap = h.taps.at(-1)!;
    await bounded(relay, WAIT, "the resume");
    expect(directTap.phone.readyState).toBe(3);
    expect(directTap.textsFrom("phone")).toEqual([]);
  });

  it.each([undefined, false] as const)("Reach without the hint (Sol4 m1), pc_online %p: two answers with no proof are two misses, and the third attempt is direct-only", async (pcOnline) => {
    const h = await setup();
    await suspended(h);
    let used: SuspensionUse = { misses: 0, recovery: false };
    for (let round = 0; round < 2; round++) {
      const attempt = h.attempt();
      const relay = h.lane(attempt, dropping(true, pcOnline));
      void h.lane(attempt, { direct: true, assigned: "manual" });
      await bounded(settle(relay), WAIT, "the relay lane's end");
      const next = after(h, await attempt.report, used);
      used = next.used;
      expect(used.misses).toBe(round + 1);
      if (round === 1) expect(next.step).toBe("direct");
    }
    const recovery = h.attempt("direct");
    await bounded(h.lane(recovery, { direct: true }), WAIT, "the direct-only resume");
    expect(recovery.gen).toBe(3);
  });

  it("Reach without the hint (Sol4 m1): with no direct candidate, the third step is the hello", async () => {
    const h = await setup();
    await suspended(h);
    let used: SuspensionUse = { misses: 0, recovery: false };
    let step = "every";
    for (let round = 0; round < 2; round++) {
      const attempt = h.attempt();
      await bounded(settle(h.lane(attempt, dropping(true))), WAIT, "the relay lane's end");
      const next = after(h, await attempt.report, used);
      used = next.used;
      step = next.step;
    }
    expect(step).toBe("hello");
  });

  it("Blackholed relay answer (Sol M2) and Handover (Sol2 M1): a relay that keeps the answer while a direct socket opens leads to one direct-only carrier, which resumes", async () => {
    const h = await setup();
    await suspended(h);
    let used: SuspensionUse = { misses: 0, recovery: false };
    // first attempt: the direct socket never opens, the relay wins the accept and keeps the answer
    const first = h.attempt();
    const accept1 = h.next("accepted");
    void h.lane(first, { setup: (tap) => { tap.swallowTexts.toPhone = true; } });
    void h.lane(first, { direct: true, assigned: "manual", named: false });
    await accept1;
    h.clock.advance(RESUME_ANSWER_MS);
    let next = after(h, await first.report, used);
    used = next.used;
    expect(next.step).toBe("every");
    // second: the direct socket opens and reads 4010, the relay keeps the answer again
    const second = h.attempt();
    const accept2 = h.next("accepted");
    void h.lane(second, { setup: (tap) => { tap.swallowTexts.toPhone = true; } });
    const direct = h.lane(second, { direct: true, assigned: "manual" });
    const directTap = h.taps.at(-1)!;
    await accept2;
    directTap.assign();
    expect(await refusal(direct)).toBe(RESUME_STALE_GENERATION);
    h.clock.advance(RESUME_ANSWER_MS);
    next = after(h, await second.report, used);
    expect(next.step).toBe("direct");
    const before = h.resumeCarriers;
    const recovery = h.attempt("direct");
    await bounded(h.lane(recovery, { direct: true }), WAIT, "the direct-only resume");
    expect(h.resumeCarriers).toBe(before + 1);
    expect(h.taps.at(-1)!.route).toBe("direct");
    expect(recovery.gen).toBe(first.gen + 2);
    expect(h.helloCarriers).toBe(1);
  });

  it("Recovery attempt, once (Sol2 M1, Sol3 M1): a recovery attempt whose socket never opens sends no request, and the hello follows", async () => {
    const h = await setup();
    await suspended(h);
    const first = h.attempt();
    const accepted = h.next("accepted");
    void h.lane(first, { setup: (tap) => { tap.swallowTexts.toPhone = true; } });
    const direct = h.lane(first, { direct: true, assigned: "manual" });
    const directTap = h.taps.at(-1)!;
    await accepted;
    directTap.assign();
    await bounded(settle(direct), WAIT, "the direct lane's 4010");
    h.clock.advance(RESUME_ANSWER_MS);
    const step = after(h, await first.report);
    expect(step.step).toBe("direct");
    const before = h.resumeCarriers;
    const recovery = h.attempt("direct");
    void h.lane(recovery, { direct: true, assigned: "manual", named: false });
    h.clock.advance(RESUME_ANSWER_MS);
    const final = after(h, await recovery.report, step.used);
    expect(final.step).toBe("hello");
    expect(final.used.misses).toBe(1);
    expect(h.resumeCarriers).toBe(before);
  });

  it("Window edge (Sol2 M1, E-09): a relay that keeps the answer 3 s before the PC's deadline leaves the direct-only request too late: 4011, then a fresh channel", async () => {
    const h = await setup();
    h.print(1);
    await h.line(1);
    // the PC loses the carrier first; the phone notices 3 s later, so its own window ends 3 s after the PC's deadline
    const pcSuspended = h.next("suspended");
    h.taps[0]!.pcGone();
    await pcSuspended;
    h.clock.advance(3_000);
    h.taps[0]!.deafPc = true;
    h.channel.suspend?.();
    const deadline = h.inspect()!.deadline!;
    h.clock.advance(deadline - 3_000 - h.clock.now());
    const attempt = h.attempt();
    const accepted = h.next("accepted");
    void h.lane(attempt, { setup: (tap) => { tap.swallowTexts.toPhone = true; } });
    const direct = h.lane(attempt, { direct: true, assigned: "manual" });
    const directTap = h.taps.at(-1)!;
    await accepted;
    directTap.assign();
    await bounded(settle(direct), WAIT, "the direct lane's 4010");
    h.clock.advance(RESUME_ANSWER_MS);
    expect(after(h, await attempt.report).step).toBe("direct");
    expect(await refusal(h.lane(h.attempt("direct"), { direct: true }))).toBe(RESUME_UNKNOWN_SESSION);
    h.channel.close();
    await h.open();
    expect(h.helloCarriers).toBe(2);
  });

  it("Copied answer (M7, m5): the PC's answer copied onto the lane it did not accept does not verify there, and the accepted lane resumes", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    const accepted = h.next("accepted");
    const relay = h.lane(attempt, { setup: (tap) => { tap.hold.toPhone = true; } });
    const relayTap = h.taps.at(-1)!;
    const direct = h.lane(attempt, { direct: true, setup: (tap) => { tap.swallowTexts.toPhone = true; } });
    const directTap = h.taps.at(-1)!;
    await accepted;
    const answer = answers(relayTap)[0]!;
    directTap.deliverToPhone(answer);
    expect(await bounded(settle(direct), WAIT, "the direct lane's end")).toBeInstanceOf(Error);
    relayTap.release("toPhone");
    await bounded(relay, WAIT, "the resume on the accepted lane");
    h.print(4);
    await h.line(4);
    expect(h.lines).toEqual(linesUpTo(4));
  });

  it.each([RESUME_STALE_GENERATION, RESUME_UNKNOWN_SESSION])("Forged refusal (M3): the relay lane answers every request with a forged %p, and the session resumes on the direct lane", async (code) => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    const forged = JSON.stringify({ type: "e2ee_resume_refused", v: 1, code, reason: code === RESUME_STALE_GENERATION ? "stale_generation" : "unknown_session" });
    const relay = h.lane(attempt, { setup: (tap) => {
      tap.rule = (direction, data) => {
        if (direction !== "toPc" || typeof data !== "string") return undefined;
        tap.deliverToPhone(forged);
        return "swallow";
      };
    } });
    const direct = h.lane(attempt, { direct: true });
    expect(await refusal(relay)).toBe(code);
    await bounded(direct, WAIT, "the resume on the direct lane");
    expect(h.helloCarriers).toBe(1);
  });

  it("Ghost accept (m5): a request held back until the phone opened a fresh channel is accepted into nothing: no record, the carrier retired, the deadline kept", async () => {
    const h = await setup();
    await suspended(h);
    const deadline = h.inspect()!.deadline;
    const sent = deferred<void>();
    const held = h.lane(h.attempt(), { setup: (tap) => { tap.rule = (direction, data) => direction === "toPc" && typeof data === "string" ? (sent.resolve(), "hold") : undefined; } });
    const tap = h.taps.at(-1)!;
    await bounded(sent.promise, WAIT, "the request the relay keeps");
    h.clock.advance(RESUME_ANSWER_MS);
    await bounded(settle(held), WAIT, "the attempt's end");
    h.channel.close();
    await h.open();
    // the relay delivers the request it kept, on a carrier of its own
    const raw = h.raw();
    const accepted = h.next("accepted");
    raw.send(resumeText(tap));
    await accepted;
    expect(JSON.parse(await raw.answered).type).toBe("e2ee_resumed");
    const unresolved = h.next("unresolved");
    h.clock.advance(RESUME_CONFIRM_MS);
    await unresolved;
    expect(raw.tap.records.toPhone).toBe(0);
    expect(h.inspect()?.deadline).toBe(deadline);
    expect(h.session.suspended).toBe(true);
  });

  it("Key-proof pairing (B1): a session that paired by code is resumable on neither end, and a cut ends it as before", async () => {
    const h = await setup();
    const services = h.fixture.app.context.services;
    const paired = await bounded(openRelayChannel({ ...h.offer, code: services.devices.startPairing().code },
      { store: memoryStore(), socket: h.socket, resumable: true, clock: h.clock }), WAIT, "the pairing");
    cleanup.push(() => paired.close());
    expect(paired.resumable).toBe(false);
    expect(paired.server.features).not.toContain(E2EE_RESUME);
    expect((h.sessions.at(-1) as unknown as { resumable: boolean }).resumable).toBe(false);
  });

  it("Deliberate close: close() says GOAWAY first, and the PC ends the session instead of holding it", async () => {
    const h = await setup();
    h.print(1);
    await h.line(1);
    h.channel.close();
    await bounded(h.sessionClosed, WAIT, "the PC's session end");
    expect(h.events.some((event) => event.type === "suspended")).toBe(false);
    expect(h.table.size).toBe(0);
  });

  it("Limits: 1000 bogus requests leave the table, the session's accepted generation and its carrier as they were", async () => {
    const h = await setup();
    await suspended(h);
    const before = h.inspect();
    const request = JSON.stringify({ type: "e2ee_resume", v: 1, rid: "A".repeat(22), gen: 1, nonce: "A".repeat(43), received: "0", submitted: "0", tag: "A".repeat(43) });
    const raws = Array.from({ length: 1000 }, () => h.raw());
    for (const raw of raws) raw.send(request);
    const codes = await bounded(Promise.all(raws.map((raw) => raw.answered)), WAIT, "1000 refusals");
    expect(new Set(codes.map((text) => JSON.parse(text).code))).toEqual(new Set([RESUME_UNKNOWN_SESSION]));
    expect(h.table.size).toBe(1);
    expect(h.inspect()).toEqual(before);
  });
});

function memoryStore(): RelayDeviceStore {
  let saved: RelayDevice | undefined;
  return { get: async () => saved, update: async (_id, change) => (saved = change(saved)), list: async () => saved ? [saved] : [], remove: async () => { saved = undefined; } };
}

describe("E-02 resume: no key and nonce pair is used twice", () => {
  it("No reuse (property): across three resumes, a lost reply, a lost confirmation, a lost proof, a repeated request and answer and a two-lane race", async () => {
    const used: string[] = [];
    const encrypt = CipherState.prototype.encryptWithAd;
    const spy = spyOn(CipherState.prototype, "encryptWithAd").mockImplementation(function (this: CipherState, ad: Uint8Array, plaintext: Uint8Array) {
      const key = (this as unknown as { k: Uint8Array | null }).k;
      if (key) used.push(`${Buffer.from(key).toString("hex")}:${this.nonce()}`);
      return encrypt.call(this, ad, plaintext);
    });
    cleanup.push(() => spy.mockRestore());
    const h = await setup();
    let n = 0;
    const round = async (resume: () => Promise<void>): Promise<void> => {
      h.print(++n);
      await h.line(n);
      await h.cut();
      await resume();
      h.print(++n);
      await h.line(n);
      h.stream.send(`c${n}`);
      await h.read(`c${n}`);
    };
    for (let i = 0; i < 3; i++) await round(async () => { await bounded(h.lane(h.attempt()), WAIT, "a plain resume"); });
    // a lost reply, then the next attempt
    await round(async () => {
      const accepted = h.next("accepted");
      const lost = h.lane(h.attempt(), { setup: (tap) => { tap.swallowTexts.toPhone = true; } });
      await accepted;
      h.clock.advance(RESUME_ANSWER_MS);
      await bounded(settle(lost), WAIT, "the lost reply's end");
      await bounded(h.lane(h.attempt()), WAIT, "the resume after a lost reply");
    });
    // a lost confirmation: the phone ratcheted, its receipt never arrived
    await round(async () => {
      const unresolved = h.next("unresolved");
      const lost = h.lane(h.attempt(), { setup: (tap) => { tap.swallow.toPc = true; tap.afterPass = (direction, data) => { if (direction === "toPhone" && typeof data === "string") queueMicrotask(() => tap.cut()); }; } });
      await unresolved;
      await bounded(settle(lost), WAIT, "the lost confirmation's end");
      await bounded(h.lane(h.attempt()), WAIT, "the resume after a lost confirmation");
    });
    // a lost proof: the PC was live and the phone never knew
    await round(async () => {
      const confirmed = h.next("confirmed");
      const lost = h.lane(h.attempt(), { setup: (tap) => { tap.swallow.toPhone = true; } });
      await confirmed;
      const again = h.next("suspended");
      h.taps.at(-1)!.cut();
      await again;
      await bounded(settle(lost), WAIT, "the lost proof's end");
      await bounded(h.lane(h.attempt()), WAIT, "the resume after a lost proof");
    });
    // a repeated request and its repeated answer
    await round(async () => {
      await bounded(h.lane(h.attempt(), { setup: (tap) => { tap.rule = (direction, data) => direction === "toPc" && typeof data === "string" ? "twice" : undefined; } }), WAIT, "the resume with a repeat");
    });
    // a two-lane race: the direct lane reads 4010
    await round(async () => {
      const attempt = h.attempt();
      const relay = h.lane(attempt);
      const direct = h.lane(attempt, { direct: true });
      await bounded(Promise.any([relay, direct]), WAIT, "the race's resume");
    });
    expect(used.length).toBeGreaterThan(20);
    expect(new Set(used).size).toBe(used.length);
    expect(h.lines).toEqual(linesUpTo(n));
  });
});
