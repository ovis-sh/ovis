import { Failure, Receipt, type Question } from "../protocol/v1.ts";
import { inTime, keep, keptUnder, onKept, STORE_MS, write } from "./kept.ts";
import { recall, remember } from "./remember.ts";
import { soon } from "./soon.ts";
import { fetch } from "./way.ts";

/** A file of a message: the bytes until the PC has it, then where the PC keeps it. */
export interface Attached { name: string; file: File; path?: string }

/** An answer or a message on its way, and what became of it. */
export interface Sent {
  /** Made once per tap. The PC does nothing twice for one, so it is asked again until it says what became of it. */
  request: string;
  address: string;
  pane: string;
  made: number;
  what:
    | { kind: "answer"; question: Question; options: string[]; text: string | null }
    /** `after`: the newest entry of the chat when it was written. Its own entry comes later than that one. */
    /** `over`: the words in the line of the terminal that this one takes the place of. */
    | { kind: "message"; text: string; files: Attached[]; conversation: string | null; after: string | null; over?: string | undefined };
  /** `waiting`: for a connection. `expired`: an answer that found none in time. `missing`: a message that was delivered, and that the record goes on without. The others are the PC's words. */
  state: "sending" | "waiting" | "expired" | "missing" | "delivered" | "gone" | "refused" | "unclear";
  /** It may have arrived already, though no answer to it did: a connection can end between the two. */
  unsure?: boolean;
  /** How many percent of its files the PC has, while they are on their way. */
  far?: number | undefined;
  /** This page hands it over now: its words may be with the PC. Without it, it waits for one before it. */
  turn?: true | undefined;
  /** Its files are there and its words went after them, maybe from another tab: from then on nobody can take it back. */
  went?: true;
  why?: Extract<Receipt, { result: "refused" }>["why"];
  /** The words that stood in that line, where a message can take their place. */
  draft?: string | undefined;
  /** Of a message: its conversation and the entry it was there, once the record had it. Somebody may take it back there later. */
  entry?: string;
  /** A command: it opened a view of its own in the terminal. */
  opened?: true | undefined;
  settled?: number;
}

/** So long an answer is worth something; a message always is. */
const ANSWER_LIVES_MS = 15 * 60_000;
const AGAIN_MS = 3_000;
/** The PC types and looks for some seconds; one silent for this long was lost on the way. */
export const PATIENCE_MS = 30_000;
/** Settled ones are kept this long, for the line in the chat that says what was answered. */
const REMEMBERED_MS = 7 * 24 * 60 * 60_000;

/** What is pasted and too long for a box becomes such a file. */
export const PASTED = /^pasted-text(?:-\d+)?\.txt$/;

export const isOpen = ({ state }: Pick<Sent, "state">): boolean => state === "sending" || state === "waiting";
/** It did not arrive, or nobody knows: something a person has to be told. */
export const isTrouble = ({ state }: Sent): boolean => state === "expired" || state === "missing" || state === "gone" || state === "refused" || state === "unclear";

/** A key for a dialog is of this moment, and words for one may be a secret: they are not written down. */
const isKept = ({ what }: Sent): boolean => what.kind !== "answer" || !what.question.screen;

/** Of what was sent to a pane, the command whose view may stand in its terminal: the last thing that went in, and not long ago. */
export function openedIn(sent: readonly Sent[], now = Date.now()): Sent | undefined {
  const last = sent.findLast(({ state }) => state === "delivered");
  return last?.opened && now - last.settled! < 10 * 60_000 ? last : undefined;
}

/** Where the requests stand that somebody took back while the store said nothing. */
const TAKEN = "ovis:next-taken";
/** Everything that was sent from this device and not forgotten yet. It outlives the page, so a tap is never lost. */
export class Outbox {
  #items: readonly Sent[] = [];
  #changed = new Set<() => void>();
  /** What is being handed over, one at a time for each pane and kind: a message never overtakes the one before it. */
  #busy = new Set<string>();
  #wake = new Set<() => void>();
  /** Those not written down yet, which reading what is written would lose. */
  #writing = new Set<string>();
  /** Those that could not be written down, or not yet: only this page has them. */
  #loose = new Set<string>();
  /** What was read before that was forgotten may still have it. */
  #forgotten = new Set<string>();

  static async open(): Promise<Outbox> {
    const outbox = new Outbox();
    onKept((key) => { if (key.startsWith("sent:")) void outbox.#read(); });
    await soon(outbox.#read(), STORE_MS, "store");
    return outbox;
  }

  readonly items = (): readonly Sent[] => this.#items;
  readonly subscribe = (changed: () => void): (() => void) => {
    this.#changed.add(changed);
    return () => { this.#changed.delete(changed); };
  };

  /** It is over once the message cannot go with this page any more: it is written down, or where it cannot be, settled. */
  send(address: string, pane: string, what: Sent["what"]): Promise<void> {
    const sent: Sent = { request: uuid(), address, pane, made: Date.now(), what, state: "sending" };
    this.#items = [...this.#items, sent];
    this.#tell();
    // on its way only once it is written down, or a page that dies now would forget it
    this.#writing.add(sent.request);
    const written = isKept(sent) ? write(`sent:${sent.request}`, sent) : Promise.resolve(true);
    return inTime(written).then((kept) => {
      this.#writing.delete(sent.request);
      if (!kept) this.#loose.add(sent.request);
      this.#work();
      // once it is written down after all another tab may take it back
      if (!kept) return Promise.race([this.#settled(sent.request), written.then((kept) => kept ? void this.#loose.delete(sent.request) : this.#settled(sent.request))]);
    });
  }

  #settled(request: string): Promise<void> {
    return new Promise((resolve) => {
      const look = (): void => { if (!this.#items.some((sent) => sent.request === request && isOpen(sent))) { this.#changed.delete(look); resolve(); } };
      this.#changed.add(look);
      look();
    });
  }

  forget(request: string): void {
    this.#forgotten.add(request);
    this.#items = this.#items.filter((sent) => sent.request !== request);
    void keep(`sent:${request}`, undefined);
    this.#tell();
  }
  /** Takes one back for good, and says whether it is this tab's to go on with: not where another was first, or where it stays kept and is handed over later all the same. `leaves`: no tab hands anything over any more. */
  async take(request: string, leaves = false): Promise<boolean> {
    let there = false;
    // no other tab has one that is not written down: it waits for no store that gives no answer
    const asked = write(`sent:${request}`, undefined, (now) => there = now !== undefined && isOpen(now as Sent)), done = await (leaves || this.#loose.has(request) ? inTime(asked) : asked);
    // where the store is silent until this page is gone the next one is told so, or it would hand it over
    if (done === undefined) remember(TAKEN, `${recall(TAKEN) ?? ""} ${request}`);
    this.#items = this.#items.filter((sent) => sent.request !== request);
    this.#tell();
    // what another tab knows to have arrived is shown so
    if (done && !there) void this.#read();
    // asked last: it may have turned out only now that there is no room to write it down
    return done === undefined || (done && there) || this.#loose.delete(request);
  }

  /** The record has it, as this `entry`; without one it goes on without the message. */
  recorded({ request, settled }: Sent, entry?: string): void { void this.#settle(request, entry === undefined ? { state: "missing" } : { state: "delivered", entry, settled: settled! }); }

  /** For when a connection is there again: whatever waits tries at once. */
  wake(): void { for (const go of [...this.#wake]) go(); }

  async #read(): Promise<void> {
    const now = Date.now(), all = await keptUnder<Sent>("sent:");
    const taken = recall(TAKEN), over = taken?.trim().split(" ") ?? [];
    for (const request of [...this.#forgotten, ...over]) all.delete(request);
    if (taken !== null) void Promise.all(over.map((request) => keep(`sent:${request}`, undefined))).then((done) => { if (done.every(Boolean) && recall(TAKEN) === taken) remember(TAKEN, null); });
    for (const [request, { settled }] of all) if (settled && now - settled > REMEMBERED_MS) { all.delete(request); void keep(`sent:${request}`, undefined); }
    // what this tab knows to be settled stays so, whatever it read meanwhile
    const here = new Map(this.#items.map((sent) => [sent.request, sent]));
    const unwritten = this.#items.filter((sent) => (this.#writing.has(sent.request) || this.#loose.has(sent.request) || !isKept(sent)) && !all.has(sent.request));
    // and of one on its way it knows more than was written, but for that another tab had its words go. Unless another has seen it in the record since, or that it is not there
    const known = (sent: Sent, own = here.get(sent.request)): Sent => own && isOpen(own) ? isOpen(sent) ? { ...own, ...sent.went && { went: true, what: sent.what } } : sent : own && (own.entry !== undefined || (sent.entry === undefined && !(sent.settled! > own.settled!))) ? own : sent;
    this.#items = [...[...all.values()].map((sent) => known(sent)), ...unwritten].sort((a, b) => a.made - b.made);
    this.#tell();
    this.#work();
  }

  #tell(): void { for (const changed of this.#changed) changed(); }

  #change(request: string, change: Partial<Sent>): void {
    this.#items = this.#items.map((sent) => sent.request === request ? { ...sent, ...change } : sent);
    this.#tell();
  }

  #work(): void {
    const held = new Set<string>();
    for (const sent of this.#items) {
      const lane = JSON.stringify([sent.address, sent.pane, sent.what.kind]);
      if (!isOpen(sent) || this.#busy.has(lane) || held.has(lane)) continue;
      // what comes after it may be through sooner, where the store is late by then
      if (this.#writing.has(sent.request)) { held.add(lane); continue; }
      this.#busy.add(lane);
      void this.#handOver(sent).finally(() => { this.#busy.delete(lane); this.#work(); });
    }
  }

  async #handOver(sent: Sent): Promise<void> {
    const { request, what } = sent;
    const gone = this.#settled(request).then(() => null);
    this.#change(request, { turn: true });
    // another tab may settle or forget it meanwhile
    const now = (): Sent | undefined => this.#items.find((item) => item.request === request && isOpen(item)), open = (): boolean => now() !== undefined;
    const far = (part: number): void => { if (now()?.went === undefined && open()) this.#change(request, { state: "sending", far: Math.floor(part * 100) }); };
    // the words went from here, and not from another tab or before the page was loaded again
    let here = false;
    const goes = async (): Promise<void> => {
      if (!open()) return;
      here = true;
      this.#change(request, { state: "sending", far: undefined, went: true, what });
      let there = true;
      await keep(`sent:${request}`, { ...now(), turn: undefined }, (kept) => there = kept !== undefined && isOpen(kept as Sent));
      // taken back in another tab, which this one is told of only later
      if (!there) await this.#read();
    };
    while (open()) {
      if (what.kind === "answer" && Date.now() - sent.made > ANSWER_LIVES_MS) return this.#settle(request, { state: "expired" });
      let unsure = navigator.onLine;
      const receipt = await ask(sent, open, gone, () => { unsure = false; }, far, goes).catch(() => null);
      // it was not done now, but an earlier try may have been
      if (receipt?.result === "refused" && receipt.why === "failed" && this.#items.find((item) => item.request === request)?.unsure) return this.#settle(request, { state: "unclear" });
      if (receipt) return this.#settle(request, { state: receipt.result, ...receipt.result === "refused" ? { why: receipt.why, draft: receipt.draft } : receipt.result === "delivered" ? { opened: receipt.opened } : {} });
      if (!open()) return;
      this.#change(request, { state: "waiting", far: undefined, ...unsure || (now()?.went && !here) ? { unsure: true } : {} });
      await new Promise<void>((resolve) => {
        const go = (): void => { clearTimeout(timer); this.#wake.delete(go); resolve(); };
        const timer = setTimeout(go, AGAIN_MS);
        this.#wake.add(go);
      });
    }
  }

  async #settle(request: string, how: Partial<Sent>): Promise<void> {
    this.#change(request, { settled: Date.now(), far: undefined, ...how });
    const sent = this.#items.find((item) => item.request === request);
    if (sent && isKept(sent)) await keep(`sent:${request}`, sent);
  }
}

/**
 * By `address|pane`, the last stop from here that put words back into the line of the terminal, as soon as that is known.
 * They come into the box, and what goes there after them takes their place. Where its answer was lost nobody saw them, and they stay.
 */
export const stops = new Map<string, Promise<string | undefined>>();

/**
 * Hands `sent` over and says what became of it; null where nothing answered, which is worth another try. `never` is called
 * when it surely did not arrive, `far` as its files do, and `goes` before the words follow them. `gone` ends once it is no longer `open`.
 */
async function ask({ request, address, pane, what }: Sent, open: () => boolean, gone: Promise<null>, never: () => void, far: (part: number) => void, goes: () => Promise<void>): Promise<Receipt | null> {
  const at = `${address}/v1/panes/${encodeURIComponent(pane)}`;
  // both are here already where files were chosen; a page that was loaded again waits for them as for the PC
  const later = what.kind === "message" && what.files.length > 0 ? await soon(Promise.all([import("./upload.ts"), import("./photo.ts")]), PATIENCE_MS, "parts").catch(() => undefined) : null;
  if (later === undefined) { never(); return null; }
  const [sends, pictures] = later ?? [];
  if (what.kind === "message" && what.files.some(({ path }) => path === undefined)) {
    // what comes after one that was taken back does not wait for what a browser still does with its files
    const done = await Promise.race([sends!.uploadTo(at, what.files, request, open, far).catch(() => null), gone]);
    if (done === null) { never(); return null; }
    if (!done) return { request, result: "refused", why: "failed" };
    await goes();
  }
  const stop = what.kind === "message" ? await stops.get(`${address}|${pane}`) : undefined;
  // somebody took it back while its files were on their way
  if (!open()) { never(); return null; }
  const numbers = what.kind === "message" ? pictures?.numberedPictures(what.files.map(({ name }) => name)) ?? [] : [];
  const receipt = await act(`${at}/${what.kind}`, what.kind === "answer"
    ? { request, question: what.question.id, options: what.options, text: what.text, screen: what.question.screen?.id, over: what.question.given }
    : { request, conversation: what.conversation, text: what.text, files: what.files.map(({ path }, i) => numbers[i] ? `Image ${numbers[i]}: ${path}` : path), over: what.over, stop });
  if (!receipt) never();
  return receipt;
}

/** Asks a PC for something that types, and gives its receipt; null where the PC was not reached, an error where nobody knows. */
export async function act(url: string, body: { request: string; [more: string]: unknown }): Promise<Receipt | null> {
  const answer = await post(url, JSON.stringify(body), PATIENCE_MS);
  if (!answer) return null;
  if (!answer.ok) return { request: body.request, result: "refused", why: "failed" };
  // a receipt this client does not know: something was done, and nobody can say what
  return Receipt.safeParse(answer.said).data ?? { request: body.request, result: "unclear" };
}

/** Ends a request after so long: `AbortSignal.timeout`, also where a browser does not have it yet (Safari before 16). And once `left` says that nobody waits for it. */
export function within(ms: number, left?: AbortSignal): AbortSignal {
  const over = new AbortController(), end = (): void => over.abort();
  setTimeout(end, ms);
  left?.addEventListener("abort", end);
  return over.signal;
}

/** The whole answer, within `patience`; null where another answered in the PC's place, that could not reach it or wants a sign-in first. */
export async function post(url: string, body: BodyInit, patience: number): Promise<{ ok: boolean; status: number; said: unknown } | null> {
  const over = new AbortController();
  const timer = setTimeout(() => over.abort(), patience);
  try {
    const answer = await fetch(url, { method: "POST", body, signal: over.signal }), { status } = answer;
    if (status === 504) throw new Error("Nobody knows whether the PC took it");
    // the PC itself says that this device may only watch: trying again changes nothing
    if (status === 403 && (Failure.safeParse(await answer.json().catch(() => null)).data?.error.code === "read_only")) return { ok: false, status, said: null };
    return [401, 403, 429, 502, 503].includes(status) ? null : { ok: answer.ok, status, said: answer.ok ? await answer.json() : null };
  } finally { clearTimeout(timer); }
}

/** Also where `crypto.randomUUID` is missing: on a page without HTTPS, as of a PC in the same network. */
export function uuid(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = bytes[6]! & 0x0f | 0x40;
  bytes[8] = bytes[8]! & 0x3f | 0x80;
  return [...bytes].map((byte, i) => (i === 4 || i === 6 || i === 8 || i === 10 ? "-" : "") + byte.toString(16).padStart(2, "0")).join("");
}
