import type { Step, Task } from "../protocol/v1.ts";
import type { Told } from "./jsonl.ts";
import { summaryOf } from "./summary.ts";

/** What goes on after a turn, as the record of an agent tells it. */
export interface GoesOn {
  /** Something that its last turn started in the background goes on; "unknown" where none is seen that does, and the turn began before what was read. */
  background?: true | "unknown";
  /** When it goes on by itself, as its last turn set. */
  wakes?: number;
}

/** So many steps of a plan are kept, and so many things that have ended. */
const STEPS = 100, ENDED = 10;

/** Follows what a record tells, one after the other, for what an agent has started, and for the plan it keeps. */
export class Work {
  /** By its name, with the turn that started it. The one that ended last stands last. */
  readonly #tasks = new Map<string, Task & { turn: number }>();
  /** By a call that has no answer yet, what it is about, and what it wrote to. */
  readonly #calls = new Map<string, { title: string; at: number | null; to: string | undefined }>();
  #plan = new Map<string, Step>();
  #turn = 0;
  #wakes = 0;

  /** `begins`: what is told goes back to where a turn began, or the record did. */
  constructor(private begins: boolean) {}

  take(item: Told): void {
    if (item.type === "call") this.#calls.set(item.call, { title: summaryOf(item), at: item.at, to: item.to });
    else if (item.type === "answer") this.#answered(item);
    else if (item.type === "began") for (const { id, title } of item.tasks) this.#began(id, title, item.at);
    else if (item.type === "ended") for (const id of item.background === null ? [...this.#tasks.keys()] : [item.background]) this.#ended(id, item.how, item.at);
    else if (item.type === "wakes") this.#wakes = item.at;
    else if (item.type === "plan") {
      const before = [...this.#plan.values()];
      this.#plan = new Map(item.steps.slice(0, STEPS).map((step, at) => [`${at}`, stepped(before.find(({ title }) => title === step.title) ?? NEW, step, item.at)]));
    } else if (item.type === "step") this.#step(item);
    else if (beginsTurn(item)) {
      this.#turn += 1;
      this.#wakes = 0;
      this.begins = true;
      // a call that a message follows was given up
      this.#calls.clear();
    }
  }

  #answered({ call, ok, background }: Extract<Told, { type: "answer" }>): void {
    const asked = this.#calls.get(call), id = background ?? (ok && asked?.to && this.#tasks.has(asked.to) ? asked.to : undefined);
    this.#calls.delete(call);
    if (id) this.#began(id, asked?.title ?? id, asked?.at ?? null);
  }

  /** One that had ended goes on by a message, which is not what it is called by. */
  #began(id: string, title: string, at: number | null): void {
    this.#tasks.set(id, { id, title: this.#tasks.get(id)?.title ?? title.slice(0, 300), state: "runs", began: at, ended: null, turn: this.#turn });
  }

  #ended(id: string, how: Task["state"] = "done", at: number | null = null): void {
    const task = this.#tasks.get(id);
    if (task?.state !== "runs") return;
    this.#tasks.delete(id);
    this.#tasks.set(id, { ...task, state: how, ended: at });
    const [oldest, ...others] = [...this.#tasks.values()].filter(({ state }) => state !== "runs");
    if (oldest && others.length >= ENDED) this.#tasks.delete(oldest.id);
  }

  /** One step of a plan that is told step by step. After the last one is done a new one begins another plan. */
  #step({ step: id, at, title, state }: Extract<Told, { type: "step" }>): void {
    const known = this.#plan.get(id);
    if (state === null) return void this.#plan.delete(id);
    if (!known && title === undefined) return;
    if (!known && [...this.#plan.values()].every(({ state }) => state === "done")) this.#plan.clear();
    if (known || this.#plan.size < STEPS) this.#plan.set(id, stepped(known ?? NEW, { title: title ?? known!.title, state: state ?? known?.state ?? "open" }, at));
  }

  get goesOn(): GoesOn {
    const background = [...this.#tasks.values()].some(({ state, turn }) => state === "runs" && turn === this.#turn) || (this.begins ? undefined : "unknown");
    return { ...background && { background }, ...this.#wakes > 0 && { wakes: this.#wakes } };
  }

  /** What runs, the newest first, and then what ended last. */
  get tasks(): Task[] {
    const all = [...this.#tasks.values()].map(({ turn: _turn, ...task }) => task).reverse();
    return [...all.filter(({ state }) => state === "runs"), ...all.filter(({ state }) => state !== "runs")];
  }
  get plan(): Step[] { return [...this.#plan.values()]; }
}

const NEW: Step = { title: "", state: "open", began: null, ended: null };
const stepped = ({ began, ended, state: was }: Step, { title, state }: Pick<Step, "title" | "state">, at: number | null): Step =>
  ({ title: title.slice(0, 300), state, began: state === "open" ? null : began ?? at, ended: state !== "done" ? null : was === "done" ? ended : at });

/** A message that the turn got on its way begins none. */
export const beginsTurn = (item: Told): boolean => item.type === "user" && !item.during;
