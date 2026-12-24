import type { Told } from "./jsonl.ts";

/** What goes on after a turn, as the record of an agent tells it. */
export interface GoesOn {
  /** Something that its last turn started in the background goes on; "unknown" where none is seen that does, and the turn began before what was read. */
  background?: true | "unknown";
  /** When it goes on by itself, as its last turn set; 0 where that was taken back. */
  wakes?: number;
}

/** Follows what a record tells, one after the other, for what an agent has started and has not told the end of. */
export class Work {
  /** By its name, the turn that started it, and whether it has ended. */
  readonly #tasks = new Map<string, { turn: number; over: boolean } & Pick<Call, "apart" | "until">>();
  readonly #calls = new Map<string, Pick<Call, "apart" | "until">>();
  #turn = 0;
  #wakes: number | undefined;
  /** The turn is over, and the next message begins one. */
  #over: boolean;

  /** `begins`: what is told goes back to where a turn began, or the record did. `steers`: a message before its turn is over got in on the way, which nothing else says. */
  constructor(private begins: boolean, private readonly steers: boolean) { this.#over = begins; }

  take(item: Told): void {
    if (item.type === "call") {
      const { apart, until } = item;
      this.#over = false;
      if (apart || until) this.#calls.set(item.call, { apart, until });
    } else if (item.type === "over") this.#over = true;
    else if (item.type === "answer") {
      const { apart, until } = this.#calls.get(item.call) ?? {};
      this.#calls.delete(item.call);
      if (item.background) this.#tasks.set(item.background, { turn: this.#turn, over: false, apart, until });
    } else if (item.type === "ended") for (const [name, task] of this.#tasks) { if (item.background === null || item.background === name) task.over = true; }
    else if (item.type === "wakes") this.#wakes = item.at;
    else if (beginsTurn(item) && (!this.steers || this.#over)) {
      this.#over = false;
      this.#turn += 1;
      this.#wakes = undefined;
      this.begins = true;
    }
  }

  get goesOn(): GoesOn {
    const background = [...this.#tasks.values()].some(({ turn, over, apart, until = Infinity }) => !over && !apart && turn === this.#turn && until > Date.now()) || (this.begins ? undefined : "unknown");
    return { ...background && { background }, ...this.#wakes !== undefined && { wakes: this.#wakes } };
  }
}

type Call = Extract<Told, { type: "call" }>;

/** A message that the turn got on its way begins none. */
export const beginsTurn = (item: Told): boolean => item.type === "user" && !item.during;
/** Whether a turn begins among these for sure. */
export function begunIn(told: readonly Told[], steers: boolean): boolean {
  let over = !steers;
  return told.some((item) => { if (item.type === "over") over = true; return over && beginsTurn(item); });
}
