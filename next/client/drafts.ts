import { keep, kept, keptUnder, onKept } from "./kept.ts";
import { later } from "./later.ts";
import type { PcView } from "./pc.ts";
import { paneOf } from "./pcs.ts";
import { isTaken, leased, LEASE_MS, oldName, oldPane, recall, remember } from "./remember.ts";
import { fits, runOf } from "./run.ts";

/** What somebody has written and not sent, for one pane; `to` is the question it was begun as an answer to. */
export interface Draft { text: string; files: readonly File[]; to?: string | undefined }
const NOTHING: readonly File[] = [], NONE: Draft = { text: "", files: NOTHING };

const MESSAGE = "ovis:composer-draft:", LINE = "|line";
/** Where the old client has the words of a pane: what is begun in one of the two goes on in the other. `|line` behind a pane is what waits for its terminal. */
const placeOf = (pane: string): string => pane.endsWith(LINE) ? `ovis:terminal-line:${oldPane(pane.slice(0, -LINE.length))}` : MESSAGE + oldPane(pane);
const addressOf = (pane: string): string => pane.slice(0, pane.indexOf("|"));

/** What that place does not have: files, an answer, words it may not or cannot take. `run`: they are of that one. `secret`: the words stand on no disk. */
interface Own { files: readonly File[]; to?: string | undefined; text?: string; run?: string | undefined; secret?: true }

/** Puts `words` where the old client reads them, null for none; false where they do not stand there then. */
function put(place: string, words: string | null): boolean {
  if (recall(place) === words) return true;
  const message = place.startsWith(MESSAGE), only = place.replace("draft", "agent-only");
  // its word of whose conversation the draft was begun in is about the words before
  if (message) remember(`ovis:composer-thread:${place}`, null);
  // and it never types a quote into a shell
  if (message && words && /^>/m.test(words)) remember(only, "1");
  remember(place, words);
  if (words !== null && recall(place) === words) return true;
  // older words may stand there still
  remember(place, null);
  if (message) remember(only, null);
  return words === null;
}

/** Says where words are that no box shows. */
export const useLeft = later(() => import("./left.tsx"));

/** The drafts of this device, by pane. They are read before the first screen, so a box never fills under one's hands. */
export class Drafts {
  /** What the boxes show, of the panes that were asked for. */
  #shown = new Map<string, Draft>();
  #own: Map<string, Own>;
  /** What each PC runs now, by address; `sure` once it said so itself. */
  #runs = new Map<string, { pc: PcView; run: string; sure: boolean }>();
  #left = new Set<string>();
  #changed = new Set<() => void>();
  /** Counts what did not come from the box itself: then the box takes the draft over. */
  #given = 0;
  /** By pane, counts its changes: what was read is worth something only while nothing newer came. */
  #turn = new Map<string, number>();
  /** Until the old client's sending is over, which ends by itself where that client was closed over it. */
  #until = 0;

  private constructor(own: Map<string, Own>) {
    this.#own = own;
    onKept((key) => {
      if (!key.startsWith("draft:")) return;
      const pane = key.slice("draft:".length), turn = this.#next(pane);
      void kept<Own>(key).then((now) => { if (this.#turn.get(pane) !== turn) return; if (now) this.#own.set(pane, now); else this.#own.delete(pane); this.#again(); });
    });
    // the words, from another tab of either client, or since this page was put aside
    window.addEventListener("storage", ({ key, newValue }) => {
      if (key === null || /^ovis:(?:composer|terminal-line|pane-lifetime)/.test(key)) this.#again();
      // words left their panes there; a copy did not
      if (!key?.startsWith("ovis:unsent:") || !newValue) return;
      const { machine_id, copy } = JSON.parse(newValue) as { machine_id: string; copy?: true }, address = [...this.#runs.keys()].find((one) => oldName(one) === machine_id);
      if (address !== undefined && !copy) { this.#left.add(address); this.#tell(); }
    });
    window.addEventListener("pageshow", ({ persisted }) => { if (persisted) this.#again(); });
  }

  static async open(): Promise<Drafts> { return new Drafts(await keptUnder<Own>("draft:")); }

  readonly given = (): number => this.#given;
  readonly subscribe = (changed: () => void): (() => void) => {
    this.#changed.add(changed);
    return () => { this.#changed.delete(changed); };
  };

  /** What the PCs run decides which words are of their panes. Called before anybody asks for a draft. */
  follow(pcs: readonly PcView[]): void {
    for (const pc of pcs) {
      const { address } = pc, run = runOf(pc), sure = pc.connection === "live", was = this.#runs.get(address);
      if (run === undefined || (was?.run === run && (was.sure || !sure))) { if (was) was.pc = pc; continue; }
      this.#runs.set(address, { pc, run, sure });
      const old: [string, Own][] = [];
      for (const [key, own] of this.#own) if (addressOf(key) === address) {
        // written before the PC said what it runs
        if (own.run === undefined) this.#keep(key, { ...own, run });
        // at once: the boxes are of other terminals now
        else if (sure && own.run !== run) { old.push([key, own]); this.#own.delete(key); }
      }
      this.#again();
      if (sure && (old.length > 0 || !fits(address, run))) this.#settle(address, old, (pane) => was && paneOf(was.pc, pane)?.title);
    }
  }
  /** The words of an earlier run leave the panes at `address`. Those that nothing can take stay on this device's disk, until the page is opened again. */
  #settle(address: string, old: readonly [string, Own][], title: (pane: string) => string | undefined): void {
    import("./earlier.ts").then(async ({ settle }) => {
      const texts = old.map(([key, { text = "" }]) => ({ pane: key.slice(address.length + 1).replace(/\|line$/, ""), text: { kind: key.endsWith(LINE) ? "line" as const : "message" as const, text }, left: () => this.#save(key) }));
      if (await settle(address, this.#runs.get(address)!.run, texts, title) > 0) this.#left.add(address);
      this.#tell();
      // all that reads what is kept by a pane reads it again
      window.dispatchEvent(new StorageEvent("storage"));
    }).catch((error: unknown) => { console.warn(error); setTimeout(() => { this.#settle(address, old, title); }, 10_000); });
  }
  /** Whether words left the panes at `address`, as its runtime was started anew, and nobody has read so. */
  left(address: string): boolean { return this.#left.has(address); }
  readLeft(address: string): void { this.#left.delete(address); this.#tell(); }

  of(pane: string): Draft {
    let shown = this.#shown.get(pane);
    if (!shown) this.#shown.set(pane, shown = this.#read(pane));
    return shown;
  }

  /** What the box holds now. `keeps`: it may stand on this device's disk. */
  write(pane: string, draft: Draft, keeps = true): void {
    // an answer is no message, and the old client has a place of its own for one: what stands in this one waits until that is over
    const { text, files } = draft, to = text || files.length > 0 ? draft.to : undefined, over = this.of(pane).to !== undefined, place = over || to !== undefined ? null : this.#place(pane);
    const shared = keeps && text !== "", stands = place !== null && put(place, shared ? text : null) && shared;
    this.#next(pane);
    this.#keep(pane, { files, to, ...text && !stands && { text }, ...!keeps && { secret: true }, run: this.#runs.get(addressOf(pane))?.run });
    const now = over && to === undefined ? this.#read(pane) : text || files.length > 0 ? draft : NONE;
    if (now.text !== text) this.#given += 1;
    this.#shown.set(pane, now);
    this.#tell();
  }

  /** Puts words into the box from elsewhere, after what stands there. `keeps` is asked about all of them. */
  add(pane: string, { text, files }: Draft, keeps: (all: string) => boolean = () => true): void {
    const now = this.of(pane), all = [now.text, text].filter(Boolean).join("\n");
    this.put(pane, { text: all, files: [...now.files, ...files] }, keeps(all));
  }
  /** Puts `draft` into the box from elsewhere, in place of what stands there. */
  put(pane: string, draft: Draft, keeps = true): void { this.#given += 1; this.write(pane, draft, keeps); }

  /** Where the words of a pane stand for both clients, null while they do not: this PC runs something else, or the old client has them under way. */
  #place(pane: string): string | null {
    const address = addressOf(pane), place = placeOf(pane);
    return fits(address, this.#runs.get(address)?.run) && !isTaken(place) ? place : null;
  }
  #read(pane: string): Draft {
    const { files = NOTHING, to, text = "" } = this.#own.get(pane) ?? {}, place = this.#place(pane), there = place === null || to !== undefined ? "" : recall(place) ?? "";
    const until = leased(placeOf(pane));
    // a moment later, so that it is over by then
    if (until !== null && until > this.#until) { this.#until = until; setTimeout(() => { this.#again(); }, until + LEASE_MS - Date.now() + 50); }
    const all = [text, there].filter(Boolean).join(pane.endsWith(LINE) ? " " : "\n\n");
    return all || files.length > 0 ? { text: all, files, ...to !== undefined && { to } } : NONE;
  }
  #again(): void {
    let fresh = false;
    for (const [pane, was] of this.#shown) {
      const now = this.#read(pane);
      if (now.text === was.text && now.files === was.files && now.to === was.to) continue;
      this.#shown.set(pane, now);
      fresh = true;
    }
    if (!fresh) return;
    this.#given += 1;
    this.#tell();
  }
  #keep(pane: string, own: Own): void {
    if (own.text || own.files.length > 0) this.#own.set(pane, own); else this.#own.delete(pane);
    this.#save(pane);
  }
  #save(pane: string): void {
    const own = this.#own.get(pane);
    void keep(`draft:${pane}`, !own?.secret ? own : own.files.length > 0 ? { files: own.files, to: own.to, run: own.run } : undefined);
  }
  #next(pane: string): number {
    const turn = (this.#turn.get(pane) ?? 0) + 1;
    this.#turn.set(pane, turn);
    return turn;
  }
  #tell(): void { for (const changed of this.#changed) changed(); }
}
