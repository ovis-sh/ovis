import type { Told } from "./jsonl.ts";

/** What goes on after a turn, as the record of an agent tells it. */
export interface GoesOn {
  /** Something that its last turn started in the background goes on; "unknown" where none is seen that does, and the turn began before what was read. */
  background?: true | "unknown";
  /** When it goes on by itself, as its last turn set. */
  wakes?: number;
}

/** Follows what a record tells, one after the other, for what an agent has started and has not told the end of. */
export class Work {
  /** By its name, the turn that started it, and whether it has ended. */
  readonly #tasks = new Map<string, { turn: number; over: boolean }>();
  /** By a call that has no answer yet, what it wrote to. */
  readonly #to = new Map<string, string>();
  #turn = 0;
  #wakes = 0;

  /** `begins`: what is told goes back to where a turn began, or the record did. */
  constructor(private begins: boolean) {}

  take(item: Told): void {
    if (item.type === "call" && item.to) this.#to.set(item.call, item.to);
    else if (item.type === "answer") {
      const to = this.#to.get(item.call), task = item.background ?? (item.ok && to && this.#tasks.has(to) ? to : undefined);
      this.#to.delete(item.call);
      if (task) this.#tasks.set(task, { turn: this.#turn, over: false });
    } else if (item.type === "ended") for (const [name, task] of this.#tasks) { if (item.background === null || item.background === name) task.over = true; }
    else if (item.type === "wakes") this.#wakes = item.at;
    else if (beginsTurn(item)) {
      this.#turn += 1;
      this.#wakes = 0;
      this.begins = true;
    }
  }

  get goesOn(): GoesOn {
    const background = [...this.#tasks.values()].some(({ turn, over }) => !over && turn === this.#turn) || (this.begins ? undefined : "unknown");
    return { ...background && { background }, ...this.#wakes > 0 && { wakes: this.#wakes } };
  }
}

/** A message that the turn got on its way begins none. */
export const beginsTurn = (item: Told): boolean => item.type === "user" && !item.during;
