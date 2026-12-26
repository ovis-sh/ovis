import { Failure, Receipt, type Question } from "../protocol/v1-first.ts";
import { atOnce, inTime, keep, keptUnder, onKept, STORE_MS, write } from "./kept.ts";
import { soon } from "./soon.ts";
import { fetch, isElsewhere, isReached } from "./way.ts";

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
    /** `after`: the newest entry of the chat when it was written, or of one that was not here yet, when it was typed, as its PC tells. Its own entry comes later than that one. */
    /** `over`: the words in the line of the terminal that this one takes the place of. */
    | { kind: "message"; text: string; files: Attached[]; conversation: string | null; after: string | null; over?: string | undefined; /** The agent was started with it: its record says whether it heard it. */ begun?: true | undefined };
  /** `waiting`: for a connection. `expired`: found none in time and is not sent by itself. `missing`: a message that was delivered, and that the record goes on without. The others are the PC's words. */
  state: "sending" | "waiting" | "expired" | "missing" | "delivered" | "gone" | "refused" | "unclear";
  /** It may have arrived already, though no answer to it did: a connection can end between the two. */
  unsure?: boolean | undefined;
  /** Each of its tries is noted beside it before it goes out (`TRY`). One without this is from before that was so: nobody knows of its tries. */
  noted?: true;
  /** How many percent of its files the PC has, while they are on their way. */
  far?: number | undefined;
  /** This page hands it over now: its words may be with the PC. Without it, it waits for one before it. */
  turn?: true | undefined;
  /** Stopped because an earlier message for the same conversation expired before it. */
  held?: true | undefined;
  /** Its files are there and its words went after them, maybe from another tab: from then on nobody can take it back. */
  went?: true;
  why?: Extract<Receipt, { result: "refused" }>["why"];
  /** The words that stood in that line, where a message can take their place. */
  draft?: string | undefined;
  /** Of a message: its conversation and the entry it was there, once the record had it. Somebody may take it back there later. */
  entry?: string;
  /** A command: it opened a view of its own in the terminal. */
  opened?: true | undefined;
  /** Written where unsent texts are recovered, after its PC left the list. */
  left?: true | undefined;
  settled?: number;
}

/** So long an answer is worth something, and so long a message without a known conversation or PC waits. */
const ANSWER_LIVES_MS = 15 * 60_000, MESSAGE_LIVES_MS = 10 * 60_000;
const AGAIN_MS = 3_000;
/** So long until words are tried again that the device had no room to keep for recovery. */
const RECOVERS_MS = 10_000;
/** The PC types and looks for some seconds; one silent for this long was lost on the way. */
export const PATIENCE_MS = 30_000;
/** Settled ones are kept this long, for the line in the chat that says what was answered. */
const REMEMBERED_MS = 7 * 24 * 60 * 60_000;

/**
 * Beside a message (`sent:`), each of its tries is written down before it goes out, and taken out only by an answer that says
 * for certain that this one did not arrive. So whatever page or tab reads it later knows whether the PC may have it: one
 * without such a note never left, or surely did not arrive. Once it is settled its notes go with that.
 */
const TRY = "try:";
/** Of which messages there are `notes`. */
const triedIn = (notes: Iterable<string>): Set<string> => new Set([...notes].map((note) => note.slice(0, note.indexOf("|"))));
/** As it was written down, with what its notes tell. */
const noticed = (sent: Sent, tried: ReadonlySet<string>): Sent => isOpen(sent) ? { ...sent, unsure: tried.has(sent.request) || !sent.noted || undefined } : sent;

/** What is pasted and too long for a box becomes such a file. */
export const PASTED = /^pasted-text(?:-\d+)?\.txt$/;

export const isOpen = ({ state }: Pick<Sent, "state">): boolean => state === "sending" || state === "waiting";
/** It did not arrive, or nobody knows: something a person has to be told. */
export const isTrouble = ({ state }: Sent): boolean => state === "expired" || state === "missing" || state === "gone" || state === "refused" || state === "unclear";
/** The last answer given to `question` from this device. */
export const answerTo = (sent: readonly Sent[], address: string, question: Question): Sent | undefined =>
  sent.filter((sent) => sent.address === address && sent.what.kind === "answer" && sent.what.question.id === question.id).pop();

/** Whether it was written for the same conversation. */
const isAfter = (one: Sent, first: Sent): boolean => one.address === first.address && one.pane === first.pane && one.what.kind === "message" && first.what.kind === "message" && one.what.conversation === first.what.conversation;

/** A key for a dialog is of this moment, and words for one may be a secret: they are not written down. */
const isKept = ({ what }: Sent): boolean => what.kind !== "answer" || !what.question.screen;

/** Of what was sent to a pane, the command whose view may stand in its terminal: the last thing that went in, and not long ago. */
export function openedIn(sent: readonly Sent[], now = Date.now()): Sent | undefined {
  const last = sent.findLast(({ state }) => state === "delivered");
  return last?.opened && now - last.settled! < 10 * 60_000 ? last : undefined;
}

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
  /** PCs currently in the list; null until known. */
  #known: ReadonlySet<string> | null = null;
  /** Those whose words are being kept for recovery, or could not be a moment ago. */
  #recovering = new Set<string>();
  /** Called once an expired message's PC is gone from the list, to keep its words for recovery. */
  onGone?: (sent: Sent) => Promise<boolean>;

  static async open(onGone?: (sent: Sent) => Promise<boolean>): Promise<Outbox> {
    const outbox = new Outbox();
    if (onGone) outbox.onGone = onGone;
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
  send(address: string, pane: string, what: Sent["what"], /** Of one that its PC has already. */ request = uuid()): Promise<void> {
    const sent: Sent = { request, address, pane, made: Date.now(), what, state: "sending", noted: true };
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
    void this.#ends(request);
    this.#tell();
  }
  /** Whether only this page has it: it could not be written down, or is not yet. */
  isLoose(request: string): boolean { return this.#writing.has(request) || this.#loose.has(request); }
  /** Takes one back for good. `goes` puts it elsewhere, at once, and says false where it is too late for that. Where another tab was first, or a store that gives no answer has it, it is not asked, and all stays as it is. */
  async take(request: string, goes: () => boolean): Promise<void> {
    // it stands there before it is gone from here: the page may end between the two
    const taken = (): boolean => {
      if (!goes()) return false;
      this.#items = this.#items.filter((sent) => sent.request !== request);
      this.#tell();
      return true;
    };
    // no other tab has one that only this page has: it waits for no answer
    if (!this.isLoose(request)) await atOnce([`sent:${request}`, `${TRY}${request}|`], (now) => {
      const kept = now.get(`sent:${request}`) as Sent | undefined;
      return new Map(kept && isOpen(kept) && taken() ? [...now.keys()].map((key) => [key, undefined]) : []);
    });
    else if (taken()) await keep(`sent:${request}`, undefined);
  }

  /** The record has it, as this `entry`; without one it goes on without the message. */
  recorded({ request, settled }: Sent, entry?: string): void { void this.#settle(request, entry === undefined ? { state: "missing" } : { state: "delivered", entry, settled: settled! }); }

  /** For when a connection is there again: whatever waits tries at once. */
  wake(): void { for (const go of [...this.#wake]) go(); }

  /** Tells which PCs are in the list now; null while that is not known yet. */
  know(addresses: ReadonlySet<string> | null): void {
    const had = this.#known !== null;
    this.#known = addresses;
    if (!addresses) return;
    if (!had || this.#items.some((sent) => isOpen(sent) && this.#isGone(sent.address))) this.wake();
    this.#work();
  }

  #isGone(address: string): boolean { return this.#known !== null && !this.#known.has(address) && !isElsewhere(address); }

  /** Where its words cannot be kept, as on a device without room, it is tried again. */
  #recover(sent: Sent): void {
    const { request } = sent;
    if (!this.onGone || this.#recovering.has(request)) return;
    this.#recovering.add(request);
    const over = (): void => { this.#recovering.delete(request); };
    void this.onGone(sent).catch(() => false).then((saved) => {
      if (!saved) { setTimeout(() => { over(); this.#work(); }, RECOVERS_MS); return; }
      over();
      const now = this.#items.find((item) => item.request === request);
      if (!now) return;
      this.#change(request, { left: true });
      // it may have been forgotten in another tab
      if (isKept(now)) void keep(`sent:${request}`, { ...now, left: true }, (kept) => kept !== undefined);
    });
  }

  async #read(): Promise<void> {
    const now = Date.now(), [notes, all] = await Promise.all([keptUnder(TRY), keptUnder<Sent>("sent:")]), tried = triedIn(notes.keys());
    for (const request of this.#forgotten) all.delete(request);
    for (const [request, { settled }] of all) if (settled && now - settled > REMEMBERED_MS) { all.delete(request); void keep(`sent:${request}`, undefined); }
    // what this tab knows to be settled stays so, whatever it read meanwhile
    const here = new Map(this.#items.map((sent) => [sent.request, sent]));
    const unwritten = this.#items.filter((sent) => (this.isLoose(sent.request) || !isKept(sent)) && !all.has(sent.request));
    // and of one on its way it knows more than was written, but for that another tab had its words go. Unless another has seen it in the record since, or that it is not there
    const known = (sent: Sent, own = here.get(sent.request)): Sent => own && isOpen(own) ? isOpen(sent) ? { ...own, ...sent.went && { went: true, what: sent.what } } : sent : own && (own.entry !== undefined || (sent.entry === undefined && !(sent.settled! > own.settled!))) ? own : sent;
    this.#items = [...[...all.values()].map((sent) => known(noticed(sent, tried))), ...unwritten].sort((a, b) => a.made - b.made);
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
      if (sent.state === "expired" && sent.what.kind === "message" && !sent.left && this.#isGone(sent.address)) this.#recover(sent);
      const lane = JSON.stringify([sent.address, sent.pane, sent.what.kind]);
      if (!isOpen(sent) || this.#busy.has(lane) || held.has(lane)) continue;
      // what comes after it may be through sooner, where the store is late by then
      if (this.#writing.has(sent.request)) { held.add(lane); continue; }
      this.#busy.add(lane);
      void this.#handOver(sent).finally(() => { this.#busy.delete(lane); this.#work(); });
    }
  }

  #open(request: string): Sent | undefined { return this.#items.find((sent) => sent.request === request && isOpen(sent)); }

  async #handOver(sent: Sent): Promise<void> {
    const { request, what } = sent;
    const gone = this.#settled(request).then(() => null);
    this.#change(request, { turn: true });
    // another tab may settle or forget it meanwhile
    const open = (): boolean => this.#open(request) !== undefined;
    const far = (part: number): void => { if (open() && !this.#open(request)!.went) this.#change(request, { state: "sending", far: Math.floor(part * 100) }); };
    const pause = (): Promise<void> => new Promise<void>((resolve) => {
      const go = (): void => { clearTimeout(timer); this.#wake.delete(go); resolve(); };
      const timer = setTimeout(go, AGAIN_MS);
      this.#wake.add(go);
    });
    while (open()) {
      const age = Date.now() - sent.made;
      if (what.kind === "answer" ? age > ANSWER_LIVES_MS : (what.conversation === null || this.#isGone(sent.address)) && age > MESSAGE_LIVES_MS) return this.#expire(request);
      // after 10 minutes, wait until the live list says whether another PC is still there before sending
      if (what.kind === "message" && age > MESSAGE_LIVES_MS && this.onGone && this.#known === null && !isReached(sent.address) && !isElsewhere(sent.address)) {
        this.#change(request, { state: "waiting", far: undefined });
        await pause();
        continue;
      }
      const note = `${request}|${uuid()}`;
      // an error says nothing of whether it arrived, but for one without any network
      let never = navigator.onLine === false;
      const receipt = await ask(sent, open, gone, () => { never = true; }, far, () => this.#goes(sent, note)).catch(() => null);
      // it was not done now, but another try may have been
      if (receipt?.result === "refused" && receipt.why === "failed" && await this.#never(sent, note)) return this.#settle(request, { state: "unclear" });
      if (receipt) return this.#settle(request, { state: receipt.result, ...receipt.result === "refused" ? { why: receipt.why, draft: receipt.draft } : receipt.result === "delivered" ? { opened: receipt.opened } : {}, ..."place" in receipt && receipt.place && what.kind === "message" && { what: { ...what, ...receipt.place } } });
      // a note that is new to this page may be of a try that another tab has on its way right now, of which that one will tell
      const unsure = !never || (await this.#never(sent, note) && this.#open(request)?.unsure);
      if (!open()) return;
      this.#change(request, { state: "waiting", far: undefined, unsure: unsure || undefined });
      await pause();
    }
  }

  /** Notes a try before its words go out, and says false where somebody took the message back or it is settled. */
  async #goes(sent: Sent, note: string): Promise<boolean> {
    const { request, what } = sent, key = `sent:${request}`;
    if (!this.#open(request)) return false;
    const files = what.kind === "message" && what.files.length > 0 && { went: true as const, what };
    this.#change(request, { far: undefined, ...files });
    if (!isKept(sent)) return true;
    let stands = true;
    await inTime(atOnce([key], (all) => {
      const kept = all.get(key) as Sent | undefined;
      stands = kept ? isOpen(kept) : this.isLoose(request);
      return new Map<string, unknown>(kept && stands ? [[TRY + note, true], ...files && !kept.went ? [[key, { ...kept, ...files }] as const] : []] : []);
    }));
    // in another tab, which this one is told of only later
    if (!stands) await this.#read();
    return this.#open(request) !== undefined;
  }

  /** That try surely did not arrive, so its note goes. Says whether another one may have, from this page or any other. */
  async #never(sent: Sent, note: string): Promise<boolean> {
    let others = this.#open(sent.request)?.unsure === true;
    // of one that only this page has no other knows
    if (isKept(sent) && !this.isLoose(sent.request)) await inTime(atOnce([`${TRY}${sent.request}|`], (notes) => {
      others = !sent.noted || [...notes.keys()].some((one) => one !== TRY + note);
      return new Map([[TRY + note, undefined]]);
    }));
    return others;
  }

  /**
   * Found no connection in time. What was written after a message, for the same conversation, does not go without it, and
   * stops in the same moment: between the two another tab, or this page loaded again, would send it alone.
   */
  async #expire(request: string): Promise<void> {
    const stopped = (all: readonly Sent[]): Sent[] => {
      const first = all.find((one) => one.request === request);
      if (!first || !isOpen(first)) return [];
      return all.filter((one) => one === first || (isOpen(one) && one.made >= first.made && isAfter(one, first)))
        .map((one): Sent => ({ ...one, state: "expired", settled: Date.now(), turn: undefined, far: undefined, held: one !== first && !one.unsure || undefined }));
    };
    let all: readonly Sent[] | undefined;
    await inTime(atOnce(["sent:", TRY], (now) => {
      const under = (prefix: string): string[] => [...now.keys()].filter((key) => key.startsWith(prefix)), tried = triedIn(under(TRY).map((note) => note.slice(TRY.length)));
      const kept = under("sent:").map((key) => noticed(now.get(key) as Sent, tried)), only = this.#items.filter((sent) => !now.has(`sent:${sent.request}`) && (this.isLoose(sent.request) || !isKept(sent)));
      all = stopped([...kept, ...only]);
      return new Map(all.filter((sent) => now.has(`sent:${sent.request}`)).flatMap((sent) => [[`sent:${sent.request}`, sent] as const, ...under(`${TRY}${sent.request}|`).map((note) => [note, undefined] as const)]));
    }));
    // a store that gives no answer has it later, in its turn
    const now = new Map((all ?? stopped(this.#items)).map((sent) => [sent.request, sent]));
    // another tab has settled it, or took it back
    if (now.size === 0) return this.#read();
    this.#items = this.#items.map((sent) => now.get(sent.request) ?? sent);
    this.#tell();
  }

  async #settle(request: string, how: Partial<Sent>): Promise<void> {
    this.#change(request, { settled: Date.now(), far: undefined, ...how });
    const sent = this.#items.find((item) => item.request === request);
    if (sent && isKept(sent)) await this.#ends(request, sent);
  }
  /** It is kept as it `sent` in the end, or not at all, and nobody asks about its tries any more. */
  async #ends(request: string, sent?: Sent): Promise<void> {
    await inTime(atOnce([`${TRY}${request}|`], (notes) => new Map([[`sent:${request}`, sent], ...[...notes.keys()].map((note) => [note, undefined] as const)])));
  }
}

/**
 * By `address|pane`, the last stop from here that put words back into the line of the terminal, as soon as that is known.
 * They come into the box, and what goes there after them takes their place. Where its answer was lost nobody saw them, and they stay.
 */
export const stops = new Map<string, Promise<string | undefined>>();

/**
 * Hands `sent` over and says what became of it; null where nothing answered, which is worth another try. `never` is called
 * when it surely did not arrive, `far` as its files do, and `goes` before the words go out, which says whether they still are to. `gone` ends once it is no longer `open`.
 */
async function ask({ request, address, pane, what }: Sent, open: () => boolean, gone: Promise<null>, never: () => void, far: (part: number) => void, goes: () => Promise<boolean>): Promise<Receipt | null> {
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
  }
  const stop = what.kind === "message" ? await stops.get(`${address}|${pane}`) : undefined;
  // somebody took it back while its files were on their way
  if (!open() || !await goes()) { never(); return null; }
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
