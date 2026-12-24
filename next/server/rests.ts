import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Agent } from "../agents/agent.ts";
import { agentOf } from "../agents/index.ts";
import type { Entry, Pane } from "../protocol/v1.ts";
import type { Chats } from "./chats.ts";
import type { Runtime } from "./runtime.ts";

/** What the list tells of a pane besides what its runtime says. */
type More = Pick<Pane, "since" | "said" | "failed" | "suggestion">;

/**
 * So many readings after a change of its status a pane is looked at: a record gets its last line, and a suggestion is
 * there, some seconds after the turn. Then not again, so a list of panes at rest costs nothing.
 */
const LOOKS = 10;
/** So many are looked at together: a first list of a hundred must not hold up the next readings of the runtime. */
const TOGETHER = 8;
/** So long the list waits for the first look at one, lest its row changes its words and its place a moment after it came. */
const WAIT_MS = 500;
/** So long after its work in the background is over an agent still counts as at it: the turn begins only now that the end of the work sets off. */
const WAKES_MS = 10_000;
/** So long after its turn at most: what goes on may be a server, which no end comes from. */
const BACKGROUND_MS = 30 * 60_000;

interface Known {
  /** The runtime's mark of it: a change that nobody was there to see counts too. */
  mark: string; agent: string; looks: number; looking: boolean; looked: boolean; more: More;
  /** When it was first seen like this, and until when it counts as going on in the background: for ever while something it started there does. */
  from: number; busy: number;
  /** It rested before anybody asked, so its last line is long said: once its record ends with that it is looked at no more. */
  old: boolean;
  /** Each `since` told of it, for the record may tell a better one within the first seconds. */
  told: Set<number | null>;
  seen: boolean;
}
interface Due { pane: Pane; known: Known; looked: () => void }

const goesOn = ({ busy, more, from }: Known): boolean => busy > Date.now() && (busy < Infinity || Date.now() - (more.since ?? from) < BACKGROUND_MS);

/** Since when each agent is as it is, what it said last, whether an error ended its turn, and what it proposes: from its record and its screen. */
export class Rests {
  #known: Map<string, Known> | undefined;
  #due: Due[] = [];
  #looking = 0;
  /** By pane, when the work ended that somebody looked at: where the runtime keeps no word of it. */
  #seen: Map<string, number>;

  /** `file` null keeps what was seen only while this runs. */
  constructor(private readonly runtime: Runtime, private readonly chats: Chats, private readonly file: string | null = null) {
    this.#seen = new Map();
    if (file) try { this.#seen = new Map(Object.entries(JSON.parse(readFileSync(file, "utf8")) as Record<string, number>)); } catch { /* none yet */ }
  }

  /** Somebody looked at the work of `pane` that ended at `since`; of work that ended later it says nothing. */
  async seen(pane: string, since: number | null): Promise<void> {
    if (await this.runtime.seen(pane, since)) return;
    const known = this.#known?.get(pane);
    if (known?.told.has(since)) known.seen = true;
  }

  /** Whether somebody looked at it, which is forgotten with its next work. */
  #wasSeen(pane: string, status: Pane["status"], { seen }: Known, since: number | undefined): boolean {
    const kept = this.#seen.get(pane);
    if (status !== "done") {
      if (this.#seen.delete(pane)) this.#write();
      return false;
    }
    if (seen && since !== undefined && since !== kept) {
      this.#seen.set(pane, since);
      this.#write();
    }
    return seen || (since !== undefined && since === kept);
  }

  #write(): void {
    if (this.file) try {
      writeFileSync(`${this.file}.new`, JSON.stringify(Object.fromEntries(this.#seen)), { mode: 0o600 });
      renameSync(`${this.file}.new`, this.file);
    } catch (error) { console.warn(error); }
  }

  /** `panes` with what is known of them. A first look is waited for, but not long: the next reading tells what it saw. */
  async of(panes: readonly Pane[], marks: ReadonlyMap<string, string>): Promise<Pane[]> {
    const old = !this.#known, all = this.#known ??= new Map(), now = Date.now();
    for (const known of [all, this.#seen]) for (const id of known.keys()) if (!panes.some((pane) => pane.id === id)) known.delete(id);
    const first: Promise<void>[] = [], due: Due[] = [];
    for (const pane of panes) {
      if (!pane.agent) { all.delete(pane.id); continue; }
      const mark = marks.get(pane.id) ?? pane.status, before = all.get(pane.id), same = before?.mark === mark && before?.agent === pane.agent.id;
      const known: Known = same ? before! : { mark, agent: pane.agent.id, looks: 0, looking: false, looked: false, more: {}, from: now, busy: 0, old: old && pane.status !== "working", told: new Set(), seen: false };
      all.set(pane.id, known);
      const resting = pane.status === "idle" || pane.status === "done";
      const wanted = (known.busy === Infinity && goesOn(known)) || (known.looks < LOOKS && (resting || (pane.status === "working" && !pane.since && !pane.background)));
      if (known.looking || !wanted) continue;
      const { promise, resolve } = Promise.withResolvers<void>();
      due.push({ pane, known, looked: resolve });
      if (!same) first.push(promise);
    }
    // who was looked at least comes first
    this.#due = due.sort((a, b) => a.known.looks - b.known.looks);
    this.#look();
    if (first.length > 0) await Promise.race([Promise.all(first), Bun.sleep(WAIT_MS)]);
    return panes.map((pane) => {
      const known = pane.agent ? all.get(pane.id) : undefined;
      if (!known) return pane;
      if (goesOn(known)) return { ...pane, status: "working", background: true };
      // that it has finished is told only once somebody looked, unless that takes too long
      if (pane.status === "done" && !known.looked && !known.old && this.#background(pane) && Date.now() - known.from < WAKES_MS) return { ...pane, status: "working" };
      const told = { ...known.more, ...pane };
      known.told.add(told.since ?? null);
      return this.#wasSeen(pane.id, pane.status, known, told.since) ? { ...told, status: "idle" } : told;
    });
  }

  /** Looks at those that are due, one after the other in each of a few places. */
  #look(): void {
    while (this.#looking < TOGETHER) {
      const next = this.#due.shift();
      if (!next) return;
      const { pane, known, looked } = next;
      // once its record was read so often, only the screen is looked at for what goes on
      const read = known.looks < LOOKS;
      if (read) known.looks += 1;
      known.looking = true;
      this.#looking += 1;
      // of a pane that ends just now nothing can be read
      void (read ? this.#read(pane, known) : this.#watch(pane, known)).then(() => { known.looked = true; }, () => { if (read) known.looks -= 1; }).finally(() => { known.looking = false; this.#looking -= 1; looked(); this.#look(); });
    }
  }

  /** What tells on its screen that something goes on in the background, where its runtime does not. */
  #background({ agent }: Pane): Agent["background"] {
    return this.runtime.tellsBackground ? undefined : agentOf(agent!.id)?.background;
  }

  /** What an earlier turn started is on the screen too, so that alone never says that this one's goes on, only that nothing does. */
  async #watch(pane: Pane, known: Known): Promise<void> {
    if (this.#background(pane)?.shown(await this.runtime.screen(pane.id)) === false) known.busy = Date.now() + WAKES_MS;
  }

  async #read(pane: Pane, known: Known): Promise<void> {
    const { id, agent, status } = pane, resting = status !== "working", program = agentOf(agent!.id), background = resting ? this.#background(pane) : undefined;
    const [{ entries, background: started = false, wakes = 0 }, screen] = await Promise.all([this.chats.last(id), resting && (program?.suggestion || background) ? this.runtime.screen(id) : null]);
    const last = entries.findLast(({ type }) => type !== "files"), failed = resting && last?.type === "note" && last.failed === true;
    // for a runtime that does not know since when: an agent works since it was written to, and rests since its last line
    const since = (resting ? last : entries.findLast(({ type }) => type === "user"))?.at;
    const said = resting ? lineOf(failed ? last : entries.findLast(({ type }) => type === "text")) : undefined;
    const suggestion = screen === null ? null : program?.suggestion?.(screen);
    // where its record is not found for a moment, what is known stays
    known.more = { ...entries.length === 0 && known.more, ...since ? { since } : {}, ...said ? { said } : {}, ...failed ? { failed } : {}, ...suggestion ? { suggestion } : {} };
    const now = Date.now(), shown = started && background && screen !== null ? background.shown(screen) : false;
    if (resting && wakes > now) known.busy = wakes + WAKES_MS;
    // under a dialog its screen does not tell, and its record alone counts
    else known.busy = shown ?? entries.length > 0 ? Infinity : Math.min(known.busy, now + WAKES_MS);
    // its record ends with its own words, so there is no more to come
    if (known.old && !goesOn(known) && (failed || last?.type === "text")) known.looks = LOOKS;
  }
}

/** The last line of what was said, without its Markdown. */
const lineOf = (entry: Entry | undefined): string | undefined => entry && "text" in entry
  ? entry.text.replace(/^```[^]*?^```/gm, "").split("\n").map((line) => line.replace(/^\s*(?:#+|[-*+>]|\d+\.)\s+/, "").replace(/\*\*|__|`/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").trim()).findLast((line) => /[\p{L}\p{N}]/u.test(line))?.slice(0, 300)
  : undefined;
