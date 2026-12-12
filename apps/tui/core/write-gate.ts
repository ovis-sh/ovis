/**
 * The screen's writes into its panes at the PC's write gate. The screen types into its own hc channel, which the Ovis
 * server on this PC never sees, so on its own its typing and its terminals' replies would be in no viewer's write stamps,
 * and a browser holding a pane's typing lease would not be told before them. Each pane's writes therefore wait, in the
 * order they were sent, until the server admitted them (ovis-server.ts `admitWrite`: a lease holder's revoke and ack
 * come first, and the server's input ledger counts them as the screen's from then), go, and are told as gone
 * (`written`). A server that does not answer that it admitted them (none named, another core, a refusal, no answer)
 * leaves them ungated, as hc-direct writers are: they go at once, and for RETRY_MS after such an answer every write does.
 */
import type { OvisServer } from "./ovis-server.ts";

/** How long writes go ungated after the server did not admit one: a server that went away is not asked at every key. */
export const RETRY_MS = 30_000;

export interface WriteGate {
  /** `write` hands bytes to `terminal`'s hc channel: run once the PC admitted it, after every write sent before it for that terminal */
  send(terminal: string, write: () => void): void;
}

/** No gate: every write goes at once (no server named, or a test of the pane machine). */
export const UNGATED: WriteGate = { send: (_terminal, write) => write() };

export interface GateOptions {
  readonly server: Pick<OvisServer, "admitWrite" | "written">;
  /** the id of the core the screen's link is on */
  readonly core: () => Promise<string>;
  /** the loop's clock, in ms */
  readonly now: () => number;
  /** this screen's id, the writer the server's ledger names */
  readonly screen?: string;
}

export function writeGate(options: GateOptions): WriteGate {
  const { server, core, now } = options;
  const screen = options.screen ?? crypto.randomUUID();
  const queues = new Map<string, (() => void)[]>();
  let ungatedUntil = -Infinity;

  const admit = async (terminal: string): Promise<string | null> => {
    try {
      const answer = await server.admitWrite(terminal, await core(), screen);
      return answer.ok ? answer.value.ticket : null;
    } catch {
      return null;
    }
  };

  const pump = async (terminal: string, queue: (() => void)[]): Promise<void> => {
    while (queue.length > 0) {
      const ticket = now() < ungatedUntil ? null : await admit(terminal);
      if (ticket === null) ungatedUntil = Math.max(ungatedUntil, now() + RETRY_MS);
      for (const write of queue.splice(0)) write();
      if (ticket !== null) void server.written(ticket);
    }
    queues.delete(terminal);
  };

  return {
    send(terminal, write) {
      const queue = queues.get(terminal);
      if (queue !== undefined) {
        queue.push(write);
        return;
      }
      if (now() < ungatedUntil) {
        write();
        return;
      }
      const started = [write];
      queues.set(terminal, started);
      void pump(terminal, started);
    },
  };
}
