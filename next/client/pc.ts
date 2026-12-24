import { Entity, Event, keyOf, known } from "../protocol/v1.ts";
import { fetch } from "./way.ts";

/** What the client knows of a PC. A lost connection leaves `entities` as they were, and `seen` says of when they are. */
export interface PcView {
  /** Where the PC answers; the empty one is where the page came from. */
  address: string;
  connection: "connecting" | "live" | "lost" | "signed_out";
  /** Lost only just now, which mostly is over before anybody could read of it: nothing is said yet. */
  brief: boolean;
  entities: ReadonlyMap<string, Entity>;
  /** When it last said something; null for a PC never seen. */
  seen: number | null;
  /** This device may only look: the PC takes no answer and no message from it. */
  watch: boolean;
}

/** What is kept of a PC between two visits. */
export interface PcKept { entities: readonly unknown[]; seen: number; watch?: boolean }

/** The PC says something every 3 seconds; one this quiet is gone, though the browser may not have noticed. */
const SILENT_MS = 8_000;
/** How much longer a bad network may take until the first word. */
const REACH_MS = 12_000;

/** So long a connection may be gone before a person is told. */
const BRIEF_MS = 4_000;

/** One PC, kept current over its event stream until it is closed. */
export class PcConnection {
  #view: PcView;
  #changed = new Set<() => void>();
  #stream: AbortController | undefined;
  /** when the open stream last said something; 0 between two streams */
  #heard = 0;
  /** when it was connected last */
  #live = 0;
  #closed = false;
  #tell: ReturnType<typeof setTimeout> | undefined;
  #goOn = (): void => {};

  constructor(private readonly address = "", private readonly retryMs = 2_000, before?: PcKept, /** The accounts are shown on this device. */ private readonly usage = false) {
    this.#view = { address, connection: "connecting", brief: false, entities: byKey(before?.entities ?? []), seen: before?.seen ?? null, watch: before?.watch ?? false };
    void this.#run();
  }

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
    clearTimeout(this.#tell);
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
      const cut = this.#view.connection === "live";
      if (connection !== this.#view.connection) this.#show({ connection, brief: cut && connection === "lost" });
      if (this.#view.brief) this.#tell ??= setTimeout(() => this.#show({ brief: false }), BRIEF_MS);
      const retry = setTimeout(this.#goOn, cut && Date.now() - this.#live > this.retryMs ? 0 : this.retryMs);
      await woken;
      clearTimeout(retry);
    }
  }

  /** Reads the stream to its end, and says what that end means. */
  async #listen(): Promise<"lost" | "signed_out"> {
    const stream = this.#stream = new AbortController();
    const silence = setInterval(() => { if (Date.now() - this.#heard > SILENT_MS) stream.abort(); }, 1_000);
    this.#heard = Date.now() + REACH_MS;
    try {
      const answer = await fetch(`${this.address}/v1/events${this.usage ? "?usage" : ""}`, { signal: stream.signal });
      if (answer.status === 401 || answer.status === 403) return "signed_out";
      if (!answer.ok || !answer.body) return "lost";
      const reader = answer.body.getReader();
      const decoder = new TextDecoder();
      for (let text = ""; ;) {
        const { done, value } = await reader.read();
        if (done) return "lost";
        this.#heard = this.#view.seen = Date.now();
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
    const entities = data.type === "all" ? byKey(data.entities) : new Map([...this.#view.entities, ...byKey(data.put)]);
    if (data.type === "change") for (const key of data.gone) entities.delete(key);
    if (this.#view.connection !== "live") this.#live = Date.now();
    clearTimeout(this.#tell);
    this.#tell = undefined;
    this.#show({ connection: "live", brief: false, entities, ...data.type === "all" && { watch: data.watch ?? false } });
  }
}

const byKey = (entities: readonly unknown[]): Map<string, Entity> => new Map(known(Entity, entities).map((entity) => [keyOf(entity), entity]));
