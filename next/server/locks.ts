import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Pane } from "../protocol/v1.ts";
import { Refusal } from "./ask.ts";
import type { Found } from "./runtime.ts";

type At = Pick<Found, "id" | "own" | "term" | "made">;
/** Where a terminal stands: its tab and its workspace, by their ids. */
type Place = readonly string[];
/** herdr-core counts its terminals anew once it was started anew, so that when it was made tells which one is meant. */
const termOf = ({ id, term, made }: At): string => `${term ?? id}${made === undefined ? "" : ` ${made}`}`;
/** The name of its file: Windows takes no `*`. */
const nameOf = (term: string): string => encodeURIComponent(term).replaceAll("*", "%2A");
/** A runtime that has just been started may leave terminals out for a moment. One that is missing for so long is gone. */
const GONE_MS = 60_000;

/**
 * The agents of this PC that somebody locked: no Ovis ends one. A lock is kept by the terminal, so that it goes along to
 * another tab or workspace, and is over once that terminal is: no other gets its name. Each is an empty file of its own in
 * `folder`, so that two servers with one state folder take none from each other.
 */
export class Locks {
  #names: ReadonlySet<string> = new Set();
  /** The folder could not be read just now: another server may have locked one more, so that none is ended. */
  #isUnsure = false;
  /** By its pane, each terminal there is or was. */
  #here = new Map<string, string>();
  /** By the name of its file, where each terminal stood last, and since when it is missing. */
  #stood = new Map<string, { place: Place; missing?: number }>();
  /** The panes that today's Ovis had locked, by its ids, until a reading tells their terminals, and since when all others are there. */
  #before: readonly string[] = [];
  #began: number | null = null;
  /** The folder stands there, by this server or by another one: what today's Ovis had locked is asked for no more. */
  #isThere = false;

  /** `before` is asked once in the life of a PC: as long as there is no `folder`. */
  constructor(private readonly folder: string | null, before: () => readonly string[] = () => []) {
    this.#isThere = this.#read();
    if (!this.#isThere) this.#before = before();
  }

  /** Asked before something ends: another server may have locked one since the last reading. */
  get none(): boolean { this.#read(); return this.#names.size === 0 && this.#before.length === 0 && !this.#isUnsure; }
  /** Whether that one is locked, for who is told of it. */
  has({ id, own }: Pick<Pane, "id" | "own">): boolean {
    const term = this.#here.get(id);
    return this.#before.includes(own ?? id) || (term !== undefined && this.#names.has(nameOf(term)));
  }
  /** The same for who ends it. The error says that nobody knows. */
  guards(pane: Pick<Pane, "id" | "own">): boolean {
    if (this.#isUnsure) throw new Refusal(`Which agents are locked could not be read. Look why this folder cannot be opened: ${this.folder}`);
    return this.has(pane);
  }
  /** Whether a locked one stood in that tab or workspace that the runtime left out just now; or may stand there, as nothing has told yet where one is that today's Ovis had locked. */
  misses(place: string): boolean { return (place !== "" && this.#before.length > 0) || [...this.#stood].some(([name, { place: stood, missing }]) => missing !== undefined && stood.includes(place) && this.#names.has(name)); }

  /** The error says why it is not kept: then it is as it was. */
  set({ id }: Pick<Pane, "id">, on: boolean): void {
    const term = this.#here.get(id);
    if (term === undefined) throw new Error("There is no such pane any more");
    this.#put(nameOf(term), on);
  }

  /** Panes there are, as the runtime just said, and where each stands. */
  reads(panes: readonly At[], placeOf: (pane: string) => Place = () => []): void {
    const now = Date.now(), named = new Set<string>();
    // another server on the same folder has taken those over by now, and somebody may have let go of one since
    if (this.#read() && !this.#isThere) { this.#isThere = true; this.#before = []; }
    for (const pane of panes) {
      const term = termOf(pane), name = nameOf(term), id = pane.own ?? pane.id;
      this.#here.set(pane.id, term);
      this.#stood.set(name, { place: placeOf(pane.id) });
      named.add(name);
      // where it cannot be written down now the next reading tries again
      if (this.#before.includes(id)) try { this.#put(name, true); this.#before = this.#before.filter((one) => one !== id); } catch (error) { console.warn("The lock of an agent could not be kept:", error); }
    }
    for (const [name, stood] of this.#stood) if (!named.has(name)) { stood.missing ??= now; if (now - stood.missing > GONE_MS) this.#stood.delete(name); }
    if (panes.length > 0) this.#began ??= now;
    // an id is given again, and that one was never locked
    if (this.#began !== null && now - this.#began > GONE_MS && !this.#isUnsure) this.#before = [];
    // or they would be asked for anew at the next start
    if (this.#began !== null && this.#before.length === 0 && !this.#isThere && !this.#failed) try { this.#make(); } catch (error) { this.#failed = true; console.warn("The locks of the agents could not be kept:", error); }
  }

  /** false where there is no folder. What was known stays. */
  #read(): boolean {
    if (!this.folder) return true;
    try { this.#names = new Set(readdirSync(this.folder)); this.#isUnsure = false; } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") { this.#isUnsure = false; return false; }
      if (!this.#isUnsure) console.warn("The locks of the agents could not be read:", error);
      this.#isUnsure = true;
    }
    return true;
  }

  #failed = false;
  #make(): void { if (this.folder) mkdirSync(this.folder, { recursive: true, mode: 0o700 }); this.#isThere = true; }

  #put(name: string, on: boolean): void {
    if (this.folder) {
      if (on) { this.#make(); writeFileSync(join(this.folder, name), "", { mode: 0o600 }); } else rmSync(join(this.folder, name), { force: true });
      this.#read();
    }
    // also where somebody deleted the folder, and what was known stays
    const next = new Set(this.#names);
    if (on) next.add(name); else next.delete(name);
    this.#names = next;
  }
}
