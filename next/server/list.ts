import { type Entity, type Event, keyOf, type Pc } from "../protocol/v1.ts";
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

  constructor(private readonly runtime: Runtime, name: string, private readonly everyMs = 1_000) {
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
      this.#pc = { ...this.#pc, version, problem: null, workspaces: workspaces.map(({ id }) => id) };
      this.#take([this.#pc, ...workspaces, ...panes]);
    } catch (error) {
      // what was known stays: a runtime that restarts must not empty anybody's list
      this.#pc = { ...this.#pc, problem: error instanceof Error ? error.message : String(error) };
      this.#take([this.#pc, ...[...this.#entities.values()].map(({ entity }) => entity).filter(({ kind }) => kind !== "pc")]);
    }
  }

  #take(entities: readonly Entity[]): void {
    const now = new Map(entities.map((entity) => [keyOf(entity), { entity, json: JSON.stringify(entity) }]));
    const put = [...now].filter(([key, { json }]) => this.#entities.get(key)?.json !== json).map(([, { entity }]) => entity);
    const gone = [...this.#entities.keys()].filter((key) => !now.has(key));
    this.#entities = now;
    if (put.length > 0 || gone.length > 0) for (const listener of this.#listeners) listener({ type: "change", put, gone });
  }
}
