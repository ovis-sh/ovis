import { afterEach, describe, expect, it } from "bun:test";
import { deriveServerId } from "../../../packages/crypto/relay-server-proof.ts";
import { openRelayChannel, RelayResumeRefusedError } from "../../../packages/mux/relay-channel.ts";
import type { RelayChannel, RelaySocket } from "../../../packages/mux/relay-channel.ts";
import type { RelayDevice, RelayDeviceStore } from "../../../packages/mux/relay-device.ts";
import { exportPublicKey, generateKeyPair, openDaemonCarrier } from "../../../packages/mux/relay-e2ee.ts";
import type { Transport } from "../../../packages/mux/relay-e2ee.ts";
import type { WsStream } from "../../../packages/mux/relay-mux-engine.ts";
import { decodeFrame, E2EE_RESUME, FrameType } from "../../../packages/mux/relay-mux.ts";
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

  release(direction: Direction): void {
    this.hold[direction] = false;
    this.holdRecords[direction] = false;
    for (const data of this.kept[direction].splice(0)) this.deliver(direction, data);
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
    fixture, offer, store, clock, table, events, sessions, taps, plans, channel, lines, lost, stream, socket, open,
    get session(): RelaySession { return sessions[0]!; },
    get wsOpens() { return wsOpens; },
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
