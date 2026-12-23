import { type Channel, CLOSE, DATA, FOCUS, Frames, RESIZE, type Took } from "./core-frames.ts";
import type { Grid, Look, Reader, Terminal } from "./terminal.ts";

/** Where a paint of the whole screen ends. */
const PAINTED = /\[\?9001[hl]/;
/** The other reasons for an end are herdr-core's own (`holder_lost`, `server_stop`): the terminal may be back. */
const EXITED = /"reason":"(?:exited|killed)"/;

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
  let hand: Promise<Channel> | undefined;
  const typing = (): Promise<Channel> => {
    const { columns: cols, rows } = wanted ?? now;
    if (hand) return hand;
    // what is printed goes to the observers; here it is only let go by
    const mine = hand = frames.attach({ terminal, cols, rows }, (kind, payload, channel) => {
      if (kind === DATA) channel.credit(payload.length);
      if (kind === CLOSE) lost();
    });
    const lost = (): void => { if (hand === mine) hand = undefined; };
    mine.catch(lost);
    return mine;
  };
  /** Only where it is there: a size nobody could set is no reason to fail, the terminal is over or herdr-core is gone. */
  const handDoes = (act: (channel: Channel) => void): void => void hand?.then(act, () => {});

  /** Settles once herdr-core has all that was typed. */
  let typed: Promise<unknown> = Promise.resolve();
  const type = async (bytes: Uint8Array): Promise<void> => {
    const channel = await typing();
    channel.send(RESIZE, sizeOf(wanted ?? now));
    const word = bytes.length === 3 ? Buffer.from(bytes).toString("latin1") : "";
    if (word === "\x1b[I" || word === "\x1b[O") channel.send(FOCUS, new Uint8Array([Number(word === "\x1b[I")]));
    else channel.send(DATA, bytes);
    // it takes what was typed before it answers this
    const { state } = await frames.call("terminal.get", { terminal }) as { state: string };
    if (state !== "live") throw new Error(`${terminal} is over`);
  };

  const terminalOf: Terminal = {
    look(reader: Reader, history): Look {
      let left = false, painting = false, tail = "";
      const end = (why?: "exited"): void => { if (!left) { left = true; reader.end(why); } };
      const took: Took = (kind, payload) => {
        if (left) return;
        if (kind === CLOSE) return end(EXITED.test(payload.toString()) ? "exited" : undefined);
        if (kind === RESIZE) {
          now = { columns: payload.readUInt16LE(0), rows: payload.readUInt16LE(2) };
          painting = true;
          tail = "";
          return reader.screen(now);
        }
        if (kind !== DATA) return;
        reader.print(payload);
        if (!painting) return;
        const seen = tail + payload.toString("latin1");
        painting = !PAINTED.test(seen);
        tail = seen.slice(-8);
        if (!painting) reader.shown();
      };
      const attached = frames.attach({ terminal, cols: now.columns, rows: now.rows, observe: true, resize_notifications: true, history }, took);
      attached.catch(() => end());
      void frames.ended.then(() => end());
      return {
        read: (bytes) => { if (bytes) void attached.then((channel) => channel.credit(bytes), () => {}); },
        leave() {
          left = true;
          void attached.then((channel) => channel.send(CLOSE), () => {});
        },
      };
    },
    type(bytes) {
      const done = type(bytes);
      typed = Promise.allSettled([typed, done]);
      return done;
    },
    size(grid) {
      wanted = grid;
      if (grid && !hand) void typing().catch(() => {});
      else if (grid) handDoes((channel) => channel.send(RESIZE, sizeOf(grid)));
      else {
        // the size goes back to whoever else types there
        handDoes((channel) => channel.send(CLOSE));
        hand = undefined;
      }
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
