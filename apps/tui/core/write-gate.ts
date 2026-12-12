/**
 * The screen's input into its panes, at the PC's write gate. The screen types into its own hc channel, which the Ovis
 * server on this PC never sees, so every input op of an attach (its bytes, its automatic replies, its focus reports and
 * the size its take advertises) goes through that attach's one Outbox, in order, and its CLOSE is the outbox's last op:
 * nothing accepted is lost to a hide, a tab switch, a reattach or a quit, and nothing goes to a later attach.
 *
 * The unit is a batch: every op queued while an admission is asked goes under it. A batch goes only under an admission
 * the server gave this screen for this core and terminal (`admitWrite`: a lease holder's revoke and ack come first, and
 * the server's ledger names the screen from then), within the admission's life counted from when this screen asked, as
 * a typing lease's is, so this screen's permission always ends before the server stops holding others back. An answer
 * that came too late is given back unused and asked again. Once the batch is on the channel, one call on the same hc
 * line (`barrier`) shows the core has it, and only then is it told as handed (`written`); a line that went first leaves
 * its outcome unknown at the server.
 *
 * What the server answers decides the rest. A setup the gate does not cover (no server listening, another core, plain
 * herdr, a server that wants a token, a refusal) leaves the batch ungated, as hc-direct writers are (docs/terminal-input.md).
 * An answer that never came (`no_answer`, a server error, or one too late twice) still sends the batch, at once, in
 * order and only once: the user's keys are never dropped (the lead's call on #6527). The server is told, best effort
 * (`reportDirect`), so one that hears it leaves that pane unknown (no typing lease there until a fresh attach, and a
 * browser's guesses on it end), and the owner is told (`failed`, `ungated`).
 */
import type { Channel } from "../../../packages/hc/connection.ts";
import type { OvisServer } from "./ovis-server.ts";

export type InputOp =
  | { readonly kind: "data"; readonly bytes: Uint8Array | string }
  | { readonly kind: "automatic"; readonly bytes: Uint8Array | string }
  | { readonly kind: "focus"; readonly focused: boolean }
  | { readonly kind: "resize"; readonly cols: number; readonly rows: number };

/** What went wrong with accepted input: it was sent without the gate (no answer came), or its line went before the core had it. */
export type InputLoss = "ungated" | "lost";

/** One attach's input, in the order sent; `close` is its last op. */
export interface Outbox {
  send(...ops: InputOp[]): void;
  /** the attach's CLOSE, after every op sent before it went or failed; settles once the core answered it */
  close(): Promise<void>;
  /** the core closed this attach's stream: what waits can go nowhere */
  ended(): void;
}

export interface WriteGate {
  outbox(terminal: string, channel: Channel): Outbox;
}

function apply(channel: Channel, op: InputOp): void {
  switch (op.kind) {
    case "data": return channel.write(op.bytes);
    case "automatic": return channel.writeAutomatic(op.bytes);
    case "focus": return channel.focus(op.focused);
    case "resize": return channel.resize(op.cols, op.rows);
    default: { const never: never = op; throw new Error(`unknown input op ${JSON.stringify(never)}`); }
  }
}

/** No gate: every op goes at once (no server named, or a test of the pane machine). */
export const UNGATED: WriteGate = {
  outbox: (_terminal, channel) => ({
    send: (...ops) => { for (const op of ops) apply(channel, op); },
    close: () => channel.close(),
    ended: () => {},
  }),
};

/** The answers that may hide an admission still open at the server: the batch goes ungated and the pane is reported unknown. */
const unanswered = (code: string): boolean => code === "no_answer" || /^http_5\d\d$/.test(code);

export interface GateOptions {
  readonly server: Pick<OvisServer, "admitWrite" | "written" | "reportDirect">;
  /** the id of the core the screen's link is on */
  readonly core: () => Promise<string>;
  /** the loop's clock, in ms */
  readonly now: () => number;
  /** whether the link is up: a batch is not handed to a line that went */
  readonly online: () => boolean;
  /** one call on the link's line, answered once the core read everything sent on that line before it; false: no answer */
  readonly barrier: () => Promise<boolean>;
  /** accepted input that did not reach `terminal` */
  readonly failed: (terminal: string, loss: InputLoss) => void;
  /** this screen's id, the writer the server's ledger names */
  readonly screen?: string;
}

export function writeGate(options: GateOptions): WriteGate {
  const { server, core, now, online, barrier, failed } = options;
  const screen = options.screen ?? crypto.randomUUID();

  return {
    outbox(terminal, channel) {
      const queue: InputOp[] = [];
      let over = false;
      let draining: Promise<void> | null = null;
      let closing: Promise<void> | null = null;

      const drop = (loss: InputLoss) => {
        if (queue.splice(0).length > 0) failed(terminal, loss);
      };

      /** Sends what waits now, at once, in order: no answer came for it. The server is told the pane is unknown. */
      const unadmitted = (id: string) => {
        if (over) return drop("lost");
        for (const op of queue.splice(0)) apply(channel, op);
        void server.reportDirect(terminal, id, screen);
        failed(terminal, "ungated");
      };

      /** One batch: admitted, handed and confirmed, or ungated, or dropped. A late answer is given back and asked again, once. */
      const batch = async (): Promise<void> => {
        let id: string;
        try {
          id = await core();
        } catch {
          return drop("lost");
        }
        for (let asked = 0; asked < 2; asked++) {
          const sentAt = now();
          const answer = await server.admitWrite(terminal, id, screen);
          if (!answer.ok) {
            if (unanswered(answer.code)) return unadmitted(id);
            if (!over) for (const op of queue.splice(0)) apply(channel, op);
            return;
          }
          const { ticket, ttlMs } = answer.value;
          if (over || !online()) {
            void server.written(ticket, id, screen, "unused");
            return drop("lost");
          }
          if (now() >= sentAt + ttlMs) {
            void server.written(ticket, id, screen, "unused");
            continue;
          }
          for (const op of queue.splice(0)) apply(channel, op);
          const confirmed = await barrier();
          void server.written(ticket, id, screen, confirmed ? "handed" : "lost");
          if (!confirmed) failed(terminal, "lost");
          return;
        }
        unadmitted(id);
      };

      const drain = async (): Promise<void> => {
        while (queue.length > 0 && !over) await batch();
        draining = null;
      };

      return {
        send(...ops) {
          if (over || closing !== null) return;
          queue.push(...ops);
          draining ??= drain();
        },
        close() {
          closing ??= (async () => {
            await draining;
            over = true;
            await channel.close();
          })();
          return closing;
        },
        ended() {
          over = true;
          drop("lost");
        },
      };
    },
  };
}
