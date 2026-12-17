/**
 * Agents a restart stopped (a reboot, herdr's or herdr-core's server going down), offered to the person to start again
 * in their own panes. Nothing is started without their ask.
 *
 * While the runtime runs, the host records the agents in this PC's panes: their kind, their folder, and the conversation
 * each shows where this host reads it from the agent's own process (verifiedConversation). It looks every
 * STOPPED_SWEEP_MS. The record is a file of the state folder named by the runtime's socket, so it outlives this server.
 *
 * An agent reopens its conversation only where the agent itself tells every switch the moment it makes it: today a plain
 * Claude, whose PID record (rewritten on /clear and /resume) is watched, so a rewrite marks it `unsure` in the file at
 * once, before a look reads it. Every other agent (Codex, pi, agy, a `claude attach` client) starts fresh in its pane
 * and folder, and the offer names the conversation it was last seen on, for Earlier sessions to resume after its own
 * checks: no other source here can tell a switch made between two looks.
 *
 * When a look finds the runtime under another lifetime (`herdr_lifetime`), the agents of the last record, the ones that
 * ended just before its last look (STOPPED_GRACE_MS), and every offer an earlier restart left that nobody answered for
 * OFFER_KEPT_MS are the restart's. Nothing is offered until STOPPED_SETTLE_MS after the restart was found (the list says
 * when to ask again), so herdr's or herdr-core's own resume fills its panes first; an offer is made while its pane is
 * still there in the same folder with no agent in it.
 *
 * A restore starts each agent only while its pane is a bare shell in that folder now, under the runtime the restart left,
 * through the launch every other start uses, whose check that no live pane shows the conversation leaves out the pane
 * restored: herdr keeps naming its last conversation there with no agent running (launchExcept). Each pane is answered
 * once for every server of this runtime by a claim file (folderClaims), taken before anything is typed, and in this
 * server's file; a start refused before anything was typed (START_REFUSED) is offered again, any other is not. A server
 * that stops between the claim and the start leaves the pane answered: it is offered no more, and the person starts the
 * agent from its terminal or Earlier sessions.
 */
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, watch, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import type { StoppedSession, StoppedSessionResult, StoppedSessionsOutcome, StoppedSessionsResponse } from "../../../packages/protocol/stopped-sessions.ts";
import { userHome } from "../../../packages/protocol/user-home.ts";
import { agentDriver } from "../agents/agent-driver.ts";
import { readAgyStore } from "../agents/agy/agy-store.ts";
import { claudeAttachArgs } from "../agents/claude/claude-argv.ts";
import { claudeForegroundSession, defaultClaudeConfigDir, processClaudeConfigDir } from "../agents/claude/claude-sessions.ts";
import { claudeProcesses } from "../agents/claude/transcript-claude.ts";
import { codexShownRollout, rolloutThread } from "../agents/codex/codex.ts";
import { herdrSocketPath, paneGet, paneProcessInfo, sessionSnapshot } from "../herdr/client.ts";
import { isNamedPipe } from "../herdr-core/pipe.ts";
import { coreIdentity } from "../herdr-core/runtime.ts";
import { herdrLifetime } from "../panes/finishes.ts";
import { listSessions } from "../panes/session-history.ts";
import { beginPersonResume, storedSessionOfLaunch } from "../panes/session-resume.ts";
import { sessionHistoryAgent } from "../../../packages/protocol/session-history.ts";
import { headerId } from "../services/machines/runtime-move-agents.ts";
import { START_REFUSED } from "../services/machines/runtime-move-reopen.ts";
import type { AgentController } from "./agent-controller.ts";
import { piTarget } from "./pi-target.ts";
import type { SessionManager } from "./session-manager.ts";

/** How often every agent is looked at besides the looks a watched record's change asks for. */
export const STOPPED_SWEEP_MS = 10_000;
/** An agent that ended at most this long before the last look at a runtime that then restarted is the restart's. */
export const STOPPED_GRACE_MS = 30_000;
/** How long after a restart was found its offer waits for herdr's or herdr-core's own resume to fill the panes it resumes. */
export const STOPPED_SETTLE_MS = 5_000;
/** How long an offer nobody answered is kept, across restarts, and a claim beside the runtime's socket with it. */
export const OFFER_KEPT_MS = 7 * 24 * 60 * 60 * 1000;

/** The file's format; a file of another version is never written over. */
const VERSION = 1;

interface Seen {
  pane_id: string;
  agent: string;
  cwd: string;
  /** the conversation the host read from the agent's process at that look, null when it read none */
  conversation: string | null;
  /** the folder of the agent's own record, watched since that look, and the record's name: a rewrite is a change told at once */
  watch?: string;
  record?: string;
  /** a change was told after that look, and no look has read it since */
  unsure?: true;
  /** when it was first seen gone from its pane, under the same runtime */
  ended_at?: number;
}

/** An agent a restart stopped, as offered: `argv` reopens its conversation, null starts it fresh. */
interface Offer {
  pane_id: string;
  agent: string;
  cwd: string;
  argv: string[] | null;
  /** for an agent started fresh: the conversation it was last seen on, for Earlier sessions */
  last_seen: { id: string; title: string | null } | null;
  /** the restart it was first offered after: its claim among this runtime's servers is under that one */
  origin: string;
  /** when it was first offered */
  found_at: number;
}

interface Ledger {
  v: typeof VERSION;
  lifetime: string;
  seen_at: number;
  agents: Seen[];
  restart?: { lifetime: string; found_at: number; stopped: Offer[] };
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

/** The conversation an agent shows, read from its own process, and where its own record of it is kept, if anywhere. */
export interface Shown {
  id: string;
  /** the folder of that record, and the record's own name in it */
  watch?: string;
  record?: string;
}

/** The answers every server of one runtime shares: a pane one restored or set aside, another offers no more. */
export interface Claims {
  /** true for the first to claim the pane of that restart */
  claim(origin: string, paneId: string): boolean;
  answered(origin: string, paneId: string): boolean;
  /** lets go of the claims older than `ms`: their offers are gone by then */
  prune(ms: number): void;
}

type Launched = { agent_started: true } | { agent_started: false; error: { code: string; message: string } };

export interface StoppedSessionPorts {
  /** the state file for the runtime served now, null while none is known */
  file(): string | null;
  /** this PC's roster, null while the runtime cannot be identified */
  roster(): Promise<Roster | null>;
  conversation(pane: HerdrPane): Promise<Shown | null>;
  /** calls `changed` with the file's name (null: not told) when anything in `folder` changes, until the returned call; throws when it cannot */
  watch(folder: string, changed: (name: string | null) => void): () => void;
  claims: Claims;
  /** the title Earlier sessions lists for a conversation of that agent and folder, null for none */
  title(agent: string, cwd: string, id: string): Promise<string | null>;
  pane(paneId: string): Promise<PaneNow | null>;
  /** starts the agent while `current` holds, the check every start makes before each step */
  launch(paneId: string, agent: { kind: string; args?: string[] }, current: () => boolean): Promise<Launched>;
  /** a check that the runtime is still the one of `lifetime`, or null when it is not now */
  current(lifetime: string): (() => boolean) | null;
  now(): number;
}

/** The state file of the runtime at `socket`: one per runtime, whatever port this server listens on. */
export function stoppedSessionsFile(stateDir: string, socket: string): string {
  return join(stateDir, `stopped-sessions-${createHash("sha256").update(socket).digest("hex").slice(0, 16)}.json`);
}

/** The Claude in front of a pane: the session its own PID record names, and the folder that record is in. */
async function claudeShown(paneId: string): Promise<Shown | null> {
  const front = await claudeProcesses(paneId);
  if (front.length !== 1) return null;
  const id = await claudeForegroundSession(front);
  if (id === null) return null;
  const only = front[0]!;
  // a `claude attach` client shows the job's conversation, kept in that job's state, not in a PID record of its own
  if (claudeAttachArgs(only.argv ?? []) !== null) return { id };
  const dir = await processClaudeConfigDir(only.pid, only.argv ?? []).catch(() => null) ?? defaultClaudeConfigDir(userHome());
  return { id, watch: join(dir, "sessions"), record: `${only.pid}.json` };
}

/** The conversation the agent in front of a pane shows, where this host reads it from the agent's process itself. */
export async function verifiedConversation(pane: HerdrPane): Promise<Shown | null> {
  const id = async (read: Promise<string | null | undefined>): Promise<Shown | null> => {
    const found = await read;
    return found ? { id: found } : null;
  };
  switch (pane.agent ?? "") {
    case "claude": return process.env["OVIS_HC_MACHINE"] ? null : claudeShown(pane.pane_id);
    case "codex": return id(codexShownRollout(pane.pane_id).then((rollout) => rollout === null ? null : rolloutThread(rollout)));
    case "agy": return id(readAgyStore(pane).then((store) => store?.session));
    case "pi": return id(piTarget(pane.pane_id).then(({ seen }) => seen === undefined ? null : headerId(seen.path)));
    default: return null;
  }
}

/**
 * Claims in `folder`, one file per pane of a restart, made with O_EXCL: every Ovis server of the runtime reaches the same
 * folder (serverPorts: beside the runtime's socket; on a Windows named pipe, which has no folder, the state folder, so
 * only servers of that state folder share them). Where the folder cannot be used, each server answers for itself.
 */
export function folderClaims(folder: () => string): Claims {
  const path = (origin: string, paneId: string) => join(folder(), createHash("sha256").update(`${origin}\u0000${paneId}`).digest("hex").slice(0, 32));
  return {
    claim(origin, paneId) {
      const at = path(origin, paneId);
      try {
        mkdirSync(dirname(at), { recursive: true, mode: 0o700 });
        closeSync(openSync(at, "wx", 0o600));
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
        console.warn(`stopped sessions: no shared claim (${(error as Error).message}); this server answers for itself`);
        return true;
      }
    },
    answered: (origin, paneId) => existsSync(path(origin, paneId)),
    prune(ms) {
      const dir = folder();
      let names: string[];
      try { names = readdirSync(dir); } catch { return; }
      for (const name of names) {
        if (!/^[0-9a-f]{32}$/.test(name)) continue;
        try { if (Date.now() - statSync(join(dir, name)).mtimeMs > ms) unlinkSync(join(dir, name)); } catch { /* gone, or another server's to remove */ }
      }
    },
  };
}

/**
 * Starts `agent` in `paneId` through `launch`, the person's resume of its conversation refused only where another pane
 * names that conversation: the pane restored has no agent (its shell is in front), whatever herdr still names there.
 */
export async function launchExcept(paneId: string, agent: { kind: string; args?: string[] }, current: () => boolean, deps: {
  panes: () => Promise<readonly HerdrPane[]>;
  launch: (paneId: string, agent: { kind: string; args?: string[] }, current: () => boolean, lock?: Parameters<AgentController["launch"]>[3]) => Promise<Launched>;
}): Promise<Launched> {
  const session = storedSessionOfLaunch(agent.kind, agent.args ?? []);
  if (session === null) return deps.launch(paneId, agent, current);
  const begun = await beginPersonResume(agent.kind, session, async () => ({ panes: (await deps.panes()).filter((pane) => pane.pane_id !== paneId) }));
  if ("error" in begun) return begun;
  try { return await deps.launch(paneId, agent, current, begun.lock); } finally { begun.lock[Symbol.dispose](); }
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
  const socket = () => coreIdentity()?.socket ?? herdrSocketPath();
  return {
    file: () => stoppedSessionsFile(stateDir, socket()),
    roster: async () => {
      const snapshot = await core.passiveSnapshot().catch(() => null);
      return snapshot?.herdr_lifetime ? { lifetime: snapshot.herdr_lifetime, panes: snapshot.panes } : null;
    },
    conversation: verifiedConversation,
    watch: (folder, changed) => {
      const watcher = watch(folder, (_event, name) => changed(typeof name === "string" ? name : null));
      watcher.on("error", () => watcher.close());
      return () => watcher.close();
    },
    claims: folderClaims(() => {
      const at = socket();
      return process.platform === "win32" && isNamedPipe(at) ? join(stateDir, "stopped-session-claims") : join(dirname(at), "ovis-stopped-sessions");
    }),
    title: async (agent, cwd, id) => {
      const kind = sessionHistoryAgent(agent);
      return kind === null ? null : (await listSessions(kind, cwd)).find((row) => row.id === id)?.title ?? null;
    },
    pane: paneNow,
    launch: (paneId, agent, current) => launchExcept(paneId, agent, current, {
      panes: async () => (await sessionSnapshot()).panes,
      launch: (target, started, holds, lock) => core.agents.launch(target, started, undefined, lock, holds),
    }),
    // the runtime's own identity, as the roster's lifetime was read: the collector may not have caught up after a restart
    current: (lifetime) => {
      const { identity, current } = core.sessions.lifetime.checkpoint();
      return identity !== null && herdrLifetime(identity) === lifetime ? current : null;
    },
    now: Date.now,
  };
}

const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((arg) => typeof arg === "string");
const isSeen = (value: unknown): value is Seen => {
  const row = value as Seen;
  return typeof row?.pane_id === "string" && typeof row.agent === "string" && typeof row.cwd === "string"
    && (row.conversation === null || typeof row.conversation === "string")
    && (row.watch === undefined || typeof row.watch === "string") && (row.record === undefined || typeof row.record === "string") && (row.unsure === undefined || row.unsure === true)
    && (row.ended_at === undefined || typeof row.ended_at === "number");
};
const isOffer = (value: unknown): value is Offer => {
  const row = value as Offer;
  return typeof row?.pane_id === "string" && typeof row.agent === "string" && typeof row.cwd === "string"
    && (row.argv === null || strings(row.argv)) && typeof row.origin === "string" && typeof row.found_at === "number"
    && (row.last_seen === null || (typeof row.last_seen?.id === "string" && (row.last_seen.title === null || typeof row.last_seen.title === "string")));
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
  const restart = value.restart;
  if (restart !== undefined && (typeof restart.lifetime !== "string" || typeof restart.found_at !== "number" || !Array.isArray(restart.stopped) || !restart.stopped.every(isOffer))) return null;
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
function offered(entry: Pick<Seen, "pane_id" | "cwd">, panes: readonly HerdrPane[]): boolean {
  const pane = panes.find((candidate) => candidate.pane_id === entry.pane_id);
  return pane !== undefined && !pane.agent && !pane.restore_error && pane.cwd === entry.cwd;
}

/**
 * An agent the restart `origin` stopped, as offered: its conversation reopened only where the agent's own record of it was
 * watched (a plain Claude's PID record) and no change was told after the look that read it; any other starts fresh, with
 * the conversation it was last seen on (not one a change was told after) for Earlier sessions.
 */
async function offerOf(entry: Seen, origin: string, now: number, title: StoppedSessionPorts["title"]): Promise<Offer> {
  const sure = entry.conversation !== null && entry.unsure !== true;
  const argv = sure && entry.watch !== undefined ? agentDriver(entry.agent).resume?.argv(entry.conversation!) ?? null : null;
  const last_seen = argv === null && sure ? { id: entry.conversation!, title: await title(entry.agent, entry.cwd, entry.conversation!).catch(() => null) } : null;
  return { pane_id: entry.pane_id, agent: entry.agent, cwd: entry.cwd, argv, last_seen, origin, found_at: now };
}

/** The same lifetime, agents and restart, whenever each was last seen. */
const sameRecord = (a: Ledger, b: Ledger): boolean => JSON.stringify({ ...a, seen_at: 0 }) === JSON.stringify({ ...b, seen_at: 0 });

export class StoppedSessions {
  private queue: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | null = null;
  /** a look asked for by a change and not begun yet: more changes meanwhile are that same look */
  private asked: Promise<unknown> | null = null;
  /** the changes told for each pane, counted: a look that began before the last one of its pane leaves it unsure */
  private readonly told = new Map<string, number>();
  private readonly watchers = new Map<string, () => void>();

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
    for (const close of this.watchers.values()) close();
    this.watchers.clear();
  }

  /** One at a time: a look, a list and a restore each read and write the file whole. */
  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => {});
    return run;
  }

  /** Settles once every look, list and restore asked for so far has. */
  settled(): Promise<void> {
    return this.queue.then(() => undefined);
  }

  /** Read from the file each time: another server of the state folder may have written it since. */
  private load(path: string): Ledger | null | "foreign" {
    return readLedger(path);
  }

  private save(path: string, ledger: Ledger): void {
    writeLedger(path, ledger);
  }

  /** One look at every agent of the runtime. */
  sweep(): Promise<Roster | null> {
    return this.serial(() => this.look("all"));
  }

  /** A watched record changed: a look at the agents whose record says so. */
  private changed(): void {
    this.asked ??= this.serial(async () => { this.asked = null; await this.look("changed"); }).catch(() => {});
  }

  /**
   * The agents in `paneIds` told a change of their own: written unsure in the record at once, before the look that reads
   * it, so a runtime that stops meanwhile leaves no conversation the agent already left as its own.
   */
  private tell(paneIds: readonly string[]): void {
    for (const paneId of paneIds) this.told.set(paneId, (this.told.get(paneId) ?? 0) + 1);
    const path = this.ports.file();
    const ledger = path === null ? null : this.load(path);
    if (path !== null && ledger !== null && ledger !== "foreign" && ledger.agents.some((entry) => paneIds.includes(entry.pane_id) && !entry.unsure)) {
      this.save(path, { ...ledger, agents: ledger.agents.map((entry) => paneIds.includes(entry.pane_id) ? { ...entry, unsure: true as const } : entry) });
    }
    this.changed();
  }

  /** Watches the folders of the agents' own records, and stops watching the ones no agent keeps; the folders it could not watch. */
  private watchFolders(agents: readonly Seen[]): Set<string> {
    const wanted = new Set(agents.flatMap((entry) => entry.watch === undefined ? [] : [entry.watch]));
    const failed = new Set<string>();
    for (const [folder, close] of this.watchers) if (!wanted.has(folder)) { close(); this.watchers.delete(folder); }
    for (const folder of wanted) {
      if (this.watchers.has(folder)) continue;
      try {
        this.watchers.set(folder, this.ports.watch(folder, (name) => {
          const path = this.ports.file();
          const ledger = path === null ? null : this.load(path);
          // a record named is that agent's own; one not named may be any agent's of the folder; another process's is nobody's here
          const told = ledger === null || ledger === "foreign" ? [] : ledger.agents.filter((entry) => entry.watch === folder && (name === null || entry.record === undefined || entry.record === name)).map((entry) => entry.pane_id);
          if (told.length > 0) this.tell(told);
        }));
      } catch { failed.add(folder); }
    }
    return failed;
  }

  /** What a look reads of one pane's agent: the conversation it shows, and the folder of its own record. */
  private async read(pane: HerdrPane & { agent: string; cwd: string }): Promise<Seen> {
    const shown = await this.ports.conversation(pane).catch(() => null);
    return { pane_id: pane.pane_id, agent: pane.agent, cwd: pane.cwd, conversation: shown?.id ?? null, ...(shown?.watch !== undefined ? { watch: shown.watch, ...(shown.record === undefined ? {} : { record: shown.record }) } : {}) };
  }

  /** One look at the runtime: the restart it finds, the agents running now (`changed`: only those whose record changed). */
  private async look(scope: "all" | "changed"): Promise<Roster | null> {
    const path = this.ports.file();
    const roster = path === null ? null : await this.ports.roster();
    if (path === null || roster === null) return null;
    const before = this.load(path);
    if (before === "foreign") return roster;
    const now = this.ports.now();
    // the changes told before this look began: one told since may not be in what it reads
    const toldBefore = new Map(this.told);
    let restart = before?.restart?.lifetime === roster.lifetime ? before.restart : undefined;
    if (before !== null && before.lifetime !== roster.lifetime) {
      const fresh = await Promise.all(before.agents.filter((entry) => entry.ended_at === undefined || entry.ended_at >= before.seen_at - STOPPED_GRACE_MS)
        .map((entry) => offerOf(entry, roster.lifetime, now, (agent, cwd, id) => this.ports.title(agent, cwd, id))));
      // offers nobody answered after an earlier restart stay offered, unless their pane ran an agent again since
      const carried = (before.restart?.stopped ?? []).filter((offer) => !fresh.some((entry) => entry.pane_id === offer.pane_id));
      restart = { lifetime: roster.lifetime, found_at: now, stopped: [...fresh, ...carried] };
      this.ports.claims.prune(OFFER_KEPT_MS);
    }
    if (restart !== undefined) restart = { ...restart, stopped: restart.stopped.filter((offer) => now - offer.found_at <= OFFER_KEPT_MS && offered(offer, roster.panes) && !this.ports.claims.answered(offer.origin, offer.pane_id)) };
    const kept = before?.lifetime === roster.lifetime ? before.agents : [];
    const agents: Seen[] = [];
    for (const pane of roster.panes) {
      if (!local(pane) || !pane.agent || !pane.cwd) continue;
      const last = kept.find((entry) => entry.pane_id === pane.pane_id);
      const same = last !== undefined && last.ended_at === undefined && last.agent === pane.agent && last.cwd === pane.cwd && last.unsure !== true;
      agents.push(scope === "changed" && same ? last : await this.read({ ...pane, agent: pane.agent, cwd: pane.cwd }));
    }
    for (const entry of kept) {
      if (agents.some((agent) => agent.pane_id === entry.pane_id)) continue;
      // a pane closed is the person's doing; one whose agent ended long before is not the restart's
      if (!roster.panes.some((pane) => pane.pane_id === entry.pane_id)) continue;
      const ended = entry.ended_at ?? now;
      if (now - ended <= STOPPED_GRACE_MS) agents.push({ ...entry, ended_at: ended });
    }
    // a record not watched cannot vouch for its conversation, and a change told during this look stays to be read
    const unwatched = this.watchFolders(agents);
    const recorded = agents.map(({ watch: folder, record, unsure, ...entry }): Seen => ({
      ...entry,
      ...(folder === undefined || unwatched.has(folder) ? {} : { watch: folder, ...(record === undefined ? {} : { record }) }),
      ...(unsure === true && entry.ended_at !== undefined) || this.told.get(entry.pane_id) !== toldBefore.get(entry.pane_id) ? { unsure: true as const } : {},
    }));
    const next: Ledger = { v: VERSION, lifetime: roster.lifetime, seen_at: now, agents: recorded, ...(restart === undefined || restart.stopped.length === 0 ? {} : { restart }) };
    // written only when what it says changes: an agent that ended is written then, and again once it leaves the grace
    if (before === null ? recorded.length > 0 || next.restart !== undefined : !sameRecord(before, next)) this.save(path, next);
    return roster;
  }

  /**
   * A look, and the restart it found; `settling`: how long until the runtime had STOPPED_SETTLE_MS since it was found to
   * resume what it resumes itself, while nothing of it is offered yet.
   */
  private async settledLook(): Promise<{ roster: Roster | null; restart: Ledger["restart"]; path: string | null; settling: number }> {
    const roster = await this.look("all");
    const path = this.ports.file();
    const ledger = path === null ? null : this.load(path);
    const found = ledger === null || ledger === "foreign" ? undefined : ledger.restart;
    const restart = roster !== null && found?.lifetime === roster.lifetime ? found : undefined;
    return { roster, restart, path, settling: restart === undefined ? 0 : Math.max(0, restart.found_at + STOPPED_SETTLE_MS - this.ports.now()) };
  }

  /** The agents the restarts stopped that are offered now. */
  async list(): Promise<StoppedSessionsResponse> {
    return this.serial(async () => {
      const { restart, settling } = await this.settledLook();
      if (settling > 0) return { restart: null, sessions: [], ready_in_ms: settling };
      if (restart === undefined) return { restart: null, sessions: [] };
      const sessions: StoppedSession[] = restart.stopped.map((offer) => ({ pane_id: offer.pane_id, agent: offer.agent, cwd: offer.cwd, resumes: offer.argv !== null, ...(offer.last_seen === null ? {} : { last_seen: offer.last_seen }) }));
      return { restart: restart.lifetime, sessions };
    });
  }

  /** Sets the panes named aside: they are offered no more, by any server of this runtime, and nothing is started. */
  async dismiss(restartId: string, paneIds: readonly string[]): Promise<StoppedSessionsOutcome> {
    return this.serial(async () => {
      const { roster, restart, path, settling } = await this.settledLook();
      const ledger = path === null ? null : this.load(path);
      if (path === null || ledger === null || ledger === "foreign" || roster?.lifetime !== restartId || settling > 0) return { results: paneIds.map((pane_id) => changed(pane_id)) };
      // every pane of this restart already answered: nothing is offered any more
      if (restart === undefined) return { results: paneIds.map((pane_id) => notOffered(pane_id)) };
      const results = paneIds.map((pane_id): StoppedSessionResult => {
        const offer = restart.stopped.find((entry) => entry.pane_id === pane_id);
        return offer !== undefined && this.ports.claims.claim(offer.origin, pane_id) ? { pane_id, outcome: "dismissed" } : notOffered(pane_id);
      });
      this.save(path, withStopped(ledger, restart.stopped.filter((entry) => !paneIds.includes(entry.pane_id))));
      return { results };
    });
  }

  /** Starts each pane named that is still offered, once, in its own pane and folder, under the runtime `restartId` names. */
  async restore(restartId: string, paneIds: readonly string[]): Promise<StoppedSessionsOutcome> {
    return this.serial(async () => {
      const { roster, restart, path, settling } = await this.settledLook();
      const current = this.ports.current(restartId);
      let ledger = path === null ? null : this.load(path);
      if (roster === null || path === null || current === null || roster.lifetime !== restartId || ledger === null || ledger === "foreign" || settling > 0) {
        return { results: paneIds.map((pane_id) => changed(pane_id)) };
      }
      if (restart === undefined) return { results: paneIds.map((pane_id) => notOffered(pane_id)) };
      const results: StoppedSessionResult[] = [];
      for (const paneId of new Set(paneIds)) {
        const offer = ledger.restart?.stopped.find((candidate) => candidate.pane_id === paneId);
        if (offer === undefined) { results.push(notOffered(paneId)); continue; }
        const now = await this.ports.pane(paneId).catch(() => null);
        const busy = refusal(offer, now);
        if (busy !== null || !current()) { results.push({ pane_id: paneId, outcome: "refused", error: busy ?? changed(paneId).error! }); continue; }
        // claimed before the start, among this runtime's servers and in this one's file: none is started twice
        const ours = this.ports.claims.claim(offer.origin, paneId);
        ledger = withStopped(ledger, ledger.restart!.stopped.filter((candidate) => candidate !== offer));
        this.save(path, ledger);
        if (!ours) { results.push(notOffered(paneId)); continue; }
        const agent = offer.argv === null ? { kind: offer.agent } : { kind: offer.agent, args: offer.argv.slice(1) };
        const started = await this.ports.launch(paneId, agent, current).catch((error: unknown): Launched => ({ agent_started: false, error: { code: "unconfirmed", message: error instanceof Error ? error.message : String(error) } }));
        if (started.agent_started) { results.push({ pane_id: paneId, outcome: offer.argv === null ? "started" : "resumed" }); continue; }
        // only a start refused before anything was typed is offered again; any other may have typed its line already
        if (!START_REFUSED.has(started.error.code)) { results.push({ pane_id: paneId, outcome: "unconfirmed", error: started.error }); continue; }
        results.push({ pane_id: paneId, outcome: "refused", error: started.error });
        const again = { ...offer, origin: `${offer.origin}+${this.ports.now()}` };
        ledger = withStopped(ledger, [...ledger.restart!.stopped, again]);
        this.save(path, ledger);
      }
      return { results };
    });
  }
}

function withStopped(ledger: Ledger, stopped: Offer[]): Ledger {
  const { restart, ...rest } = ledger;
  return stopped.length === 0 || restart === undefined ? rest : { ...rest, restart: { ...restart, stopped } };
}

/** Why the pane cannot take the start now, or null when it is a bare shell in the folder the agent ran in. */
function refusal(offer: Offer, now: PaneNow | null): { code: string; message: string } | null {
  if (now === null) return { code: "pane_not_found", message: "The pane is gone." };
  if (now.agent !== null || now.shellInFront === false) return { code: "pane_busy", message: "Something runs in the pane now: nothing was started." };
  // where the runtime does not say what is in front (Windows), nothing is typed into a shell that may be busy
  if (now.shellInFront !== true) return { code: "pane_unknown", message: "Ovis cannot tell whether the pane's shell is free: start the agent from its terminal." };
  if (now.cwd !== offer.cwd) return { code: "folder_changed", message: "The pane's shell is in another folder now: nothing was started." };
  return null;
}

const changed = (pane_id: string): StoppedSessionResult =>
  ({ pane_id, outcome: "refused", error: { code: "restart_changed", message: "The runtime changed since this list: read it again." } });
const notOffered = (pane_id: string): StoppedSessionResult =>
  ({ pane_id, outcome: "refused", error: { code: "not_offered", message: "This pane is not offered any more." } });
