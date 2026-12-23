import { Entity, Event, keyOf, known } from "../protocol/v1.ts";

/** What the client knows of a PC. A lost connection leaves `entities` as they were. */
export interface PcView {
  connection: "connecting" | "live" | "lost" | "signed_out";
  entities: ReadonlyMap<string, Entity>;
}

/** The PC says something every 15 seconds; one this quiet is gone, though the browser may not have noticed. */
const SILENT_MS = 40_000;

/** One PC, kept current over its event stream until it is closed. */
export class PcConnection {
  #view: PcView = { connection: "connecting", entities: new Map() };
  #changed = new Set<() => void>();
  #stream: AbortController | undefined;
  /** when the open stream last said something; 0 between two streams */
  #heard = 0;
  #closed = false;
  #goOn = (): void => {};

  /** `address` is where the PC answers; the empty one is where the page came from. */
  constructor(private readonly address = "", private readonly retryMs = 2_000) { void this.#run(); }

  readonly view = (): PcView => this.#view;
  readonly subscribe = (changed: () => void): (() => void) => {
    this.#changed.add(changed);
    return () => { this.#changed.delete(changed); };
  };

  /** For a page that is looked at again: connects at once unless the stream spoke just now. */
  wake(): void {
    if (Date.now() - this.#heard < SILENT_MS / 2) return;
    this.#goOn();
    this.#stream?.abort();
  }

  close(): void {
    this.#closed = true;
    this.#goOn();
    this.#stream?.abort();
  }

  #show(view: Partial<PcView>): void {
    this.#view = { ...this.#view, ...view };
    for (const changed of this.#changed) changed();
  }

  async #run(): Promise<void> {
    while (!this.#closed) {
      // also a wake that ends the stream spares the wait after it
      const woken = new Promise<void>((resolve) => { this.#goOn = resolve; });
      const connection = await this.#listen().catch((error: unknown) => { console.warn(error); return "lost" as const; });
      if (this.#closed) return;
      if (connection !== this.#view.connection) this.#show({ connection });
      const retry = setTimeout(this.#goOn, this.retryMs);
      await woken;
      clearTimeout(retry);
    }
  }

  /** Reads the stream to its end, and says what that end means. */
  async #listen(): Promise<"lost" | "signed_out"> {
    const stream = this.#stream = new AbortController();
    const silence = setInterval(() => { if (Date.now() - this.#heard > SILENT_MS) stream.abort(); }, 5_000);
    this.#heard = Date.now();
    try {
      const answer = await fetch(`${this.address}/v1/events`, { signal: stream.signal });
      if (answer.status === 401 || answer.status === 403) return "signed_out";
      if (!answer.ok || !answer.body) return "lost";
      const reader = answer.body.getReader();
      const decoder = new TextDecoder();
      for (let text = ""; ;) {
        const { done, value } = await reader.read();
        if (done) return "lost";
        this.#heard = Date.now();
        const parts = (text + decoder.decode(value, { stream: true })).split("\n\n");
        text = parts.pop()!;
        for (const part of parts) if (part.startsWith("data: ")) this.#take(JSON.parse(part.slice("data: ".length)));
      }
    } finally {
      clearInterval(silence);
      stream.abort();
      this.#heard = 0;
    }
  }

  #take(said: unknown): void {
    const event = Event.safeParse(said);
    // a newer PC's event of a kind this client does not know
    if (!event.success) return;
    const { data } = event;
    const entities = new Map(data.type === "all" ? [] : this.#view.entities);
    if (data.type === "change") for (const key of data.gone) entities.delete(key);
    for (const entity of known(Entity, data.type === "all" ? data.entities : data.put)) entities.set(keyOf(entity), entity);
    this.#show({ connection: "live", entities });
  }
}
