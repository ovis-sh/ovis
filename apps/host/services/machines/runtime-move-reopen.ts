/**
 * An interrupted move's agents as they are now, and the person's ask to reopen in herdr the ones whose copy on herdr-core
 * ended. Where an agent's copy is comes only from the reserved core's own listing of the terminal recorded for that
 * agent before its start (runMove), read straight over the core's socket, which never starts one: anything less is
 * unknown, never shown as fact, and never reopened.
 */
import { basename } from "node:path";
import { HcConnection } from "../../../../packages/hc/connection.ts";
import { connectCoreSocket } from "../../../../packages/hc/socket-transport.ts";
import type { PaneInfo } from "../../../../packages/protocol/runtime-api.ts";
import type { MoveLeft, MoveReopenResponse, MoveStatus } from "../../../../packages/protocol/runtime-move.ts";
import { AGENT_COMMANDS, MOVE_LABEL } from "../../herdr-core/core-wire-parts.ts";
import { HerdrError } from "../../herdr/client.ts";
import { sessionInUse } from "../../panes/session-resume.ts";
import type { MovedTerminal } from "./runtime-move-previous.ts";
import { readJournal, touched, writeHeldJournal, type JournalKey, type MoveJournal } from "./runtime-move-journal.ts";
import type { MoveSource } from "./runtime-move-run.ts";

/** The terminals of the core at a socket, or null when they could not be listed (none answers, a refusal, a failure). */
export type CoreListing = (core: string) => Promise<MovedTerminal[] | null>;

export const listCore: CoreListing = async (core) => {
  let transport: Awaited<ReturnType<typeof connectCoreSocket>>;
  try { transport = await connectCoreSocket(core); } catch { return null; }
  const hc = new HcConnection(() => transport);
  try { return (await hc.call("terminal.list", { all: true })).terminals; } catch { return null; } finally { hc.close(); }
};

export type CopyOnCore = "running_on_herdr_core" | "herdr_core_copy_ended" | "herdr_core_unknown";

/** Programs that run an agent from the script they are given (`node …/node_modules/@anthropic-ai/claude-code/cli.js`). */
const INTERPRETERS = new Set(["node", "bun", "deno", "python", "python3"]);

/** The agent's own program: its command (`claude`), that on Windows (`claude.exe`), or a native build for a CPU (`codex-x86_64-unknown-linux-musl`). */
function ownProgram(program: string, command: string): boolean {
  return program === command || program === `${command}.exe` || (program.startsWith(`${command}-`) && /^(?:x86_64|aarch64|arm64)-/.test(program.slice(command.length + 1)));
}

/** A script inside the agent's own package: `node_modules/<command>`, or `-code`, `-cli`, `-ai` after it, scoped or not. */
function packageEntry(script: string, command: string): boolean {
  const parts = script.split("/");
  const at = parts.lastIndexOf("node_modules");
  const name = at < 0 ? undefined : parts[at + 1]?.startsWith("@") ? parts[at + 2] : parts[at + 1];
  return name !== undefined && [command, `${command}-code`, `${command}-cli`, `${command}-ai`].includes(name);
}

/**
 * The agent itself in front: its own program (ownProgram), or an interpreter running a script of its package
 * (packageEntry). Any other name is not it: a file a program has open, a folder a script is in, a helper named like it.
 */
function agentInFront(front: NonNullable<MovedTerminal["foreground"]>, agent: string): boolean {
  const command = AGENT_COMMANDS[agent] ?? agent;
  const program = basename(front.argv[0] ?? front.name);
  if (ownProgram(front.name, command) || ownProgram(program, command)) return true;
  const script = front.argv[1];
  return INTERPRETERS.has(program) && script !== undefined && packageEntry(script, command);
}

/**
 * The copy of `agent` the move `move` started in its terminal `recorded`, as a listing of the core shows that address:
 * ended only where the listing has no terminal there, or shows this move's terminal there finished; running with the agent
 * itself in front of it (agentInFront); unknown otherwise: no listing, no recorded terminal, another move's label there,
 * a state not known, nothing or something else in front. A shell in front is unknown too: an agent suspended in the
 * background, or a start line the shell has not read yet, look the same. No other terminal counts.
 */
export function copyOnCore(move: string, recorded: string | undefined, agent: string, listing: readonly MovedTerminal[] | null): CopyOnCore {
  if (listing === null || recorded === undefined) return "herdr_core_unknown";
  const own = listing.find((terminal) => terminal.address === recorded);
  if (own === undefined) return "herdr_core_copy_ended";
  if (own.labels[MOVE_LABEL] !== move) return "herdr_core_unknown";
  if (own.state === "finished") return "herdr_core_copy_ended";
  const front = own.foreground;
  if (own.state !== "live" || front == null || front.pid === own.pid) return "herdr_core_unknown";
  return agentInFront(front, agent) ? "running_on_herdr_core" : "herdr_core_unknown";
}

/** What reopening reads of this server: whose herdr session it serves, the core's listing, its herdr panes, and the start. */
export interface ReopenFacts {
  /** the herdr socket this server serves, the whole path as runMove records it; null while it does not serve herdr */
  owner: () => string | null;
  listing: CoreListing;
  /** herdr's panes, or null when they could not be read */
  panes: () => Promise<readonly PaneInfo[] | null>;
  source: Pick<MoveSource, "pane" | "start">;
}

type Reopened = NonNullable<MoveJournal["ended"][number]["reopen"]>;
const outcomeWhy = (reopen: Reopened): string => reopen === "started" ? "reopened" : reopen === "claimed" ? "reopen_unconfirmed" : `start_failed: ${reopen.slice("failed: ".length)}`;

/**
 * An interrupted move's agents each as it is now (copyOnCore, or what the person's reopen did), and the ones Ovis may
 * reopen in herdr: a copy ended, ended in herdr by this move, not asked for yet, from the herdr socket this server
 * serves, its pane a plain shell, and no herdr pane naming its conversation, which agentLaunch's live-pane check refuses
 * (sessionInUse). A resume of it already under way in this process can still refuse the start.
 */
export async function interruptedView(journal: MoveJournal, facts: ReopenFacts): Promise<{ left: MoveLeft[]; reopen: string[] }> {
  const listing = journal.core === undefined ? null : await facts.listing(journal.core);
  const panes = ownedHere(journal, facts) ? await facts.panes().catch(() => null) : null;
  const left: MoveLeft[] = [];
  const reopen: string[] = [];
  for (const row of touched(journal)) {
    const ended = journal.ended.find((entry) => entry.pane_id === row.pane_id);
    if (ended?.reopen !== undefined) {
      left.push({ ...row, why: outcomeWhy(ended.reopen) });
      continue;
    }
    const why = copyOnCore(journal.id, journal.moved?.find((entry) => entry.pane_id === row.pane_id)?.terminal, row.agent, listing);
    left.push({ ...row, why });
    if (why !== "herdr_core_copy_ended" || ended === undefined || panes === null) continue;
    if (ended.session !== null && sessionInUse(ended.agent, ended.session, panes)) continue;
    const now = await facts.source.pane(ended.pane_id);
    if (now?.agent === null && now.shellInFront === true) reopen.push(ended.pane_id);
  }
  return { left, reopen };
}

const ownedHere = (journal: MoveJournal, facts: ReopenFacts): boolean => journal.source !== undefined && journal.source === facts.owner();

/**
 * The interrupted move `expected` (the journal a result was shown from) as it is now, or null when the journal at its name
 * is not that move, before the core was asked or after: the caller settles again rather than show another move's rows.
 */
export async function interruptedStatus(stateDir: string, port: JournalKey, facts: ReopenFacts, expected: string): Promise<Extract<MoveStatus, { state: "interrupted" }> | null> {
  const journal = readJournal(stateDir, port);
  if (journal === null || journal.id !== expected || journal.state !== "interrupted") return null;
  const { left, reopen } = await interruptedView(journal, facts);
  if (readJournal(stateDir, port)?.id !== expected) return null;
  return { state: "interrupted", reason: journal.reason ?? "", left, ...(reopen.length > 0 ? { reopen: { move: journal.id, panes: reopen } } : {}) };
}

/**
 * Codes for a start herdr or this server refused before anything was typed: the agent was not started. Any other failure
 * (the connection closed, a timeout) may follow keys herdr took, so that start stays unconfirmed.
 */
const REFUSED = new Set(["session_in_use", "resume_in_progress", "other_machine", "cancelled", "connect_failed", "agent_pane_busy", "agent_name_taken", "agent_not_found", "agent_pane_unsupported", "pane_not_found", "invalid_params"]);

/**
 * The person's ask to reopen the agents `shown` of the move `move`, with the journal's lock (takeJournalLock) held by the
 * caller throughout, so no other writer sets it aside or replaces it meanwhile: only those of them still offered now
 * (interruptedView), never one more; each claimed in the journal before its start, so none is started twice, and each
 * write made only over this move's own journal. A start refused (REFUSED) is `failed`; one whose answer was lost stays
 * `claimed`, shown as unconfirmed. `changed` when the move is no longer that one or none shown is offered any more, and
 * then nothing is written; `not_owner` when the move came from another herdr socket, or this server does not serve herdr.
 */
export async function reopenAgents(stateDir: string, port: JournalKey, move: string, shown: readonly string[], facts: ReopenFacts): Promise<"changed" | "not_owner" | MoveReopenResponse> {
  const journal = readJournal(stateDir, port);
  if (journal === null || journal.id !== move || journal.state !== "interrupted") return "changed";
  if (!ownedHere(journal, facts)) return "not_owner";
  const offered = new Set((await interruptedView(journal, facts)).reopen);
  const chosen = journal.ended.filter((entry) => shown.includes(entry.pane_id) && offered.has(entry.pane_id));
  if (chosen.length === 0) return "changed";
  const save = (): boolean => writeHeldJournal(stateDir, port, journal);
  const done = { reopened: 0, failed: 0, unconfirmed: 0 };
  for (const entry of chosen) {
    entry.reopen = "claimed";
    if (!save()) return done.reopened + done.failed + done.unconfirmed === 0 ? "changed" : done;
    try {
      await facts.source.start(entry.pane_id, entry.argv);
      entry.reopen = "started";
      done.reopened++;
    } catch (error) {
      if (!(error instanceof HerdrError && REFUSED.has(error.code))) { done.unconfirmed++; continue; }
      entry.reopen = `failed: ${error.message}`;
      done.failed++;
    }
    try { save(); } catch { /* the claim is written: a lost outcome reads as reopen_unconfirmed, never as offered again */ }
  }
  return done;
}
