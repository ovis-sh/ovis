/**
 * The terminals moves built on herdr-core (each labeled MOVE_LABEL with its move's id) that still run there
 * once the runtime went back to herdr: what a new move must not build a second copy beside, and their end.
 */
import { HcConnection } from "../../../../packages/hc/connection.ts";
import { coreSocket } from "../../../../packages/hc/core-socket.ts";
import type { Terminal } from "../../../../packages/hc/hc-api.generated.ts";
import type { MovePrevious } from "../../../../packages/protocol/runtime-move.ts";
import { MOVE_LABEL } from "../../herdr-core/core-wire.ts";
import { findHc } from "../../herdr-core/discovery.ts";
import { coreAnswers, spawnHcConnect } from "../../herdr-core/hc-connect.ts";
import { hcEnv } from "../../herdr-core/runtime.ts";

export type MovedTerminal = Pick<Terminal, "address" | "cwd" | "pid" | "foreground" | "labels">;

export interface PreviousMoveCore {
  /** the live terminals a move labeled; none where no core runs (none is started to be asked); throws when the core cannot be asked */
  live: () => Promise<MovedTerminal[]>;
  /** ends these terminals, and returns once the core lists none of them live */
  end: (addresses: readonly string[]) => Promise<void>;
}

const moved = (terminal: MovedTerminal): boolean => Boolean(terminal.labels[MOVE_LABEL]);
/** the program the terminal started (its shell) is the one in front, as the core says: core-wire.ts reads a pane's command so too */
const shellInFront = (terminal: MovedTerminal): boolean => terminal.foreground != null && terminal.pid != null && terminal.foreground.pid === terminal.pid;

export function previousMove(terminals: readonly MovedTerminal[]): MovePrevious | null {
  const left = terminals.filter(moved);
  if (left.length === 0) return null;
  return {
    shells: left.filter(shellInFront).length,
    running: left.filter((terminal) => !shellInFront(terminal)).map((terminal) => ({ command: terminal.foreground?.name ?? "?", cwd: terminal.foreground?.cwd ?? terminal.cwd })),
  };
}

/**
 * Ends the earlier moves' terminals that have only their shell in front, as the core lists them right before:
 * one where a command started since the person looked is left running. Not atomic: hc has no kill that holds only
 * while the shell is in front, so a command started on herdr-core between that read and the kill ends with it.
 */
export async function endPreviousShells(core: PreviousMoveCore): Promise<MovePrevious | null> {
  const idle = (await core.live()).filter((terminal) => moved(terminal) && shellInFront(terminal));
  if (idle.length > 0) await core.end(idle.map((terminal) => terminal.address));
  return previousMove(await core.live());
}

/** herdr-core as a move finds it (coreDestination in runtime-move-service.ts), asked only while it runs. */
export function hcPreviousMoveCore(): PreviousMoveCore {
  const withCore = async <T>(none: T, work: (hc: HcConnection) => Promise<T>): Promise<T> => {
    const env = hcEnv() ?? process.env;
    if (!coreSocket({ env }).running) return none;
    const found = await findHc();
    if (found === null) return none;
    // `hc connect` starts a core that does not run: one that does not has no terminals to ask for
    const runs = await coreAnswers(found.bin, Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)));
    if (runs === false) return none;
    if (runs === null) throw new Error("herdr-core does not say whether it runs");
    const hc = new HcConnection(() => spawnHcConnect(found.bin, env));
    try { return await work(hc); } finally { hc.close(); }
  };
  const list = async (hc: HcConnection): Promise<MovedTerminal[]> => (await hc.call("terminal.list", { all: true })).terminals.filter((terminal) => terminal.state === "live" && moved(terminal));
  return {
    live: () => withCore([], list),
    end: (addresses) => withCore(undefined, async (hc) => {
      // one gone meanwhile answers with an error: what counts is that none of them is listed live after
      await Promise.all(addresses.map((address) => hc.call("terminal.kill", { terminal: address }).catch(() => undefined)));
      // a killed terminal may take a moment to be listed as finished, as the move's own end waits for
      for (const deadline = Date.now() + 10_000; ;) {
        if (!(await list(hc)).some((terminal) => addresses.includes(terminal.address))) return;
        if (Date.now() > deadline) throw new Error("terminals of the earlier move are still running on herdr-core");
        await Bun.sleep(200);
      }
    }),
  };
}
