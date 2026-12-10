/**
 * A relay session that outlives its carrier (docs/relay.md "Resume"). The adapter sits between the secure channel and
 * the MuxEngine, which is not edited: it owns the engine's `send`, keeps a copy of every counted frame until the peer
 * acknowledged it, counts the frames that decrypt on the session's carriers, and parks and freezes the engine while no
 * carrier is confirmed. On a new carrier the two ends tell each other what they received, and each sends again exactly
 * what the other has not got: no stream closes, no `attach` is sent and nothing is painted again.
 *
 * Also here: the client's attempts and lanes (one generation per attempt, a request of its own on each lane, one answer
 * taken, the provisional carrier until the PC's first record, one deadline checked where an answer and a first record
 * are handled), and two pure rules that the web transport calls: which attempt comes next, and whether keys that
 * waited in a pane go out.
 */
import type { ResumeAnswer, ResumeClient, ResumeAttempt, ResumeLane, ResumeRefusalCode, ResumeTrafficKeys } from "../crypto/resume-keys.ts";
import { parseResumeAnswer, RESUME_UNKNOWN_SESSION } from "../crypto/resume-keys.ts";
import { MUX_FLIGHT } from "./relay-mux-engine.ts";
import type { MuxClock, MuxEngine } from "./relay-mux-engine.ts";
import { decodeFrame, encodeFrame, FrameType } from "./relay-mux.ts";

/** One attempt of the client, its answer and its proof together, from one reading of its clock. */
export const RESUME_ANSWER_MS = 5_000;
/** How long the PC keeps a carrier it accepted a resume on before that carrier is confirmed. */
export const RESUME_CONFIRM_MS = 5_000;
/** On thaw every pending timer of the session gets at least this much of its time left. */
export const RESUME_TIMER_GRACE_MS = 10_000;
/** How long after a resume what arrives is paced into the engine: the time a spent frame burst takes to refill (8192 at 4096 a second). */
export const RESUME_PACE_MS = 2_000;
/** The most records that wait for their turn; past it the peer sent a whole burst faster than the limit. */
const RESUME_PACE_QUEUE = 8_192;
/** The PC's resume window by default (WELCOME `resume_window_ms`). */
export const RESUME_WINDOW_MS = 60_000;
/**
 * The most frames the adapter keeps for one direction. A resume sends them again at once, and the peer's engine takes
 * at most its frame bucket's burst in one go (relay-mux-engine.ts, `frameBucket`: 4096 a second, 8192 at once), with
 * one token for the adapter's own receipt and one for the peer's record. Past it the session is not resumable.
 */
export const RESUME_MAX_FRAMES = 8_192 - 2;

type CancelTimer = () => void;


/** How far a direct lane got: the factory was asked, the app named the socket, it read the carrier's `assigned`, or it failed. */
export type DirectLaneState = "asked" | "dialled" | "open" | "failed";

/** How one lane of an attempt ended. */
export type LaneEnd =
  | { readonly kind: "proven" }
  | { readonly kind: "answered" }
  | { readonly kind: "refused"; readonly code: ResumeRefusalCode }
  | { readonly kind: "closed" };

export interface LaneReport {
  readonly route: "relay" | "direct";
  readonly end: LaneEnd;
  /** A direct lane's furthest state. */
  readonly direct?: DirectLaneState;
}

/** What one attempt saw, as the attempt rule reads it. */
export interface AttemptReport {
  /** On every lane, or the recovery attempt on the direct lanes alone. */
  readonly kind: "every" | "direct";
  readonly lanes: readonly LaneReport[];
  /** A relay's `assigned` said `pc_online: true` on a lane of this attempt. */
  readonly pcOnline: boolean;
  readonly proven: boolean;
}

/** What a suspension has used so far. */
export interface SuspensionUse {
  readonly misses: number;
  /** The suspension made its one recovery attempt. */
  readonly recovery: boolean;
}

export type ResumeStep = "every" | "direct" | "hello";

const answered = (lane: LaneReport): boolean => lane.end.kind === "answered" || lane.end.kind === "proven";
const opened = (report: AttemptReport): boolean => report.lanes.some((lane) => lane.route === "direct" && lane.direct === "open");

/** The attempt reached the PC: the relay's hint, a direct lane that read its `assigned`, or an answer that passed its checks. */
export function attemptReached(report: AttemptReport): boolean {
  return report.pcOnline || opened(report) || report.lanes.some(answered);
}

/** The attempt reached the PC and did not resume the session. */
export function attemptMissed(report: AttemptReport): boolean {
  return !report.proven && attemptReached(report);
}

/** A miss in which a direct lane was asked for or dialled and had neither opened nor failed when the attempt ended. */
export function attemptCut(report: AttemptReport): boolean {
  return attemptMissed(report) && report.lanes.some((lane) => lane.route === "direct" && (lane.direct === "asked" || lane.direct === "dialled"));
}

/**
 * The rule the client runs before every attempt, its seven steps in order: what comes after `last` (none before a
 * suspension's first attempt), given what the suspension used and the three facts of step 2. Returns the step and what
 * the suspension has used once that step is taken.
 */
export function nextResumeStep(input: {
  readonly last?: AttemptReport;
  readonly used: SuspensionUse;
  readonly windowOver: boolean;
  readonly genLeft: boolean;
  readonly mayResume: boolean;
}): { readonly step: ResumeStep; readonly used: SuspensionUse } {
  const { last } = input;
  const missed = last !== undefined && attemptMissed(last);
  const misses = input.used.misses + (missed ? 1 : 0);
  const hello = { step: "hello" as const, used: { misses, recovery: input.used.recovery } };
  const recover = { step: "direct" as const, used: { misses, recovery: true } };
  // 1. every lane said 4011: the PC knows no such session on any path. An attempt with no lane said nothing
  if (last !== undefined && last.lanes.length > 0
    && last.lanes.every((lane) => lane.end.kind === "refused" && lane.end.code === RESUME_UNKNOWN_SESSION)) return hello;
  // 2. the window is over, no generation is left, or the application says no
  if (input.windowOver || !input.genLeft || !input.mayResume) return hello;
  // 3. the recovery attempt is a suspension's last
  if (last?.kind === "direct") return hello;
  // 4. a miss in which a direct lane opened
  if (missed && opened(last) && !input.used.recovery) return recover;
  // 5. the second miss, and it cut a direct open
  if (misses >= 2 && last !== undefined && attemptCut(last) && !input.used.recovery) return recover;
  // 6. two misses
  if (misses >= 2) return hello;
  // 7. an attempt on every lane
  return { step: "every", used: { misses, recovery: input.used.recovery } };
}


/**
 * Whether the keys a pane held while a carrier was provisional go out: only in the one flush that the proof of the
 * list's own attempt starts, while the input gate is open, at a reading of the attempt's clock before its deadline.
 * Anything else holds, and the pane puts the keys in its held draft.
 */
export function releaseQueuedKeys(input: {
  /** The attempt the list waited for, and whether its one flush already ran. */
  readonly list: { readonly attempt: number; readonly flushed: boolean };
  /** The attempt whose proof starts this flush, and that attempt's deadline. */
  readonly proven: { readonly attempt: number; readonly deadline: number };
  readonly gateOpen: boolean;
  /** A reading of the clock the deadline was set on, taken before anything is sent. */
  readonly now: number;
}): "go" | "hold" {
  return !input.list.flushed && input.list.attempt === input.proven.attempt && input.gateOpen && input.now < input.proven.deadline
    ? "go" : "hold";
}


/**
 * A MuxClock over `base` that stops while frozen: `now()` does not advance, and pending timers keep their remaining
 * time. On thaw every pending timer gets at least `grace` of time left.
 */
export class ResumeClock implements MuxClock {
  private frozenAt: number | undefined;
  private offset = 0;
  private readonly timers = new Set<{ readonly callback: () => void; due: number; cancel: CancelTimer | undefined }>();

  constructor(private readonly base: MuxClock) {}

  get frozen(): boolean { return this.frozenAt !== undefined; }

  now(): number { return (this.frozenAt ?? this.base.now()) - this.offset; }

  setTimeout(callback: () => void, milliseconds: number): CancelTimer {
    const timer = { callback, due: this.now() + milliseconds, cancel: undefined as CancelTimer | undefined };
    this.timers.add(timer);
    if (!this.frozen) this.schedule(timer, milliseconds);
    return () => {
      timer.cancel?.();
      this.timers.delete(timer);
    };
  }

  freeze(): void {
    if (this.frozen) return;
    this.frozenAt = this.base.now();
    for (const timer of this.timers) {
      timer.cancel?.();
      timer.cancel = undefined;
    }
  }

  thaw(grace = RESUME_TIMER_GRACE_MS): void {
    if (this.frozenAt === undefined) return;
    this.offset += this.base.now() - this.frozenAt;
    this.frozenAt = undefined;
    const now = this.now();
    for (const timer of this.timers) {
      const remaining = Math.max(timer.due - now, grace);
      timer.due = now + remaining;
      this.schedule(timer, remaining);
    }
  }

  private schedule(timer: { readonly callback: () => void; due: number; cancel: CancelTimer | undefined }, milliseconds: number): void {
    timer.cancel = this.base.setTimeout(() => {
      this.timers.delete(timer);
      timer.callback();
    }, milliseconds);
  }
}


/** Where the adapter writes: a secure channel's send, which encrypts before it returns. */
export interface ResumeCarrier {
  send(data: ArrayBuffer): Promise<void>;
}

/** The frames that count: every type but RECEIVED, and the final SESSION_ERROR the engine sends uncounted. */
const counted = (bytes: Uint8Array): boolean => bytes[1] !== FrameType.RECEIVED && bytes[1] !== FrameType.SESSION_ERROR;

/** A record that decodes as a mux RECEIVED frame: the only first record a resumed carrier takes as the other end's receipt or proof. */
export function isReceipt(data: string | ArrayBuffer): boolean {
  if (typeof data === "string") return false;
  try { return decodeFrame(new Uint8Array(data)).type === FrameType.RECEIVED; } catch { return false; }
}

/** A RECEIVED frame that carries `count`. */
export function receiptFrame(count: bigint): Uint8Array {
  return encodeFrame({ type: FrameType.RECEIVED, flags: 0, stream_id: 0, payload: count });
}

/**
 * Between one session's secure channels and its MuxEngine. Give the engine `send` and `clock`, call `inbound` for every
 * record as it decrypts, and `bind` the engine once it exists.
 */
export class ResumeAdapter {
  readonly clock: ResumeClock;
  private engine: MuxEngine | undefined;
  private carrier: ResumeCarrier | undefined;
  private readonly copies: { readonly n: bigint; readonly bytes: Uint8Array }[] = [];
  private copyBytes = 0;
  private submittedCount = 0n;
  private receivedCount = 0n;
  private readonly parked: { resolve: () => void; reject: (error: Error) => void }[] = [];
  private keeping: boolean;
  private ended = false;
  /** Until when, on the engine's clock, a resume's burst is paced into the engine, and what waits for its turn. */
  private pacingUntil = -Infinity;
  private readonly admitting: (() => void)[] = [];
  private wake: CancelTimer | undefined;

  /**
   * `keep`: copy counted frames from the start (an end that may make the session resumable); a session that is not
   * resumable writes straight to its carrier, and a failed write fails the engine as before. `lost`: a write to the live
   * carrier failed while copies are kept; the owner treats it as a lost carrier. `overflowed`: the copies passed the
   * engine's flight and were dropped, so the session must not be resumed; the owner ends its resumability.
   */
  constructor(base: MuxClock, keep: boolean, private readonly lost: () => void = () => {},
    private readonly overflowed: () => void = () => {}) {
    this.clock = new ResumeClock(base);
    this.keeping = keep;
  }

  bind(engine: MuxEngine, carrier: ResumeCarrier): void {
    this.engine = engine;
    this.carrier = carrier;
  }

  /** Copies are kept, and a lost carrier parks the engine instead of failing it. */
  get resumable(): boolean { return this.keeping && !this.ended; }

  /** The carrier frames go to, while one is live. */
  get live(): boolean { return this.carrier !== undefined; }

  get received(): bigint { return this.receivedCount; }
  get submitted(): bigint { return this.submittedCount; }
  /** Frames kept for sending again, for tests and limits. */
  get kept(): number { this.prune(); return this.copies.length; }

  /** The three counts a resume message carries and checks. */
  counts(): { acknowledged: bigint; received: bigint; submitted: bigint } {
    return { acknowledged: this.engine?.stats.acknowledged ?? 0n, received: this.receivedCount, submitted: this.submittedCount };
  }

  /** The engine's `send`. */
  readonly send = (bytes: Uint8Array): Promise<void> => {
    if (counted(bytes)) {
      this.submittedCount += 1n;
      if (this.keeping) {
        this.prune();
        this.copies.push({ n: this.submittedCount, bytes: bytes.slice() });
        this.copyBytes += bytes.byteLength;
        // the engine bounds its flight; more than that here is a fault, and resume is turned off rather than a frame dropped
        if (this.copyBytes > MUX_FLIGHT.total || this.copies.length > RESUME_MAX_FRAMES) {
          this.stopKeeping();
          // the frames it no longer holds could not be sent again: the session is no longer resumable at all
          this.overflowed();
        }
      }
    }
    const carrier = this.carrier;
    if (!carrier) {
      if (!this.keeping) return Promise.reject(new Error("Relay carrier is down"));
      return this.park();
    }
    const written = carrier.send(bytes.slice().buffer);
    if (!this.keeping) return written;
    return written.catch(() => {
      if (!this.keeping) throw new Error("Relay carrier send failed");
      if (this.carrier === carrier) this.lost();
      return this.park();
    });
  };

  /** A record decrypted on one of this session's carriers. */
  inbound(data: string | ArrayBuffer): void {
    if (typeof data !== "string" && data.byteLength >= 2 && new Uint8Array(data)[1] !== FrameType.RECEIVED) this.receivedCount += 1n;
  }

  /** The session is not resumable: copies are dropped and a lost carrier fails the engine. */
  stopKeeping(): void {
    this.keeping = false;
    this.copies.length = 0;
    this.copyBytes = 0;
    for (const waiting of this.parked.splice(0)) waiting.reject(new Error("Relay carrier is down"));
  }

  /** The carrier is gone: nothing more is written, the engine's clock stops, and its next send waits. */
  suspend(): void {
    this.carrier = undefined;
    this.clock.freeze();
  }

  /** The adapter's own RECEIVED frame, the first record its end sends on a resumed carrier: the receipt or the proof. */
  ownReceipt(): Uint8Array {
    return receiptFrame(this.receivedCount);
  }

  /**
   * The peer's authenticated count: flight up to it is released, as a receipt from the peer would, without spending
   * any of the peer's receive allowance (it is no frame of the peer's).
   */
  acknowledge(peerReceived: bigint): void {
    this.engine?.reconcile(peerReceived);
    this.prune();
  }

  /**
   * After a resume both ends send at once what the other's allowance would have taken over time: the peer's proof or
   * receipt, every frame above this end's count, and its acknowledgements of what this end sends again, while this
   * end's allowance stood still as long as the session was held. For one burst's refill time from here, what arrives
   * reaches the engine only as fast as its frame rate allows, in order; after that the normal limit applies alone.
   */
  paceAfterResume(): void {
    this.pacingUntil = this.clock.now() + RESUME_PACE_MS;
  }

  /** A record decrypted on the live carrier goes to the engine through here: `pass` runs when the engine may take it. */
  admit(pass: () => void): void {
    const pacing = this.clock.now() < this.pacingUntil;
    if (this.admitting.length === 0 && (!pacing || !this.engine || this.engine.receiveWait() === 0)) { pass(); return; }
    // a peer that sends a whole burst faster than the limit is failed as the engine would fail it
    if (this.admitting.length >= RESUME_PACE_QUEUE) {
      this.admitting.length = 0;
      this.engine?.fail("resource_exhausted", "Frame rate exceeded");
      return;
    }
    this.admitting.push(pass);
    this.admitNext();
  }

  private admitNext(): void {
    while (this.admitting.length > 0 && this.engine && !this.wake) {
      const wait = this.engine.receiveWait();
      if (wait > 0) {
        this.wake = this.clock.setTimeout(() => { this.wake = undefined; this.admitNext(); }, wait);
        return;
      }
      this.admitting.shift()!();
    }
  }

  /**
   * On a resume proven or confirmed: every kept frame numbered above `peerReceived` goes again on `carrier`, in order,
   * `carrier` becomes the live one, time runs again with the grace, and the parked send is released.
   */
  resume(carrier: ResumeCarrier, peerReceived: bigint): void {
    this.prune();
    this.carrier = carrier;
    for (const copy of this.copies) {
      if (copy.n <= peerReceived) continue;
      void carrier.send(copy.bytes.slice().buffer).catch(() => { if (this.carrier === carrier) this.lost(); });
    }
    this.clock.thaw(RESUME_TIMER_GRACE_MS);
    for (const waiting of this.parked.splice(0)) waiting.resolve();
  }

  /** The session ended: the parked send fails, so the engine's pump returns. */
  end(): void {
    this.ended = true;
    this.carrier = undefined;
    this.admitting.length = 0;
    this.wake?.();
    this.wake = undefined;
    this.stopKeeping();
  }

  private park(): Promise<void> {
    if (this.ended) return Promise.reject(new Error("Relay session ended"));
    return new Promise((resolve, reject) => { this.parked.push({ resolve, reject }); });
  }

  private prune(): void {
    const acknowledged = this.engine?.stats.acknowledged ?? 0n;
    while (this.copies[0] && this.copies[0].n <= acknowledged) {
      this.copyBytes -= this.copies.shift()!.bytes.byteLength;
    }
  }
}



/** A lane's socket, as the lane's own handlers see it. */
export interface LaneSocket {
  /** The socket's readyState now: a direct socket that reads OPEN was named by the app. */
  readonly readyState: number;
  /** The app named the socket (its plugin answered `open`), when the socket can say so: a failure then reads failed, whatever readyState says by then. */
  readonly named?: boolean;
  /** Closes the socket, and the keys installed on it. */
  close(): void;
}

/** What a lane does with an `e2ee_resumed` on its socket. */
export type LaneAnswer =
  /** install `keys` on this lane's socket and send the receipt: the carrier is provisional */
  | { readonly kind: "taken"; readonly keys: ResumeTrafficKeys; readonly peer: ResumeAnswer }
  /** the answer does not hold: this lane ends */
  | { readonly kind: "end" }
  /** not this lane's attempt any more, or handled at or after its deadline: nothing is taken */
  | { readonly kind: "ignored" };

/**
 * One socket of an attempt. A lane sends one request and takes at most one answer. An observer is a direct lane that
 * had not read its `assigned` when another lane's answer was taken: it writes nothing and reads one frame.
 */
export class ClientResumeLane {
  role: "lane" | "observer" | "ended" = "lane";
  private socket: LaneSocket | undefined;
  private named = false;
  private assignedRead = false;
  /** A direct lane read its `assigned` while its attempt was current and before the deadline. */
  private openedInTime = false;
  private failedSocket = false;
  private requested: ResumeLane | undefined;
  private refusal: ResumeRefusalCode | undefined;

  constructor(readonly attempt: ClientResumeAttempt, readonly route: "relay" | "direct") {}

  /** The code of the refusal this lane read, if it read one. */
  get refusedWith(): ResumeRefusalCode | undefined { return this.refusal; }

  /** The socket this lane holds, or what stands for it until one is picked: closed at once when the lane already left its attempt. */
  bind(socket: LaneSocket): void {
    this.socket = socket;
    this.sample();
    if (this.role === "ended") socket.close();
  }

  /** Reads the socket's state: a direct socket that read OPEN once was named by the app. */
  private sample(): void {
    if (this.socket?.readyState === 1 || this.socket?.named === true) this.named = true;
  }

  /** Every handler asks this first: this lane, in this role, of the attempt that is current. */
  private owns(role: "lane" | "observer"): boolean {
    this.sample();
    return this.attempt.current && this.role === role;
  }

  /**
   * The socket's first frame, a valid `assigned`. A direct lane has opened by this and by nothing else, read before its
   * attempt's deadline. Returns the request to send, or null.
   */
  assigned(pcOnline: boolean | undefined): string | null {
    if (!this.owns("lane")) return null;
    // one reading decides both: at or after the deadline nothing is signed or sent (the PC must not accept, and retire its
    // carrier, for nothing), and a direct lane has not opened in time
    if (!this.attempt.before()) {
      this.attempt.over();
      return null;
    }
    this.assignedRead = true;
    if (this.route === "relay" && pcOnline === true) this.attempt.pcOnline = true;
    if (this.route === "direct") this.openedInTime = true;
    if (this.attempt.phase !== "open") return null;
    this.requested = this.attempt.keys.lane(this.attempt.counts());
    return this.requested.request;
  }

  /**
   * An `e2ee_resumed` on this lane's socket, before any keys are installed on it (client steps 0 to 4). Whose answer it
   * is comes first, and only for a first answer of the current attempt is the clock read.
   */
  answer(text: string): LaneAnswer {
    if (!this.owns("lane") || this.attempt.taken || !this.requested) return { kind: "ignored" };
    if (!this.attempt.before()) {
      this.attempt.over();
      return { kind: "ignored" };
    }
    const result = this.requested.take(text, this.attempt.counts());
    if (result.kind === "refused") {
      this.leave();
      return { kind: "end" };
    }
    this.attempt.took(this, result.keys);
    return { kind: "taken", keys: result.keys, peer: parseResumeAnswer(text)! };
  }

  /** An `e2ee_resume_refused` on this lane's socket: that lane ends, and nothing else. False when it was not this lane's to read. */
  refused(code: ResumeRefusalCode): boolean {
    if (!this.owns("lane") || this.attempt.taken?.lane === this) return false;
    this.refusal = code;
    this.leave();
    return true;
  }

  /** The socket closed or failed, whoever closed it. */
  closed(): void {
    // a lane that already ended closed its socket itself: that close is no failure of the network
    if (this.role === "ended") return;
    this.sample();
    if (this.route === "direct" && !this.assignedRead && this.named) this.failedSocket = true;
    const owned = this.attempt.current && this.role === "lane";
    const provisional = owned && this.attempt.taken?.lane === this;
    // ownership goes first, then the socket and any keys on it are closed, for an error as for a close
    this.role = "ended";
    this.socket?.close();
    // the provisional carrier went before the proof: a miss
    if (provisional) this.attempt.over();
    else if (owned) this.attempt.laneEnded();
  }

  /** A first frame that is no valid `assigned`: a direct lane failed. */
  invalid(): void {
    this.failedSocket = this.route === "direct";
    this.closed();
  }

  /** The first record that authenticated on this lane's provisional carrier (client step 7): true when it proves the resume. */
  firstRecord(): boolean {
    if (!this.owns("lane") || this.attempt.taken?.lane !== this || this.attempt.phase !== "provisional") return false;
    if (!this.attempt.before()) {
      this.attempt.over();
      return false;
    }
    this.attempt.proved();
    return true;
  }

  /** The one frame an observer reads: a valid `assigned` before the deadline is an open. Whatever it is, the observer goes. */
  observed(isAssigned: boolean): void {
    if (!this.owns("observer")) return;
    if (isAssigned) {
      this.assignedRead = true;
      if (this.attempt.before()) this.openedInTime = true;
    } else this.failedSocket = true;
    this.detach();
  }

  /** Leaves the attempt, then closes the socket: a callback that runs inside that close belongs to no attempt. */
  detach(): void {
    if (this.role === "ended") return;
    this.role = "ended";
    this.socket?.close();
  }

  /** Another lane's answer was taken: a direct lane that had not read its `assigned` stays as an observer. */
  yieldRole(): "observer" | "ended" {
    this.role = this.route === "direct" && !this.assignedRead ? "observer" : "ended";
    return this.role;
  }

  /** Closes the socket of a lane that already left its place. */
  closeSocket(): void {
    this.socket?.close();
  }

  report(proven: boolean): LaneReport {
    this.sample();
    const end: LaneEnd = this.attempt.taken?.lane === this ? { kind: proven ? "proven" : "answered" }
      : this.refusal !== undefined ? { kind: "refused", code: this.refusal } : { kind: "closed" };
    if (this.route === "relay") return { route: "relay", end };
    const direct: DirectLaneState = this.openedInTime ? "open" : this.failedSocket ? "failed" : this.named ? "dialled" : "asked";
    return { route: "direct", end, direct };
  }

  private leave(): void {
    this.role = "ended";
    this.socket?.close();
    this.attempt.laneEnded();
  }
}

/** The client's resumable session: its secret, its adapter and its current attempt. */
export class ClientResume {
  state: "live" | "suspended" | "ended" = "live";
  current: ClientResumeAttempt | undefined;
  /** The base clock's reading when the last proven carrier was lost; undefined while live. */
  lostAt: number | undefined;
  /** The base clock's reading when a carrier of this session last delivered a record. */
  lastRecordAt: number;

  constructor(readonly keys: ResumeClient, readonly adapter: ResumeAdapter, readonly clock: MuxClock, readonly windowMs: number) {
    this.lastRecordAt = clock.now();
  }

  /** The live carrier went: true when the session is kept for a resume, false when it ends as before. */
  lose(): boolean {
    if (this.state !== "live" || !this.adapter.resumable) return false;
    this.state = "suspended";
    this.lostAt = this.clock.now();
    this.adapter.suspend();
    return true;
  }

  /** The resume window is over at this reading of the base clock. */
  windowOver(now: number): boolean {
    return this.lostAt !== undefined && now >= this.lostAt + this.windowMs;
  }

  /**
   * A new attempt with the next generation. `start` is the base clock's reading at which the attempt rule was applied,
   * and the attempt's one deadline is `start + RESUME_ANSWER_MS`. Null unless suspended, or once out of generations.
   */
  attempt(start: number, kind: "every" | "direct" = "every"): ClientResumeAttempt | null {
    if (this.state !== "suspended" || (this.current !== undefined && this.current.phase !== "over")) return null;
    const keys = this.keys.attempt();
    if (!keys) return null;
    this.current = new ClientResumeAttempt(this, keys, kind, start + RESUME_ANSWER_MS);
    return this.current;
  }

  /** The proof of the current attempt was taken: the session is live on that attempt's carrier. */
  proven(): void {
    this.state = "live";
    this.lostAt = undefined;
  }

  end(): void {
    if (this.retire()) this.adapter.end();
  }

  /** The session can no longer be resumed: its secrets are zeroed, and a live carrier carries on until it is lost. */
  retire(): boolean {
    if (this.state === "ended") return false;
    this.state = "ended";
    this.current?.over();
    this.keys.end();
    return true;
  }
}

/**
 * One attempt: one generation, its lanes, and one deadline for the answer and the proof. Settles `report` once it is
 * over: proven, a miss, or ended before it reached the PC.
 */
export class ClientResumeAttempt {
  phase: "open" | "provisional" | "over" = "open";
  readonly lanes: ClientResumeLane[] = [];
  pcOnline = false;
  taken: { readonly lane: ClientResumeLane; readonly keys: ResumeTrafficKeys } | undefined;
  readonly report: Promise<AttemptReport>;
  private readonly settle: (report: AttemptReport) => void;
  private readonly cancelTimer: CancelTimer;
  private success = false;
  private readonly overHooks: (() => void)[] = [];

  constructor(readonly session: ClientResume, readonly keys: ResumeAttempt, readonly kind: "every" | "direct", readonly deadline: number) {
    const settled = Promise.withResolvers<AttemptReport>();
    this.report = settled.promise;
    this.settle = settled.resolve;
    // the cleanup when nothing arrives: the deadline itself is read where an answer and a first record are handled
    this.cancelTimer = session.clock.setTimeout(() => { if (this.current) this.over(); }, Math.max(0, deadline - session.clock.now()));
  }

  get gen(): number { return this.keys.gen; }

  /** The PC's proof was taken in time on the taken lane. */
  get proven(): boolean { return this.success; }

  /** The session's current attempt, not over. */
  get current(): boolean { return this.session.current === this && this.phase !== "over"; }

  /** One reading of the clock, before the deadline. */
  before(): boolean { return this.session.clock.now() < this.deadline; }

  counts(): { acknowledged: bigint; received: bigint; submitted: bigint } { return this.session.adapter.counts(); }

  /** A new lane, registered before its socket exists, or null once the attempt took an answer or is over. */
  lane(route: "relay" | "direct"): ClientResumeLane | null {
    if (!this.current || this.phase !== "open") return null;
    const lane = new ClientResumeLane(this, route);
    this.lanes.push(lane);
    return lane;
  }

  /** Runs once the attempt is over, whatever ended it. */
  onOver(hook: () => void): void {
    if (this.phase === "over") hook();
    else this.overHooks.push(hook);
  }

  /** @internal An answer was taken on `lane`: every other lane leaves its place first, and only then are sockets closed. */
  took(lane: ClientResumeLane, keys: ResumeTrafficKeys): void {
    this.taken = { lane, keys };
    this.phase = "provisional";
    const closing = this.lanes.filter((other) => other !== lane && other.role === "lane" && other.yieldRole() === "ended");
    for (const other of closing) other.closeSocket();
  }

  /** @internal The proof was handled in time. */
  proved(): void {
    this.success = true;
    this.session.proven();
    this.over();
  }

  /** @internal A lane ended: with no answer taken and no lane left, the attempt is over. */
  laneEnded(): void {
    if (this.phase === "open" && this.lanes.every((lane) => lane.role !== "lane")) this.over();
  }

  /** Ends the attempt: its observers and lanes leave and close, and a provisional carrier that proved nothing goes with its keys. */
  over(): void {
    if (this.phase === "over") return;
    this.phase = "over";
    this.cancelTimer();
    for (const lane of this.lanes) if (this.taken?.lane !== lane || !this.success) lane.detach();
    if (this.taken && !this.success) this.taken.keys.wipe();
    this.settle({ kind: this.kind, lanes: this.lanes.map((lane) => lane.report(this.success)), pcOnline: this.pcOnline, proven: this.success });
    for (const hook of this.overHooks.splice(0)) hook();
  }
}
