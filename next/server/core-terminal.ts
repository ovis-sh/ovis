import { type Channel, CLOSE, DATA, FACTS, FOCUS, Frames, RESIZE, type Took } from "./core-frames.ts";
import { AHEAD, focusOf, type Grid, type Look, type Reader, same, type Terminal } from "./terminal.ts";

/** Where a paint of the whole screen ends. */
const PAINTED = new RegExp(`${"\x1b"}\\[\\?9001[hl]`);
/** The other reasons for an end are herdr-core's own (`holder_lost`, `server_stop`): the terminal may be back. */
const EXITED = /"reason":"(?:exited|killed)"/;
/**
 * herdr-core keeps megabytes for a reader that is behind, which take a phone on a poor line a minute. One that has so much
 * left to read for so long gets the screen as it is then in their place, with fewer of the lines above it.
 */
const BEHIND = AHEAD / 2, BEHIND_MS = 1_000, FEWER_LINES = 1_000;
/** What waited in herdr-core comes so soon after there is room for it again. */
const AT_ONCE_MS = 200;

function sizeOf({ columns, rows }: Grid): Buffer {
  const size = Buffer.alloc(4);
  size.writeUInt16LE(columns, 0);
  size.writeUInt16LE(rows, 2);
  return size;
}

/**
 * A terminal of herdr-core. Whoever typed last there sets its size, with all that types through an attachment of its own.
 * So those who look are observers, which herdr-core tells the size but never asks for one, and one more attachment types
 * for them all: in the size somebody here wants, else in the one the terminal has, which then stays as it is.
 */
export function coreTerminal(socket: string, terminal: string, now: Grid, wanted: Grid | null): Terminal {
  const frames = new Frames(socket);
  let hand: Promise<Channel> | undefined, display: object | undefined;
  /** What is printed goes to the observers; here it is only let go by. `resumed`: it takes the size from nobody. */
  const attachment = (resumed: boolean, lost = (): void => {}): Promise<Channel> => {
    const { columns: cols, rows } = wanted ?? now;
    return frames.attach({ terminal, cols, rows, resumed, ...display && { display } }, (kind, payload, channel) => {
      if (kind === DATA) channel.credit(payload.length);
      if (kind === CLOSE) lost();
    });
  };
  const typing = (): Promise<Channel> => {
    if (hand) return hand;
    const lost = (): void => { if (hand === mine) hand = undefined; };
    const mine = hand = attachment(false, lost);
    mine.catch(lost);
    return mine;
  };
  /** Only where it is there: a size nobody could set is no reason to fail, the terminal is over or herdr-core is gone. */
  const handDoes = (act: (channel: Channel) => void): void => void hand?.then(act, () => {});

  let taken: (() => void) | undefined;
  /** Whether it still has the size last asked for here; if not, that is given up. On one connection herdr-core has done all that was said before it answers. */
  const isOurs = async (): Promise<boolean> => {
    if (!taken || !wanted || !hand) return true;
    const { columns, rows } = wanted;
    await hand;
    const is = await frames.call("terminal.get", { terminal }) as { cols: number; rows: number };
    if (is.cols === columns && is.rows === rows) return true;
    now = { columns: is.cols, rows: is.rows };
    taken?.();
    return false;
  };
  const resize = (grid: Grid | null): void => {
    wanted = grid;
    if (grid && !hand) void typing().catch(() => {});
    else if (grid) handDoes((channel) => channel.send(RESIZE, sizeOf(grid)));
    else {
      // the size goes back to whoever else types there
      handDoes((channel) => channel.send(CLOSE));
      hand = undefined;
    }
  };
  let sizes = 0;

  /** Settles once herdr-core has all that was typed. */
  let typed: Promise<unknown> = Promise.resolve();
  const type = async (bytes: Uint8Array): Promise<void> => {
    const focus = focusOf(bytes);
    if (focus !== false) await isOurs();
    // whose screen loses the focus types nothing: where nobody here does, no attachment stays, which herdr-core would take the size of
    const passing = focus === false && !hand, channel = await (passing ? attachment(true) : typing());
    try {
      if (focus !== false) channel.send(RESIZE, sizeOf(wanted ?? now));
      if (focus === null) channel.send(DATA, bytes);
      else channel.send(FOCUS, new Uint8Array([Number(focus)]));
      // it takes what was typed before it answers this
      const { state } = await frames.call("terminal.get", { terminal }) as { state: string };
      if (state !== "live") throw new Error(`${terminal} is over`);
    } finally {
      if (passing) channel.send(CLOSE);
    }
  };

  /** For each who reads: what tells it that the connection is gone. */
  const readers = new Set<() => void>();
  void frames.ended.then(() => { for (const end of readers) end(); });

  const terminalOf: Terminal = {
    look(reader: Reader, history): Look {
      let left = false, painting = false, tail = "";
      /** Since when it has so much left to read, and when it last had less. */
      let behind = 0, caught = 0;
      /** What it has not read, and how much of that came over an attachment that is no more. */
      let unread = 0, old = 0;
      /** What it reads, until `next` begins to show the screen: that is refused where the program is over, and then the rest is still read here. */
      let attached: Promise<Channel>, next: Promise<Channel> | undefined;
      const end = (why?: "exited"): void => { if (!left) { left = true; reader.end(why); } };
      const took: Took = (kind, payload) => {
        if (kind === CLOSE) return end(EXITED.test(payload.toString()) ? "exited" : undefined);
        if (kind === RESIZE) {
          now = { columns: payload.readUInt16LE(0), rows: payload.readUInt16LE(2) };
          painting = true;
          tail = "";
          if (wanted && !same(now, wanted)) void isOurs().catch(() => {});
          return reader.screen(now);
        }
        if (kind !== DATA) return;
        unread += payload.length;
        reader.print(payload);
        if (painting) {
          const seen = tail + payload.toString("latin1");
          painting = !PAINTED.test(seen);
          tail = seen.slice(-8);
          if (!painting) reader.shown();
        } else if (!next && !old && unread >= BEHIND) {
          // one that says only now and then what it has read is still behind when as much more waited for that
          if (caught && Date.now() - caught > AT_ONCE_MS) behind = 0;
          caught = 0;
          if (Date.now() - (behind ||= Date.now()) < BEHIND_MS) return;
          behind = 0;
          next = attach(Math.min(history, FEWER_LINES));
        }
      };
      const attach = (lines: number): Promise<Channel> => {
        const mine: Promise<Channel> = frames.attach({ terminal, cols: now.columns, rows: now.rows, observe: true, resize_notifications: true, history: lines }, (...frame) => {
          if (mine === next && frame[0] === RESIZE) {
            leave(attached);
            [attached, next, old] = [mine, undefined, unread];
          }
          if (!left && mine === attached) took(...frame);
        });
        mine.catch(() => { if (mine === attached) end(); else if (mine === next) next = undefined; });
        return mine;
      };
      const leave = (one: Promise<Channel> | undefined): void => void one?.then((channel) => channel.send(CLOSE), () => {});
      attached = attach(history);
      const lost = (): void => end();
      readers.add(lost);
      return {
        read(bytes) {
          const before = Math.min(old, bytes);
          const far = unread >= BEHIND;
          unread -= bytes;
          if (far && unread < BEHIND) caught = Date.now();
          old -= before;
          if (bytes > before) void attached.then((channel) => channel.credit(bytes - before), () => {});
        },
        leave() {
          left = true;
          readers.delete(lost);
          for (const one of [attached, next]) leave(one);
        },
      };
    },
    type(bytes) {
      const done = type(bytes);
      typed = Promise.allSettled([typed, done]);
      return done;
    },
    size(grid, whenTaken) {
      const turn = ++sizes, wasOnlyAlone = taken !== undefined;
      taken = whenTaken;
      if (grid && taken && wasOnlyAlone) void isOurs().then((ours) => { if (ours && turn === sizes) resize(grid); }, () => {});
      else resize(grid);
    },
    looks({ text, back, cursor, cell }) {
      const next = { fg: text, bg: back, cursor, cell };
      if (JSON.stringify(next) === JSON.stringify(display)) return;
      display = next;
      handDoes((channel) => channel.send(FACTS, JSON.stringify(next)));
    },
    async leave() {
      await typed;
      frames.end();
      await frames.ended;
    },
  };
  if (wanted) terminalOf.size(wanted);
  return terminalOf;
}
