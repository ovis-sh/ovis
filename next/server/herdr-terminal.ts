import { AHEAD, type Grid, type Look, type Reader, same, type Terminal } from "./terminal.ts";

/** An update of the screen as herdr writes it. Between two of them stand the modes, and where the cursor is. */
const BEGIN = "\x1b[?2026h", DONE = "\x1b[?2026l";
/** How a hold ends: the screen it began with is back, and its last words stand there. */
export const LEFT = "\x1b[?1049l";
const MODES = new RegExp(`${"\x1b"}\\[(?:\\?(\\d+)[hl]|([<>])[\\d;]*([um])|\\d* q)`, "g");
/** The first part of a sequence whose rest is still to come. */
const CUT = new RegExp(`${"\x1b"}(?:\\[[<=>?]?[\\d;]*[$ ]?)?$`);
/** How long a whole screen is waited for before it is asked for again, and herdr's window needs to give its panes their sizes. */
const AGAIN_MS = 300, LAID_OUT_MS = 250;
/** How long the first screen is waited for with what is typed. None comes while a program stops in the middle of an update. */
const READY_MS = 2_000;
/** How often it is seen whether herdr's window has given the pane another place. */
const LOOK_MS = 2_000;

/** One of herdr's own commands that hold a terminal open. All it prints it gives on, a character for each byte. */
export interface Hold {
  /** Settles once it is over, by itself or let go of, and all it had to say has been given on. */
  over: Promise<unknown>;
  /** Throws where the command cannot have got it. */
  type(bytes: Uint8Array): void | Promise<void>;
  size(grid: Grid): void;
  /** Has the whole screen painted once more. */
  paint(): void;
  /** Goes, once all that was said to it is through. */
  leave(): void;
  kill(): void;
}

/** What is asked of herdr about the pane. */
export interface Asked {
  hold(grid: Grid, take: boolean, took: (part: string) => void): Hold;
  /** The size it has now. */
  size(): Promise<Grid>;
  /** Changes when herdr's window gives the pane another place. */
  place(): Promise<string>;
}

/** Whether an update paints every cell of the screen: each row from its first one on, and as many as there are. A letter that is not ASCII may have two. */
const isWhole = (update: string, { columns, rows }: Grid): boolean =>
  !update.includes(`\x1b[${rows + 1};1H`) && Array.from({ length: rows }, (_, row) => `\x1b[${row + 1};1H`).every((start) => update.includes(start))
  && Bun.stripANSI(Buffer.from(update, "latin1").toString()).replace(/[^ -~]/gu, "  ").length >= columns * rows;

/** herdr throws a paste away that is longer than 1 MiB, so it goes in several. */
const PASTE = new RegExp(`(${"\x1b"}\\[200~)([^]*?)(${"\x1b"}\\[201~)`, "g"), PIECES = /[^]{1,1000000}(?![\x80-\xbf])/g;
function pieces(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 1_000_000) return bytes;
  return Buffer.from(Buffer.from(bytes).toString("latin1").replace(PASTE, (_, begin: string, text: string, end: string) => text.replace(PIECES, (piece) => begin + piece + end)), "latin1");
}

/**
 * A terminal of herdr 1, through one of its own commands. herdr lets only one in, so it is one for all who look
 * here. It holds the terminal at a size of its own: the one somebody wants, else the one the pane had without it, which
 * it also leaves behind, as herdr gives the size back only where a window of its own is open.
 */
export async function herdrTerminal(asked: Asked, wanted: Grid | null, take: boolean): Promise<Terminal> {
  /** `waits`: for a whole screen. `ahead`: what it was sent and has not read. */
  const readers = new Map<Reader, { waits: boolean; ahead: number }>();
  const modes = new Map<string, string>();
  let [own, place] = await Promise.all([asked.size(), asked.place()]);
  let grid = wanted ?? own, rest = "", words = "", over = false, again: ReturnType<typeof setTimeout> | undefined;

  const give = (reader: Reader, state: { ahead: number }, text: string): void => {
    if (!text) return;
    const bytes = Buffer.from(text, "latin1");
    state.ahead += bytes.length;
    reader.print(bytes);
  };
  const keep = (text: string): void => {
    for (const [mode, number, stack, kind] of text.matchAll(MODES)) {
      if (number === "25" || number === "2026") continue;
      const name = number ?? kind ?? "cursor";
      // the last one said counts, so it is said last to who comes later too
      modes.delete(name);
      if (stack !== "<") modes.set(name, mode);
    }
  };
  const show = (update: string): void => {
    ready.resolve();
    keep(update);
    const waiting = [...readers.values()].some(({ waits }) => waits), whole = waiting && isWhole(update, grid);
    for (const [reader, state] of readers) {
      if (state.waits && whole && state.ahead <= AHEAD / 2) {
        state.waits = false;
        reader.screen(grid);
        give(reader, state, [...modes.values()].join("") + update);
        reader.shown();
      } else if (!state.waits) {
        give(reader, state, update);
        state.waits = state.ahead > AHEAD;
      }
    }
  };
  const took = (part: string): void => {
    for (rest += part; rest;) {
      const begin = rest.indexOf(BEGIN);
      if (begin === 0) {
        const done = rest.indexOf(DONE);
        if (done < 0) return;
        const update = rest.slice(0, done + DONE.length);
        rest = rest.slice(update.length);
        show(update);
        continue;
      }
      const between = begin < 0 ? rest.replace(CUT, "") : rest.slice(0, begin);
      if (!between) return;
      rest = rest.slice(between.length);
      words = (words + between).slice(-1_000);
      if (words.includes(LEFT)) continue;
      keep(between);
      for (const [reader, state] of readers) if (!state.waits) give(reader, state, between);
    }
  };

  /** Settles when it reads what is typed: at its start it would throw it away. */
  let ready = Promise.withResolvers<void>();
  const start = (takes: boolean): Hold => {
    // who waits for the one before looks again
    ready.resolve();
    ready = Promise.withResolvers();
    rest = words = "";
    modes.clear();
    gone = false;
    const started = asked.hold(grid, takes, took);
    void started.over.then(() => {
      gone = true;
      if (moving) return;
      over = true;
      stop();
      ready.resolve();
      for (const reader of readers.keys()) reader.end(/taken over|already has an attached client/.test(words) ? "taken" : undefined);
    });
    return started;
  };
  const resize = (to: Grid): void => {
    grid = to;
    hold.size(to);
  };
  /** All it was typed goes through first, and its last size. It is there for a moment longer where herdr does not answer. */
  const letGo = async (): Promise<void> => {
    if (gone) return;
    if (!same(grid, own)) resize(own);
    hold.leave();
    const late = setTimeout(() => hold.kill(), 1_000);
    await hold.over;
    clearTimeout(late);
  };
  /** Whether the last one is over. */
  let gone = false;
  /** Set while there is none: it leaves, herdr gives the pane its own size back, and it comes again in that. */
  let moving: Promise<void> | undefined;
  let hold = start(take);

  /** Has the whole screen painted, for those who wait for one and have read what they were sent. */
  const paint = (): void => {
    clearTimeout(again);
    if (over || ![...readers.values()].some(({ waits, ahead }) => waits && ahead <= AHEAD / 2)) return;
    if (!moving) hold.paint();
    again = setTimeout(paint, AGAIN_MS);
  };
  const follow = (): void => {
    moving ??= (async () => {
      await letGo();
      await Bun.sleep(LAID_OUT_MS);
      own = await asked.size().catch(() => own);
      if (over) return;
      grid = wanted ?? own;
      for (const state of readers.values()) state.waits = true;
      hold = start(false);
    })().finally(() => { moving = undefined; });
  };
  const seePlace = async (): Promise<void> => {
    if (wanted || moving) return;
    const now = await asked.place().catch(() => place);
    if (now === place || wanted || over) return;
    place = now;
    follow();
  };
  /** Settles once herdr has all that was typed. */
  let typed: Promise<unknown> = Promise.resolve();
  const type = async (bytes: Uint8Array): Promise<void> => {
    do {
      await moving;
      await Promise.race([ready.promise, Bun.sleep(READY_MS)]);
    } while (moving);
    if (over) throw new Error("herdr's terminal is over");
    await hold.type(pieces(bytes));
  };
  const looking = setInterval(() => void seePlace(), LOOK_MS);
  const stop = (): void => {
    clearInterval(looking);
    clearTimeout(again);
  };

  return {
    look(reader): Look {
      const state = { waits: true, ahead: 0 };
      readers.set(reader, state);
      if (over) reader.end();
      paint();
      return {
        read(bytes) {
          const behind = state.waits && state.ahead > AHEAD / 2;
          state.ahead -= bytes;
          if (behind) paint();
        },
        leave: () => void readers.delete(reader),
      };
    },
    type(bytes) {
      const done = type(bytes);
      typed = Promise.allSettled([typed, done]);
      return done;
    },
    size(next) {
      wanted = next;
      const now = wanted ?? own;
      if (over || moving || same(now, grid)) return;
      for (const state of readers.values()) state.waits = true;
      resize(now);
      paint();
    },
    async leave() {
      await Promise.race([typed, Bun.sleep(1_000)]);
      over = true;
      stop();
      await moving;
      await letGo();
    },
  };
}
