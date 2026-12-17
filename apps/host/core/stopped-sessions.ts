/**
 * Agents a restart stopped (a reboot, herdr's or herdr-core's server going down), offered to the person to start again
 * in their own panes. Nothing is started without their ask.
 *
 * While the runtime runs, each look records the agents in this PC's panes: their kind, their folder, and the
 * conversation each shows where this host confirms it itself (verifiedConversation), in a file of the state folder
 * named by the runtime's socket, so it outlives this server. When a look finds the runtime under another lifetime
 * (`herdr_lifetime`: its socket or core made anew), the agents of the last record, and the ones that ended just before
 * its last look (STOPPED_GRACE_MS, a shutdown ends them as it goes), are the restart's. One is offered while its pane is
 * still there in the same folder with no agent in it: herdr's own resume on restore, or hc's from an OSC 7577 report,
 * fill the pane first, and a pane the person started something in is theirs.
 *
 * A restore starts each agent only while its pane is a bare shell in that folder now, under the runtime the restart
 * left, through the launch every other start uses (agentLaunch: a conversation a live pane shows is refused there). An
 * agent whose conversation was confirmed reopens on it (the Earlier sessions command), any other starts fresh. Each is
 * claimed in the file before its start, so none starts twice; a start refused before anything was typed is offered
 * again, one whose answer was lost is not.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { OVIS_CLAUDE_SOURCE } from "../../../packages/protocol/live-session.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import type { StoppedSession, StoppedSessionResult, StoppedSessionsOutcome, StoppedSessionsResponse } from "../../../packages/protocol/stopped-sessions.ts";
import { agentDriver } from "../agents/agent-driver.ts";
import { readAgyStore } from "../agents/agy/agy-store.ts";
import { selectedClaudePane } from "../agents/claude/claude-selection.ts";
import { codexShownRollout, rolloutThread } from "../agents/codex/codex.ts";
import { herdrSocketPath, paneGet, paneProcessInfo } from "../herdr/client.ts";
import { coreIdentity } from "../herdr-core/runtime.ts";
import { herdrLifetime } from "../panes/finishes.ts";
import { headerId } from "../services/machines/runtime-move-agents.ts";
import type { AgentController } from "./agent-controller.ts";
import { piTarget } from "./pi-target.ts";
import type { SessionManager } from "./session-manager.ts";

/** How often the agents are looked at: a conversation changes with an agent's /clear or /resume. */
export const STOPPED_SWEEP_MS = 10_000;
/** An agent that ended at most this long before the last look at a runtime that then restarted is the restart's. */
export const STOPPED_GRACE_MS = 30_000;

/** The file's format; a file of another version is never written over. */
const VERSION = 1;

interface Seen {
  pane_id: string;
  agent: string;
  cwd: string;
  /** the command that reopens its confirmed conversation (the Earlier sessions syntax), null when none was confirmed */
  argv: string[] | null;
  /** when it was first seen gone from its pane, under the same runtime */
  ended_at?: number;
}

interface Ledger {
  v: typeof VERSION;
  lifetime: string;
  seen_at: number;
  agents: Seen[];
  restart?: { lifetime: string; stopped: Seen[] };
}

export interface Roster {
  /** the runtime's lifetime the panes were read under */
  lifetime: string;
  panes: readonly HerdrPane[];
}

/** A pane as a start needs it: its agent, its folder, and whether its shell is in front (null: not known). */
export interface PaneNow {
  agent: string | null;
  cwd: string | null;
  shellInFront: boolean | null;
}

type Launched = { agent_started: true } | { agent_started: false; error: { code: string; message: string } };

export interface StoppedSessionPorts {
  /** the state file for the runtime served now, null while none is known */
  file(): string | null;
  /** this PC's roster, null while the runtime cannot be identified */
  roster(): Promise<Roster | null>;
  conversation(pane: HerdrPane): Promise<string | null>;
  pane(paneId: string): Promise<PaneNow | null>;
  /** starts the agent while `current` holds, the check every start makes before each step */
  launch(paneId: string, agent: { kind: string; args?: string[] }, current: () => boolean): Promise<Launched>;
  /** a check that the runtime is still the one of `lifetime`, or null when it is not now */
  current(lifetime: string): (() => boolean) | null;
  now(): number;
}

/** Refusals given before anything was typed: the agent did not start, so the pane is offered again. */
const REFUSED = new Set(["session_in_use", "resume_in_progress", "other_machine", "cancelled", "connect_failed", "agent_pane_busy", "agent_name_taken", "agent_not_found", "agent_pane_unsupported", "pane_not_found", "invalid_params", "agent_start_failed"]);

/** The state file of the runtime at `socket`: one per runtime, whatever port this server listens on. */
export function stoppedSessionsFile(stateDir: string, socket: string): string {
  return join(stateDir, `stopped-sessions-${createHash("sha256").update(socket).digest("hex").slice(0, 16)}.json`);
}

/** The conversation the agent in front of a pane shows, where this host reads it from the agent's process itself. */
export async function verifiedConversation(pane: HerdrPane): Promise<string | null> {
  switch (pane.agent ?? "") {
    case "claude": {
      // the reported session goes first: only the PID record of the Claude in front names one here
      const session = (await selectedClaudePane({ ...pane, agent_session: null })).agent_session;
      return session?.source === OVIS_CLAUDE_SOURCE ? session.value : null;
    }
    case "codex": {
      const rollout = await codexShownRollout(pane.pane_id);
      return rollout === null ? null : rolloutThread(rollout);
    }
    case "agy": return (await readAgyStore(pane))?.session ?? null;
    case "pi": {
      const seen = (await piTarget(pane.pane_id)).seen;
      return seen === undefined ? null : headerId(seen.path);
    }
    default: return null;
  }
}

/** The pane now as herdr or herdr-core tells it: its shell is in front when its foreground process group is the shell's. */
async function paneNow(paneId: string): Promise<PaneNow | null> {
  try {
    const [pane, info] = await Promise.all([paneGet(paneId), paneProcessInfo(paneId).catch(() => undefined)]);
    const shellInFront = info?.shell_pid == null || info.foreground_process_group_id == null ? null : info.foreground_process_group_id === info.shell_pid;
    return { agent: pane.agent ?? null, cwd: pane.cwd ?? null, shellInFront };
  } catch { return null; }
}

/** This server's runtime: its roster without delivering anything, its panes, and the launch every start goes through. */
export function serverPorts(stateDir: string, core: { sessions: SessionManager; agents: AgentController; passiveSnapshot: () => Promise<{ herdr_lifetime?: string; panes: HerdrPane[] }> }): StoppedSessionPorts {
  return {
    file: () => stoppedSessionsFile(stateDir, coreIdentity()?.socket ?? herdrSocketPath()),
    roster: async () => {
      const snapshot = await core.passiveSnapshot().catch(() => null);
      return snapshot?.herdr_lifetime ? { lifetime: snapshot.herdr_lifetime, panes: snapshot.panes } : null;
    },
    conversation: verifiedConversation,
    pane: paneNow,
    launch: (paneId, agent, current) => core.agents.launch(paneId, agent, undefined, undefined, current),
    // the runtime's own identity, as the roster's lifetime was read: the collector may not have caught up after a restart
    current: (lifetime) => {
      const { identity, current } = core.sessions.lifetime.checkpoint();
      return identity !== null && herdrLifetime(identity) === lifetime ? current : null;
    },
    now: Date.now,
  };
}

const isSeen = (value: unknown): value is Seen => {
  const row = value as Seen;
  return typeof row?.pane_id === "string" && typeof row.agent === "string" && typeof row.cwd === "string"
    && (row.argv === null || (Array.isArray(row.argv) && row.argv.every((arg) => typeof arg === "string")))
    && (row.ended_at === undefined || typeof row.ended_at === "number");
};

/**
 * The file's ledger; null when there is none or it cannot be read as one (it is started over); "foreign" when a newer
 * Ovis wrote it, or it cannot be read at all: it is kept as it is, and nothing is offered from it.
 */
function readLedger(path: string): Ledger | null | "foreign" {
  let text: string;
  try { text = readFileSync(path, "utf8"); } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : "foreign";
  }
  let value: Ledger;
  try { value = JSON.parse(text) as Ledger; } catch { return null; }
  if (typeof value?.v === "number" && value.v > VERSION) return "foreign";
  if (value?.v !== VERSION || typeof value.lifetime !== "string" || typeof value.seen_at !== "number" || !Array.isArray(value.agents) || !value.agents.every(isSeen)) return null;
  if (value.restart !== undefined && (typeof value.restart.lifetime !== "string" || !Array.isArray(value.restart.stopped) || !value.restart.stopped.every(isSeen))) return null;
  return value;
}

function writeLedger(path: string, ledger: Ledger): void {
  mkdirSync(dirname(path), { recursive: true });
  const partial = `${path}.${process.pid}.tmp`;
  writeFileSync(partial, JSON.stringify(ledger), { mode: 0o600 });
  renameSync(partial, path);
}

/** A pane of this PC, not one a machine bridge lists from another (`machine/pane`). */
const local = (pane: Pick<HerdrPane, "pane_id">): boolean => !pane.pane_id.includes("/");

/** A recorded agent still offered by the roster now: its pane there, in its folder, with no agent and nothing herdr could not restore. */
function offered(entry: Seen, panes: readonly HerdrPane[]): boolean {
  const pane = panes.find((candidate) => candidate.pane_id === entry.pane_id);
  return pane !== undefined && !pane.agent && !pane.restore_error && pane.cwd === entry.cwd;
}

export class StoppedSessions {
  private ledger: { path: string; value: Ledger | null | "foreign" } | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly ports: StoppedSessionPorts) {}

  start(everyMs = STOPPED_SWEEP_MS): void {
    if (this.timer !== null) return;
    void this.sweep().catch((error: unknown) => console.warn("stopped sessions: a look failed:", error instanceof Error ? error.message : error));
    this.timer = setInterval(() => void this.sweep().catch(() => {}), everyMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** One at a time: a look, a list and a restore each read and write the file whole. */
  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => {});
    return run;
  }

  private load(path: string): Ledger | null | "foreign" {
    if (this.ledger?.path !== path) this.ledger = { path, value: readLedger(path) };
    return this.ledger.value;
  }

  private save(path: string, ledger: Ledger): void {
    writeLedger(path, ledger);
    this.ledger = { path, value: ledger };
  }

  /** One look at the runtime: the restart it finds, the agents running now. */
  sweep(): Promise<Roster | null> {
    return this.serial(() => this.look());
  }

  private async look(): Promise<Roster | null> {
    const path = this.ports.file();
    const roster = path === null ? null : await this.ports.roster();
    if (path === null || roster === null) return null;
    const before = this.load(path);
    if (before === "foreign") return roster;
    const now = this.ports.now();
    let restart = before?.restart?.lifetime === roster.lifetime ? before.restart : undefined;
    if (before !== null && before.lifetime !== roster.lifetime) {
      const stopped = before.agents.filter((entry) => entry.ended_at === undefined || entry.ended_at >= before.seen_at - STOPPED_GRACE_MS)
        .map(({ ended_at: _ended, ...entry }) => entry);
      restart = { lifetime: roster.lifetime, stopped };
    }
    if (restart !== undefined) restart = { ...restart, stopped: restart.stopped.filter((entry) => offered(entry, roster.panes)) };
    const kept = before?.lifetime === roster.lifetime ? before.agents : [];
    const agents: Seen[] = [];
    for (const pane of roster.panes) {
      if (!local(pane) || !pane.agent || !pane.cwd) continue;
      const conversation = await this.ports.conversation(pane).catch(() => null);
      const argv = conversation === null ? null : agentDriver(pane.agent).resume?.argv(conversation) ?? null;
      agents.push({ pane_id: pane.pane_id, agent: pane.agent, cwd: pane.cwd, argv });
    }
    for (const entry of kept) {
      if (agents.some((agent) => agent.pane_id === entry.pane_id)) continue;
      // a pane closed is the person's doing; one whose agent ended long before is not the restart's
      if (!roster.panes.some((pane) => pane.pane_id === entry.pane_id)) continue;
      const ended = entry.ended_at ?? now;
      if (now - ended <= STOPPED_GRACE_MS) agents.push({ ...entry, ended_at: ended });
    }
    const next: Ledger = { v: VERSION, lifetime: roster.lifetime, seen_at: now, agents, ...(restart === undefined || restart.stopped.length === 0 ? {} : { restart }) };
    // written only when what it says changes: an agent that ended is written then, and again once it leaves the grace
    if (before === null ? agents.length > 0 || next.restart !== undefined : !sameRecord(before, next)) this.save(path, next);
    return roster;
  }

  /** The agents the last restart stopped that are offered now. */
  async list(): Promise<StoppedSessionsResponse> {
    return this.serial(async () => {
      const roster = await this.look();
      const path = this.ports.file();
      const ledger = path === null ? null : this.load(path);
      const restart = roster === null || ledger === null || ledger === "foreign" ? undefined : ledger.restart;
      if (restart === undefined || roster === null || restart.lifetime !== roster.lifetime) return { restart: null, sessions: [] };
      const sessions: StoppedSession[] = restart.stopped.map((entry) => ({ pane_id: entry.pane_id, agent: entry.agent, cwd: entry.cwd, resumes: entry.argv !== null }));
      return { restart: restart.lifetime, sessions };
    });
  }

  /** Sets the panes named aside: they are offered no more, and nothing is started. */
  async dismiss(restartId: string, paneIds: readonly string[]): Promise<StoppedSessionsOutcome> {
    return this.serial(async () => {
      await this.look();
      const path = this.ports.file();
      const ledger = path === null ? null : this.load(path);
      if (path === null || ledger === null || ledger === "foreign" || ledger.restart?.lifetime !== restartId) return { results: paneIds.map((pane_id) => changed(pane_id)) };
      const results = paneIds.map((pane_id): StoppedSessionResult => ledger.restart!.stopped.some((entry) => entry.pane_id === pane_id) ? { pane_id, outcome: "dismissed" } : notOffered(pane_id));
      this.save(path, withStopped(ledger, ledger.restart.stopped.filter((entry) => !paneIds.includes(entry.pane_id))));
      return { results };
    });
  }

  /** Starts each pane named that is still offered, once, in its own pane and folder, under the runtime `restartId` names. */
  async restore(restartId: string, paneIds: readonly string[]): Promise<StoppedSessionsOutcome> {
    return this.serial(async () => {
      const roster = await this.look();
      const path = this.ports.file();
      const current = this.ports.current(restartId);
      let ledger = path === null ? null : this.load(path);
      if (roster === null || path === null || current === null || roster.lifetime !== restartId || ledger === null || ledger === "foreign" || ledger.restart?.lifetime !== restartId) {
        return { results: paneIds.map((pane_id) => changed(pane_id)) };
      }
      const results: StoppedSessionResult[] = [];
      for (const paneId of new Set(paneIds)) {
        const entry = ledger.restart?.stopped.find((candidate) => candidate.pane_id === paneId);
        if (entry === undefined) { results.push(notOffered(paneId)); continue; }
        const now = await this.ports.pane(paneId).catch(() => null);
        const busy = refusal(entry, now);
        if (busy !== null || !current()) { results.push({ pane_id: paneId, outcome: "refused", error: busy ?? changed(paneId).error! }); continue; }
        // claimed before the start: a server that stops during it never offers the pane again
        ledger = withStopped(ledger, ledger.restart!.stopped.filter((candidate) => candidate !== entry));
        this.save(path, ledger);
        const agent = entry.argv === null ? { kind: entry.agent } : { kind: entry.agent, args: entry.argv.slice(1) };
        const started = await this.ports.launch(paneId, agent, current).catch((error: unknown): Launched => ({ agent_started: false, error: { code: "unconfirmed", message: error instanceof Error ? error.message : String(error) } }));
        if (started.agent_started) { results.push({ pane_id: paneId, outcome: entry.argv === null ? "started" : "resumed" }); continue; }
        if (!REFUSED.has(started.error.code)) { results.push({ pane_id: paneId, outcome: "unconfirmed", error: started.error }); continue; }
        results.push({ pane_id: paneId, outcome: "refused", error: started.error });
        ledger = withStopped(ledger, [...ledger.restart!.stopped, entry]);
        this.save(path, ledger);
      }
      return { results };
    });
  }
}

/** The same lifetime, agents and restart, whenever each was last seen. */
const sameRecord = (a: Ledger, b: Ledger): boolean => JSON.stringify({ ...a, seen_at: 0 }) === JSON.stringify({ ...b, seen_at: 0 });

function withStopped(ledger: Ledger, stopped: Seen[]): Ledger {
  const { restart, ...rest } = ledger;
  return stopped.length === 0 || restart === undefined ? rest : { ...rest, restart: { lifetime: restart.lifetime, stopped } };
}

/** Why the pane cannot take the start now, or null when it is a bare shell in the folder the agent ran in. */
function refusal(entry: Seen, now: PaneNow | null): { code: string; message: string } | null {
  if (now === null) return { code: "pane_not_found", message: "The pane is gone." };
  if (now.agent !== null || now.shellInFront === false) return { code: "pane_busy", message: "Something runs in the pane now: nothing was started." };
  // where the runtime does not say what is in front (Windows), nothing is typed into a shell that may be busy
  if (now.shellInFront !== true) return { code: "pane_unknown", message: "Ovis cannot tell whether the pane's shell is free: start the agent from its terminal." };
  if (now.cwd !== entry.cwd) return { code: "folder_changed", message: "The pane's shell is in another folder now: nothing was started." };
  return null;
}

const changed = (pane_id: string): StoppedSessionResult =>
  ({ pane_id, outcome: "refused", error: { code: "restart_changed", message: "The runtime changed since this list: read it again." } });
const notOffered = (pane_id: string): StoppedSessionResult =>
  ({ pane_id, outcome: "refused", error: { code: "not_offered", message: "This pane is not offered any more." } });
