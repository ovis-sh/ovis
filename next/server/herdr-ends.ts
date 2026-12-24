import { readFileSync } from "node:fs";
import type { Status } from "../protocol/v1.ts";
import { writePrivate } from "./private.ts";

/** An agent as herdr tells of it: `change` counts on with each change of its status. */
interface Told { pane: string; terminal: string; change: number; status: Status }
interface Known { terminal: string; change: number; busy: boolean; ended: boolean }

/** Between two readings further apart than this, what an agent did is not known. */
const NEAR_MS = 10_000;

/**
 * Who has finished though herdr calls it idle. herdr says `done` until somebody looked, and takes the pane in front of its
 * own window for looked at. That pane stays in front when they leave the PC, also once they closed the window, and when they
 * go on in a browser or on a phone: so the very agent they left at work never finished. An agent that herdr took for
 * another one while it worked ends as `idle` as well, wherever it is. In `file` this outlives the server.
 */
export class Ends {
  #known = new Map<string, Known>();
  #at = 0;
  #written = "";

  constructor(private readonly file: string | null) {
    if (file) try { this.#known = new Map((JSON.parse(readFileSync(file, "utf8")) as [string, Known][]).map(([pane, { terminal, change }]) => [pane, { terminal, change, busy: false, ended: true }])); } catch { /* none yet */ }
  }

  /** Those of all agents that have finished, by their panes. `front`: the pane herdr has in front. */
  of(agents: readonly Told[], front: string | null | undefined): ReadonlySet<string> {
    const before = this.#known, now = Date.now(), near = now - this.#at < NEAR_MS;
    this.#at = now;
    this.#known = new Map(agents.map(({ pane, terminal, change, status }) => {
      const last = before.get(pane), was = last?.terminal === terminal ? last : undefined, busy = status === "working" || status === "blocked";
      // of one that changed while nobody read, and is not in front, herdr knows: it said `done` until somebody was at its window
      const ended = was !== undefined && !busy && status !== "done" && (was.change === change ? was.ended : near ? was.busy || was.ended : pane === front);
      return [pane, { terminal, change, busy, ended }];
    }));
    const ended = [...this.#known].filter(([, known]) => known.ended), text = JSON.stringify(ended.map(([pane, { terminal, change }]) => [pane, { terminal, change }]));
    if (this.file && text !== this.#written) try {
      writePrivate(this.file, text);
      this.#written = text;
    } catch (error) { console.warn(error); }
    return new Set(ended.map(([pane]) => pane));
  }
}
