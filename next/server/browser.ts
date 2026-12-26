import type * as z from "zod/mini";
import { BrowserInput, BrowserQuery, type BrowserWord } from "../protocol/v1.ts";
import type { Until } from "./index.ts";
import type { Wire, Wired } from "./terminals.ts";

/** The room a window has for a page. */
export interface Room { width: number; height: number; sharpness: number }

/** The page beside a pane, as it is now. */
export interface Beside {
  /** Another one when it is another page. */
  id: string;
  /** What is told of it; but where it is only to who may use it while it is `held`: a person does, if only for the moment. */
  page: NonNullable<Extract<BrowserWord, { type: "page" }>["page"]>;
  held: boolean;
  /** The last one of it, a JPEG: another object when it is another one. */
  picture: Uint8Array | null;
}

/** What somebody does with a page, and does not only say of themselves. */
export type Deed = Exclude<z.output<typeof BrowserInput>, { type: "size" | "seen" | "there" }>;

/** The web pages beside the panes. The host has their browser, and keeps to it who may do what there: an agent, or a person. */
export interface Pages {
  of(pane: string): Beside | null;
  /** Hears of each change of any of them. */
  listen(changed: () => void): void;
  /** Gives a page the room of a window, or takes that back. */
  size(page: string, room: Room | null): void;
  /** Does it as a person, and answers why it could not, where it could not. */
  does(pane: string, deed: Deed): Promise<Extract<BrowserWord, { type: "failed" }>["why"] | undefined>;
}

/** A viewer whose connection was lost keeps its place so long, and with it the size it gave the page. */
const LOST_MS = 15_000;
/** What a connection is closed with that another one of the same viewer has followed. */
const DONE = 1000;
/** So many pictures are on their way to a viewer at most, and where there are two, so much of them: the host closes a connection that 1 MiB waits on. */
const MOST = 2, MOST_BYTES = 512 * 1024;

/** Somebody who shows the page beside a pane. */
interface Viewer {
  pane: string;
  wire: Wire | null;
  uses: boolean;
  room: Room;
  /** What it was told last on this connection, and which picture. `waits`: how large those are that it has not said to have shown, and `seen` how many came before. */
  told: string;
  shown: Uint8Array | null;
  waits: number[];
  seen: number;
  leaving?: ReturnType<typeof setTimeout>;
}

/** Who shows the web page beside a pane, and uses it. */
export class Browsers {
  /** Who was opened or used last is the last one. */
  readonly #viewers = new Map<string, Viewer>();
  /** By pane, the page that has the room of a window here. */
  readonly #sized = new Map<string, string>();

  constructor(private readonly pages: Pages) {
    let due = false;
    pages.listen(() => {
      if (due) return;
      due = true;
      // several things change at once as a page loads
      queueMicrotask(() => {
        due = false;
        for (const pane of new Set([...this.#viewers.values()].map(({ pane }) => pane))) this.#size(pane);
        for (const viewer of this.#viewers.values()) this.#tell(viewer);
      });
    });
  }

  /** `may`: whether it may use the page, or only hear of it, and `until` when it may do neither any more. null: the address is not as it has to be. */
  connect(pane: string, query: URLSearchParams, may: boolean, until?: Until): Wired | null {
    const asked = BrowserQuery.safeParse(Object.fromEntries(query));
    if (!asked.success) return null;
    const { viewer: name, watches, ...room } = asked.data, uses = may && !watches, key = `${uses} ${pane} ${name}`;
    let mine: Wire | undefined, over: (() => void) | undefined;
    /** Whether no other connection of the same viewer has followed this one. */
    const is = (): boolean => mine !== undefined && this.#viewers.get(key)?.wire === mine;
    return {
      bind: (wire) => {
        const before = this.#viewers.get(key), viewer: Viewer = { pane, wire, uses, room, told: "", shown: null, waits: [], seen: 0 };
        mine = wire;
        // it takes the place that it had, and is told all of it anew
        this.#viewers.set(key, viewer);
        clearTimeout(before?.leaving);
        before?.wire?.close(DONE);
        over = until?.(() => { if (is()) this.#leave(key); });
        this.#size(pane);
        this.#tell(viewer);
      },
      message: (message) => { if (is() && typeof message === "string") this.#hear(key, this.#viewers.get(key)!, message); },
      close: (code) => {
        over?.();
        if (is()) this.#leave(key, code === undefined);
      },
    };
  }

  #leave(key: string, lost = false): void {
    const viewer = this.#viewers.get(key)!;
    const go = (): void => {
      this.#viewers.delete(key);
      this.#size(viewer.pane);
    };
    viewer.wire = null;
    if (lost) viewer.leaving = setTimeout(go, LOST_MS).unref();
    else go();
  }

  #hear(key: string, viewer: Viewer, message: string): void {
    let said: unknown;
    try { said = JSON.parse(message); } catch { return; }
    const word = BrowserInput.safeParse(said).data;
    if (word?.type === "there") this.#tell(viewer, true);
    if (word?.type === "seen" && word.frames > viewer.seen && word.frames <= viewer.seen + viewer.waits.length) {
      viewer.waits.splice(0, word.frames - viewer.seen);
      viewer.seen = word.frames;
      this.#tell(viewer);
    }
    if (!word || word.type === "there" || word.type === "seen" || !viewer.uses) return;
    if (word.type === "size") {
      const { type: _, ...room } = word;
      viewer.room = room;
      return this.#size(viewer.pane);
    }
    // a mouse on its way over it has not done anything there yet
    if (word.type !== "pointer" || word.do !== "move" || word.buttons) {
      this.#viewers.delete(key);
      this.#viewers.set(key, viewer);
      this.#size(viewer.pane);
    }
    const { wire } = viewer;
    void this.pages.does(viewer.pane, word).then((why) => { if (why) wire?.send(JSON.stringify({ type: "failed", why } satisfies BrowserWord)); });
  }

  /** The page has the room of the window that was opened or used last, and none of a window that is gone. */
  #size(pane: string): void {
    const page = this.pages.of(pane)?.id, before = this.#sized.get(pane), last = [...this.#viewers.values()].findLast((viewer) => viewer.pane === pane && viewer.uses);
    if (before !== undefined && (before !== page || !last)) {
      this.#sized.delete(pane);
      this.pages.size(before, null);
    }
    if (page !== undefined && last) {
      this.#sized.set(pane, page);
      this.pages.size(page, last.room);
    }
  }

  /** Tells it what it does not know yet of the page, or with `again` what it knows. */
  #tell(viewer: Viewer, again = false): void {
    const { wire, uses, waits } = viewer, beside = this.pages.of(viewer.pane), picture = beside?.picture;
    if (!wire) return;
    const page = beside && (beside.held && !uses ? { ...beside.page, url: undefined, title: undefined } : beside.page);
    const told = JSON.stringify({ type: "page", uses, page } satisfies BrowserWord);
    if (again || told !== viewer.told) wire.send(told);
    viewer.told = told;
    if (!uses || !picture || picture === viewer.shown || waits.length === MOST || (waits.length && waits.reduce((sum, size) => sum + size, picture.length) > MOST_BYTES)) return;
    viewer.shown = picture;
    waits.push(picture.length);
    wire.send(picture);
  }
}
