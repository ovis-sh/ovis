import { type Entity, type Event, keyOf, type Pane, type Pc, type Question } from "../protocol/v1.ts";
import { Chats } from "./chats.ts";
import { Questions } from "./questions.ts";
import type { Runtime } from "./runtime.ts";

/**
 * What this PC shows, kept as entities and told as changes. The runtime is asked again and again while somebody listens,
 * and never otherwise: that is one way for both runtimes, and no change can be missed.
 */
export class List {
  #entities = new Map<string, { entity: Entity; json: string }>();
  #listeners = new Set<(event: Event) => void>();
  #pc: Pc;
  #reading: Promise<void> | undefined;
  #watching = false;
  /** By pane, the questions of the last reading, and null for a pane that may ask something its runtime does not call blocked. */
  #asking = new Map<string, Question | null>();

  constructor(private readonly runtime: Runtime, name: string, private readonly everyMs = 1_000, private readonly chats = new Chats(runtime), private readonly questions = new Questions(runtime, chats)) {
    this.#pc = { kind: "pc", name, runtime: runtime.kind, version: null, problem: null, workspaces: [] };
  }

  /** Tells `listener` everything, then each change, until the function it answers is called. */
  async listen(listener: (event: Event) => void): Promise<() => void> {
    await this.refresh();
    listener(this.all());
    this.#listeners.add(listener);
    void this.#watch();
    return () => { this.#listeners.delete(listener); };
  }

  all(): Event {
    return { type: "all", entities: [...this.#entities.values()].map(({ entity }) => entity) };
  }

  /** Something was typed into `pane` that may open a dialog, which the runtime need not call blocked: `/model` say. */
  expect(pane: string): void {
    if (!this.#asking.has(pane)) this.#asking.set(pane, null);
  }

  /** Asks the runtime now and tells what changed; who asks while it is being asked shares that answer. */
  refresh(): Promise<void> {
    return this.#reading ??= this.#read().finally(() => { this.#reading = undefined; });
  }

  async #watch(): Promise<void> {
    if (this.#watching) return;
    this.#watching = true;
    while (this.#listeners.size > 0) {
      await Bun.sleep(this.everyMs);
      if (this.#listeners.size > 0) await this.refresh();
    }
    this.#watching = false;
  }

  async #read(): Promise<void> {
    try {
      const { version, workspaces, panes } = await this.runtime.read();
      const [chats] = await Promise.all([this.chats.marks(), this.#ask(panes)]);
      this.#pc = { ...this.#pc, version, problem: null, workspaces: workspaces.map(({ id }) => id) };
      this.#take([this.#pc, ...workspaces, ...panes.map((pane) => chats.has(pane.id) ? { ...pane, chat: chats.get(pane.id)! } : pane), ...[...this.#asking.values()].flatMap((question) => question ?? [])]);
    } catch (error) {
      // what was known stays: a runtime that restarts must not empty anybody's list
      this.#pc = { ...this.#pc, problem: error instanceof Error ? error.message : String(error) };
      this.#take([this.#pc, ...[...this.#entities.values()].map(({ entity }) => entity).filter(({ kind }) => kind !== "pc")]);
    }
  }

  /** Looks for questions where one is told, where one was, and where the runtime cannot tell, as herdr of an agent's first seconds. */
  async #ask(panes: readonly Pane[]): Promise<void> {
    const looks = panes.filter(({ id, agent, status }) => agent && (status === "blocked" || status === "unknown" || this.#asking.has(id))).map(async ({ id, status }) => {
      const before = this.#asking.get(id);
      // of a pane that ends just now nothing can be read
      const look = await ((before ? !before.options.length : status === "unknown") ? this.questions.look(id) : this.questions.settled(id)).catch(() => undefined);
      return [id, look === undefined ? before : look?.question] as const;
    });
    this.#asking = new Map((await Promise.all(looks)).flatMap(([id, question]) => question ? [[id, question] as const] : []));
  }

  #take(entities: readonly Entity[]): void {
    const now = new Map(entities.map((entity) => [keyOf(entity), { entity, json: JSON.stringify(entity) }]));
    const put = [...now].filter(([key, { json }]) => this.#entities.get(key)?.json !== json).map(([, { entity }]) => entity);
    const gone = [...this.#entities.keys()].filter((key) => !now.has(key));
    this.#entities = now;
    if (put.length > 0 || gone.length > 0) for (const listener of this.#listeners) listener({ type: "change", put, gone });
  }
}
