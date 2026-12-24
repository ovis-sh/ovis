import { AHEAD, type Grid, type Look, type Reader, same, type Terminal } from "./terminal.ts";

/** An update of the screen as herdr's attach writes it. Between two of them stand the modes, and where the cursor is. */
const BEGIN = "\x1b[?2026h", DONE = "\x1b[?2026l";
/** What it asks the terminal it runs in, before it attaches: its answer, or 250 ms. An answer later than that is typed into the pane. */
const ASKS = "\x1b[?1016$p\x1b[c", ANSWER = "\x1b[?1016;4$y\x1b[?1;2c", ANSWER_MS = 150;
/** How it ends: the screen it began with is back, and its last words stand there. */
const LEFT = "\x1b[?1049l";
const MODES = new RegExp(`${"\x1b"}\\[(?:\\?(\\d+)[hl]|([<>])[\\d;]*([um])|\\d* q)`, "g");
/** The first part of a sequence whose rest is still to come. */
const CUT = new RegExp(`${"\x1b"}(?:\\[[<=>?]?[\\d;]*[$ ]?)?$`);
/**
 * Its own key as it is pressed: plainly, in kitty's way, also with Caps Lock or Num Lock on or with its letter as text, or in xterm's. `ctrl+b q`
 * leaves it, and twice is the key itself for the program. Held or let go of, it is a key like others.
 */
const KEYS = new RegExp(`${"\x1b"}\\[20([01])~|${"\x02"}|${"\x1b"}\\[(?:(\\d+)(?:::(\\d+))?;(?:5|69|133|197)(?::1)?(?:;[\\d:]+)?u|27;5;98~)`, "g"), LEAVE = "\x02q";
/** Kitty's way names the letter, and where it is on an English keyboard. That place counts where the letter is not Latin: ctrl+ㅠ is ctrl+b. */
const isB = (letter: number, place: number): boolean => letter === 98 || (place === 98 && letter >= 0x370 && !/\p{Script=Latin}/u.test(String.fromCodePoint(letter)));
/** What is typed, with that key twice, and once in a paste, where it is text. A paste and a key may come in parts. */
function typing(): (bytes: Uint8Array) => Buffer {
  let before = "", pasting = false;
  return (bytes) => {
    const text = before + Buffer.from(bytes).toString("latin1");
    const typed = text.replace(KEYS, (key: string, edge: string | undefined, letter: string | undefined, place: string | undefined, at: number) => {
      if (at + key.length <= before.length) return key;
      if (edge) pasting = edge === "0";
      if (edge || pasting || (letter && !isB(Number(letter), Number(place)))) return key;
      // by its Latin name every herdr knows it: 0.9.3 does not go by the place
      const own = letter ? key.replace(/\d+(?:::\d+)?(;[\d:]+)(?:;[\d:]+)?/, "98$1") : key;
      return (at < before.length ? key : own) + own;
    }).slice(before.length);
    // more than any of them is long
    before = text.slice(-32);
    return Buffer.from(typed, "latin1");
  };
}
/** How long a whole screen is waited for before it is asked for again, a size needs to reach herdr, and its window to give its panes theirs. */
const AGAIN_MS = 300, SIZED_MS = 100, LAID_OUT_MS = 250;
/** How often it is seen whether herdr's window has given the pane another place. */
const LOOK_MS = 2_000;

/** What is asked of herdr about the pane. */
export interface Asked {
  /** The terminal's id, and the process its size can be read from. */
  terminal: string;
  pid: number | null;
  /** Changes when herdr's window gives the pane another place. */
  place(): Promise<string>;
}

/**
 * The size a program's terminal has now. herdr tells only the place it has for it, which borders and a scrollbar take from.
 * `ps` knows it on every system, but takes 160 ms on a busy one.
 */
const SIZE = 'stty size < "/proc/$0/fd/0" || stty size < "/dev/$(ps -o tty= -p "$0" | tr -d " ")"';
async function sizeOf(pid: number | null): Promise<Grid> {
  const child = Bun.spawn(["sh", "-c", SIZE, String(pid)], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  const [rows, columns] = (await new Response(child.stdout).text()).trim().split(" ").map(Number);
  return rows && columns ? { columns, rows } : { columns: 80, rows: 24 };
}

/** Whether an update paints each row from its first cell, as one of the whole screen does. */
const isWhole = (update: string, rows: number): boolean =>
  !update.includes(`\x1b[${rows + 1};1H`) && Array.from({ length: rows }, (_, row) => `\x1b[${row + 1};1H`).every((start) => update.includes(start));

/**
 * A terminal of herdr 1, through its own `herdr terminal attach` on a PTY. herdr lets only one in, so it is one for all who
 * look here. It holds the terminal at a size of its own: the one somebody wants, else the one the pane had without it, which
 * it also leaves behind, as herdr gives the size back only where a window of its own is open.
 */
export async function herdrTerminal(command: readonly string[], socket: string, asked: Asked, wanted: Grid | null, take: boolean): Promise<Terminal> {
  /** `waits`: for a whole screen. `ahead`: what it was sent and has not read. */
  const readers = new Map<Reader, { waits: boolean; ahead: number }>();
  const modes = new Map<string, string>();
  let [own, place] = await Promise.all([sizeOf(asked.pid), asked.place()]);
  let grid = wanted ?? own, sized = 0, rest = "", words = "", over = false, again: ReturnType<typeof setTimeout> | undefined;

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
    const waiting = [...readers.values()].some(({ waits }) => waits), whole = waiting && isWhole(update, grid.rows);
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

  /** Settles when it reads what is typed: before its first screen it would throw it away. */
  let ready = Promise.withResolvers<void>();
  const start = (takes: boolean): Bun.Subprocess => {
    const from = Date.now();
    // who waits for the one before looks again
    ready.resolve();
    ready = Promise.withResolvers();
    const silent = Promise.withResolvers<void>();
    rest = words = "";
    modes.clear();
    const child: Bun.Subprocess = Bun.spawn([...command, "terminal", "attach", asked.terminal, ...takes ? ["--takeover"] : []], {
      // not the pane this server may have been started from, nor its secrets
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:HERDR|OVIS)_/.test(name))), HERDR_SOCKET_PATH: socket, TERM: "xterm-256color" },
      terminal: { cols: grid.columns, rows: grid.rows, data(terminal, bytes) {
        const text = Buffer.from(bytes).toString("latin1");
        if (text.includes(ASKS) && Date.now() - from < ANSWER_MS) terminal.write(ANSWER);
        took(text);
      }, exit: () => silent.resolve() },
    });
    // its last words may still be on their way when it is gone
    void Promise.all([child.exited, Promise.race([silent.promise, Bun.sleep(500)])]).then(() => {
      if (attach !== child || moving) return;
      over = true;
      stop();
      ready.resolve();
      for (const reader of readers.keys()) reader.end(/taken over|already has an attached client/.test(words) ? "taken" : undefined);
    });
    return child;
  };
  const resize = (to: Grid): void => {
    grid = to;
    sized = Date.now();
    attach.terminal!.resize(to.columns, to.rows);
  };
  /** All it was typed goes through first, and its last size. It is there for a moment longer where herdr does not answer. */
  const letGo = async (): Promise<void> => {
    const child = attach;
    if (child.exitCode !== null) return;
    if (!same(grid, own)) resize(own);
    await Bun.sleep(Math.max(0, sized + SIZED_MS - Date.now()));
    child.terminal!.write(LEAVE);
    const late = setTimeout(() => child.kill(), 1_000);
    await child.exited;
    clearTimeout(late);
  };
  /** Set while there is none: it leaves, herdr gives the pane its own size back, and it comes again in that. */
  let moving: Promise<void> | undefined;
  let attach = start(take);

  /** Has the whole screen painted, for those who wait for one and have read what they were sent. */
  const paint = (): void => {
    clearTimeout(again);
    if (over || ![...readers.values()].some(({ waits, ahead }) => waits && ahead <= AHEAD / 2)) return;
    if (!moving) attach.kill("SIGWINCH");
    again = setTimeout(paint, AGAIN_MS);
  };
  const follow = (): void => {
    moving ??= (async () => {
      await letGo();
      await Bun.sleep(LAID_OUT_MS);
      own = await sizeOf(asked.pid);
      if (over) return;
      grid = wanted ?? own;
      for (const state of readers.values()) state.waits = true;
      attach = start(false);
    })().finally(() => { moving = undefined; });
  };
  const seePlace = async (): Promise<void> => {
    if (wanted || moving) return;
    const now = await asked.place().catch(() => place);
    if (now === place || wanted || over) return;
    place = now;
    follow();
  };
  const typedAs = typing();
  /** Settles once herdr has all that was typed. */
  let typed: Promise<unknown> = Promise.resolve();
  const type = async (bytes: Uint8Array): Promise<void> => {
    do {
      await moving;
      await ready.promise;
    } while (moving);
    if (over) throw new Error("herdr's attach is over");
    attach.terminal!.write(typedAs(bytes));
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
