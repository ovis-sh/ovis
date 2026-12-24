import type { Pane } from "../protocol/v1.ts";
import { keep, keptUnder, onKept } from "./kept.ts";
import type { PcView } from "./pc.ts";
import { paneOf } from "./pcs.ts";

/** The finished panes somebody has looked at on this device, as `address|pane`, each with the time it had finished, until they go on to something else. */
export class ReadMarks {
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

  /** Forgets the marks of panes that are no longer finished, or no longer there. */
  follow(pcs: readonly PcView[]): void {
    const over = [...this.all.keys()].filter((key) => {
      const at = key.indexOf("|"), pc = pcs.find(({ address }) => address === key.slice(0, at));
      // the first PC names the others: only while it speaks is one that is missing gone
      return (pc ?? pcs[0])?.connection === "live" && !(pc && isRead(this.all, key, paneOf(pc, key.slice(at + 1))));
    });
    if (over.length === 0) return;
    this.#set(new Map([...this.all].filter(([key]) => !over.includes(key))));
    for (const key of over) void keep(`read:${key}`, undefined);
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
