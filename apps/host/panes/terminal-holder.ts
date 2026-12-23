import { ownBoxDrawn } from "../dialogs/own-box.ts";
import { withCheck } from "../herdr/channel.ts";
import { HerdrError, paneProcessInfo, paneRead, type ProcessInfo } from "../herdr/client.ts";
import { type JobProcess, linuxTerminalChild, readsTerminal, takesLines, type TerminalChild } from "../platform/foreground-job.ts";
import { processStartUpperBound } from "../platform/process-start.ts";
import { runsAgentProgram } from "./agent-process.ts";

/** The screens an agent runs as a program of its own for as long as it lives, by their script: Hermes's, with `--tui` (0.21.5). */
const OWN_SCREENS: ReadonlyMap<string, RegExp> = new Map([["hermes", /[\\/]ui-tui[\\/]dist[\\/]entry\.js$/u]]);
/** Another program in the agent's job that starts with it is taken for a part of it too, not for what it waits for. */
const PART_OF_AGENT_MS = 10_000;
/** A program younger than this may be a short look of the agent's own (Codex asks `ps`), which has gone by then. */
const PASSING_MS = 1_000;

/** The command without the options of node or bun: Gemini starts its screen as `node --max-old-space-size=… gemini` (0.74.1). */
function withoutRuntimeOptions(argv: string[]): string[] {
  const script = /(?:^|\/)(?:node|bun)$/u.test(argv[0] ?? "") ? argv.findIndex((word, index) => index > 0 && !word.startsWith("-")) : -1;
  return script > 1 ? [argv[0]!, ...argv.slice(script)] : argv;
}

const boxDrawn = (paneId: string, agent: string): Promise<boolean | null> =>
  paneRead({ paneId, source: "detection", format: "text" }).then((read) => ownBoxDrawn(agent, read.text));

/**
 * The one answer to "does the agent have the terminal now": the program it opened there and waits for (the editor of its
 * Ctrl+G, a shell), which takes every key typed into the pane, or null. Neither runtime tells that program from a tool
 * server beside the agent: herdr names every process of the job in front, herdr-core only its first. A program with a job
 * of its own has the terminal. In the agent's own job one that started with the agent is a part of it, and a later one has
 * the terminal where it waits for the next key, where the terminal takes whole lines, or where the agent's box is not on
 * the screen, as under vim; of an agent whose box nobody reads, that is not said. Read on Linux alone: elsewhere, and
 * where the agent runs on another PC, null says nothing. It throws where the runtime does not answer: that is no null.
 */
export async function terminalHolder(paneId: string, agent: string | null | undefined, known?: ProcessInfo | null | (() => Promise<ProcessInfo | null | undefined>)): Promise<TerminalChild | null> {
  if (process.platform !== "linux" || agent == null) return null;
  const info = await (typeof known === "function" ? known() : known ?? paneProcessInfo(paneId));
  const shell = info?.shell_pid;
  if (typeof shell !== "number" || info?.other_machine) return null;
  const screen = OWN_SCREENS.get(agent);
  const owns = ({ name, argv }: JobProcess) => runsAgentProgram({ name, argv0: argv[0] ?? null, argv: withoutRuntimeOptions(argv) }, agent) || (screen !== undefined && argv.some((word) => screen.test(word)));
  for (;;) {
    const child = linuxTerminalChild(shell, owns);
    if (child === null || child.ownJob) return child;
    if (child.after < PART_OF_AGENT_MS) return null;
    if (readsTerminal(child.pid) || await takesLines(child.tty) === true) return child;
    if (await boxDrawn(paneId, agent) !== false) return null;
    // herdr may take its time over the screen, and the program be gone since
    if (linuxTerminalChild(shell, owns)?.pid !== child.pid) continue;
    const started = processStartUpperBound(child.pid);
    const left = started === null ? 0 : PASSING_MS - (Date.now() - started);
    if (left <= 0) return child;
    await Bun.sleep(left);
  }
}

/** what a refusal for it says it was checked by */
export const TERMINAL_HELD = "terminal-held";
const TERMINAL_HELD_MESSAGE = "A program the agent opened is still open in the terminal; close it there, then send";

/**
 * `agent_blocked` for a program the agent opened and waits for. herdr reports the agent at rest under it and says nothing
 * when it ends, so a queued message refused for it is tried again once it has.
 */
export class TerminalHeldRefusal extends HerdrError {
  constructor() {
    super("agent_blocked", TERMINAL_HELD_MESSAGE);
    withCheck(this, TERMINAL_HELD);
  }
}

export async function requireTerminal(paneId: string, agent: string | null | undefined, known?: ProcessInfo | null): Promise<void> {
  if (await terminalHolder(paneId, agent, known) !== null) throw new TerminalHeldRefusal();
}

/**
 * Whether what TerminalHeldRefusal refused has ended, asked again and again: the agent has the terminal at two looks in a
 * row. The first is too early to go by what herdr says of the agent: under a program that opened right after a message's
 * Enter it keeps the "idle" from before, and reads the agent at work only once its screen is back (0.14 s later, Codex
 * without its hooks on Herdr 0.9.5). A look the runtime does not answer throws, and counts for none.
 */
export function terminalReturned(paneId: string, agent: string | null): () => Promise<boolean> {
  let free = false;
  return async () => {
    if (await terminalHolder(paneId, agent) !== null) return free = false;
    if (free) return true;
    free = true;
    return false;
  };
}
