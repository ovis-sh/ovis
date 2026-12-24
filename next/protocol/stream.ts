/** A PC says something on GET /v1/events every 3 seconds; one this quiet is gone, though nobody was told. */
const SILENT_MS = 8_000;
/** How much longer a bad network may take until the first word. */
const REACH_MS = 12_000;
/** So long an event may be: whoever sends more without an end is no PC. */
const MOST = 64 * 1024 * 1024;

interface Reader {
  /** It said something, if only that it is still there. */
  word?(): void;
  event(said: unknown): void;
  /** It ended, with the answer that was given in its place or without one, and is soon begun again. */
  end(answer: Response | null): void;
}

/** GET /v1/events of a PC, read from its beginning and begun again whenever it ends or falls silent, until it is closed. */
export class Stream {
  #open: AbortController | undefined;
  /** When it last said something; 0 between two. */
  #heard = 0;
  #closed = false;
  #goOn = (): void => {};

  constructor(private readonly ask: (signal: AbortSignal) => Promise<Response>, private readonly reader: Reader, private readonly retryMs = 2_000) { void this.#run(); }

  /** Begins it again at once, unless it spoke just now. */
  wake(): void {
    if (Date.now() - this.#heard < SILENT_MS / 2) return;
    this.#goOn();
    this.#open?.abort();
  }

  /** Nothing is told any more. */
  close(): void {
    this.#closed = true;
    this.#goOn();
    this.#open?.abort();
  }

  async #run(): Promise<void> {
    while (!this.#closed) {
      // also a wake that ends the stream spares the wait after it
      const woken = new Promise<void>((resolve) => { this.#goOn = resolve; });
      let live = 0;
      const answer = await this.#read(() => { live ||= Date.now(); }).catch((error: unknown) => { if (!this.#closed) console.warn(error); return null; });
      if (this.#closed) return;
      this.reader.end(answer);
      // one that was cut is mostly there again at once
      const retry = setTimeout(this.#goOn, live && Date.now() - live > this.retryMs ? 0 : this.retryMs);
      await woken;
      clearTimeout(retry);
    }
  }

  async #read(live: () => void): Promise<Response | null> {
    const open = this.#open = new AbortController();
    const silence = setInterval(() => { if (Date.now() - this.#heard > SILENT_MS) open.abort(); }, 1_000);
    this.#heard = Date.now() + REACH_MS;
    try {
      const answer = await this.ask(open.signal);
      // a page in its place is no stream either
      if (!answer.ok || !answer.body || answer.headers.get("content-type")?.startsWith("text/html")) return answer;
      const reader = answer.body.getReader(), decoder = new TextDecoder();
      for (let text = ""; ;) {
        const { done, value } = await reader.read();
        if (done || this.#closed) return null;
        this.#heard = Date.now();
        this.reader.word?.();
        const parts = (text + decoder.decode(value, { stream: true })).split("\n\n");
        text = parts.pop()!;
        if (text.length > MOST) return null;
        for (const part of parts) if (part.startsWith("data: ")) {
          live();
          this.reader.event(JSON.parse(part.slice("data: ".length)));
        }
      }
    } finally {
      clearInterval(silence);
      open.abort();
      this.#heard = 0;
    }
  }
}
