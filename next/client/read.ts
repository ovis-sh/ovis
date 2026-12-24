import type { Pane } from "../protocol/v1.ts";
import { keep, keptUnder, onKept } from "./kept.ts";
import { within } from "./outbox.ts";
import type { PcView } from "./pc.ts";
import { paneOf } from "./pcs.ts";

/** A PC that took a mark says so at once; one that did not is told again after a while. */
const PATIENCE_MS = 10_000;
const AGAIN_MS = 3_000;

/** The finished panes somebody has looked at on this device, as `address|pane`, each with the time it had finished, until their PC calls them read on every device. */
export class ReadMarks {
  /** The marks their PC was told of, or is being told. */
  #told = new Map<string, number | null>();
  #changed = new Set<() => void>();
  private constructor(private all: ReadonlyMap<string, number | null>) {
    // one key for each mark, so that two tabs do not undo each other's
    onKept((key) => { if (key.startsWith("read:")) void this.#refresh(); });
  }
  static async open(): Promise<ReadMarks> { return new ReadMarks(await marks()); }

  readonly panes = (): ReadonlyMap<string, number | null> => this.all;
  readonly subscribe = (changed: () => void): (() => void) => {
    this.#changed.add(changed);
    return () => { this.#changed.delete(changed); };
  };

  add(key: string, pane: Pane): void {
    const since = pane.since ?? null;
    if (this.all.get(key) === since) return;
    this.#set(new Map(this.all).set(key, since));
    void keep(`read:${key}`, since);
  }

  /** Forgets the marks of panes that are no longer finished, or no longer there, and tells the PCs that answer of the others. */
  follow(pcs: readonly PcView[]): void {
    const over = [...this.all.keys()].filter((key) => {
      const at = key.indexOf("|"), pc = pcs.find(({ address }) => address === key.slice(0, at));
      // the first PC names the others: only while it speaks is one that is missing gone
      return (pc ?? pcs[0])?.connection === "live" && !(pc && isRead(this.all, key, paneOf(pc, key.slice(at + 1))));
    });
    for (const [key, since] of this.all) if (!over.includes(key) && pcs.some(({ address, connection }) => connection === "live" && key.startsWith(`${address}|`))) void this.#tell(key, since);
    if (over.length === 0) return;
    this.#set(new Map([...this.all].filter(([key]) => !over.includes(key))));
    for (const key of over) { this.#told.delete(key); void keep(`read:${key}`, undefined); }
  }

  async #tell(key: string, since: number | null): Promise<void> {
    if (this.#told.get(key) === since) return;
    this.#told.set(key, since);
    const at = key.indexOf("|");
    const arrived = await fetch(`${key.slice(0, at)}/v1/panes/${encodeURIComponent(key.slice(at + 1))}/seen`, { method: "POST", body: JSON.stringify({ since }), signal: within(PATIENCE_MS) }).then(({ status }) => status < 500, () => false);
    if (arrived || this.#told.get(key) !== since) return;
    this.#told.delete(key);
    // who listens has the marks followed again
    setTimeout(() => this.#set(this.all), AGAIN_MS);
  }

  async #refresh(): Promise<void> {
    const before = this.all, all = await marks();
    // a mark made here meanwhile is not in what was read
    if (this.all === before) this.#set(all); else await this.#refresh();
  }

  #set(all: ReadonlyMap<string, number | null>): void {
    this.all = all;
    for (const changed of this.#changed) changed();
  }
}

const marks = (): Promise<Map<string, number | null>> => keptUnder("read:");
/** Whether `pane` is finished, and was looked at since. */
export const isRead = (marks: ReadonlyMap<string, number | null>, key: string, pane: Pane | undefined): boolean => pane?.status === "done" && marks.get(key) === (pane.since ?? null);
