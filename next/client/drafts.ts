import { keep, kept, keptUnder, onKept } from "./kept.ts";

/** What somebody has written and not sent, for one pane; `to` is the question it was begun as an answer to. */
export interface Draft { text: string; files: readonly File[]; to?: string | undefined }
const NONE: Draft = { text: "", files: [] };

/** The drafts of this device, by pane. They are read before the first screen, so a box never fills under one's hands. */
export class Drafts {
  #all: Map<string, Draft>;
  /** By pane, what an agent that was stopped put back into the line of its terminal: the next message takes its place there. */
  readonly over = new Map<string, string>();
  #changed = new Set<() => void>();
  /** Counts what did not come from the box itself: then the box takes the draft over. */
  #given = 0;
  /** By pane, counts its changes: what was read is worth something only while nothing newer came. */
  #turn = new Map<string, number>();

  private constructor(all: Map<string, Draft>) {
    this.#all = all;
    onKept((key) => {
      if (!key.startsWith("draft:")) return;
      const pane = key.slice("draft:".length), turn = this.#next(pane);
      void kept<Draft>(key).then((draft) => {
        if (this.#turn.get(pane) !== turn) return;
        this.#set(pane, draft ?? NONE);
        this.#given += 1;
        this.#tell();
      });
    });
  }

  static async open(): Promise<Drafts> { return new Drafts(await keptUnder<Draft>("draft:")); }

  readonly given = (): number => this.#given;
  readonly subscribe = (changed: () => void): (() => void) => {
    this.#changed.add(changed);
    return () => { this.#changed.delete(changed); };
  };

  of(pane: string): Draft { return this.#all.get(pane) ?? NONE; }

  /** What the box holds now. `keeps`: it may stand on this device's disk. */
  write(pane: string, draft: Draft, keeps = true): void {
    this.#next(pane);
    this.#set(pane, draft);
    void keep(`draft:${pane}`, keeps && (draft.text || draft.files.length > 0) ? draft : undefined);
    this.#tell();
  }

  /** Puts words into the box from elsewhere, after what stands there. */
  add(pane: string, { text, files }: Draft, keeps = true): void {
    const now = this.of(pane);
    this.put(pane, { text: [now.text, text].filter(Boolean).join("\n"), files: [...now.files, ...files] }, keeps);
  }
  /** Puts `draft` into the box from elsewhere, in place of what stands there. */
  put(pane: string, draft: Draft, keeps = true): void { this.#given += 1; this.write(pane, draft, keeps); }

  #next(pane: string): number {
    const turn = (this.#turn.get(pane) ?? 0) + 1;
    this.#turn.set(pane, turn);
    return turn;
  }
  #set(pane: string, draft: Draft): void { if (draft.text || draft.files.length > 0) this.#all.set(pane, draft); else this.#all.delete(pane); }
  #tell(): void { for (const changed of this.#changed) changed(); }
}
