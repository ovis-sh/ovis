/**
 * The journal of this server's move (`runtime-move-<port>.json` in the state folder) and the one lock every writer of it
 * holds: a kernel lock named for the journal's path (platform/kernel-lock.ts), which the live writer of a move holds from
 * its first save to its outcome and the kernel frees when that process dies. So a journal whose lock is held belongs to a
 * live writer, and one whose lock is free and still mid-move belongs to a server that stopped. Settling, setting aside
 * and reopening take the same lock first, and change nothing while it is held.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, renameSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { RuntimeName } from "../../../../packages/protocol/machines.ts";
import type { MoveStatus } from "../../../../packages/protocol/runtime-move.ts";
import { writePrivateState } from "../../platform/private-state.ts";
import { abstractSocketLock, KernelLockFailed, namedMutexLock } from "../../platform/kernel-lock.ts";
import { MoveLockUnsafe, takeClaimLock } from "./runtime-move-lock.ts";

type Phase = "ending" | "building" | "starting" | "switching" | "rolling_back";
export interface MoveJournal {
  id: string;
  state: Phase | "committed" | "done" | "rolled_back" | "interrupted";
  reason?: string;
  /**
   * the agents ended in herdr: what a rollback puts back. `reopen`: the person asked to reopen it after an interruption,
   * written before its start (`claimed`, which stays when the start's answer was lost), then `started` or `failed: …`
   * for a start herdr refused; asked once only (runtime-move-reopen.ts)
   */
  ended: { pane_id: string; agent: string; argv: string[]; session: string | null; reopen?: "claimed" | "started" | `failed: ${string}` }[];
  /**
   * every agent the move starts on herdr-core, written before its start, one ended in herdr by the person included.
   * `terminal`: the herdr-core terminal it is started in, assigned before the start (an older Ovis wrote none)
   */
  moved?: { pane_id: string; agent: string; terminal?: string }[];
  left: { pane_id: string; agent: string; why: string }[];
  /** the herdr-core socket the move went to: another Ovis holding its lock is why a switch to it did not complete */
  core?: string;
  /** the herdr socket it ended agents in, resolved (its real path): only a server of that very socket reopens them */
  source?: string;
  /** a rollback could not confirm the move's terminals on the destination are gone: some may still run there */
  uncleared?: true;
}

/**
 * What a server's journal is kept under: its port, or `import` for the desktop app's import, whose app may come back on
 * another port while its core and state folder stay
 */
export type JournalKey = number | "import";

export const journalPath = (stateDir: string, port: JournalKey): string => join(stateDir, `runtime-move-${port}.json`);

/** What is at the journal's name: nothing, a file that is no journal (kept, never taken for none), or a move's journal. */
export type JournalFile = { kind: "none" } | { kind: "unreadable" } | { kind: "move"; journal: MoveJournal };

export function inspectJournal(stateDir: string, port: JournalKey): JournalFile {
  const path = journalPath(stateDir, port);
  if (!existsSync(path)) return { kind: "none" };
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return value !== null && typeof value === "object" && typeof (value as MoveJournal).id === "string" && Array.isArray((value as MoveJournal).ended)
      ? { kind: "move", journal: value as MoveJournal }
      : { kind: "unreadable" };
  } catch {
    return { kind: "unreadable" };
  }
}

export function readJournal(stateDir: string, port: JournalKey): MoveJournal | null {
  const file = inspectJournal(stateDir, port);
  return file.kind === "move" ? file.journal : null;
}

export function switchedMove(stateDir: string, port: JournalKey): boolean {
  const state = readJournal(stateDir, port)?.state;
  return state === "switching" || state === "committed";
}

/**
 * The ids of the moves this server ran from its herdr session: its journal and the ones set aside, which name every
 * move id it labeled terminals on herdr-core with. A journal that cannot be read names none.
 */
export function ownMoveIds(stateDir: string, port: JournalKey): Set<string> {
  const ids = new Set<string>();
  let names: string[];
  try { names = readdirSync(stateDir); } catch { return ids; }
  const ours = new RegExp(`^runtime-move-${port}(?:\\.[^/]+)?\\.json$`);
  for (const name of names.filter((entry) => ours.test(entry))) {
    try {
      const id: unknown = (JSON.parse(readFileSync(join(stateDir, name), "utf8")) as { id?: unknown }).id;
      if (typeof id === "string" && id !== "") ids.add(id);
    } catch { /* a journal that cannot be read names no move */ }
  }
  return ids;
}

export interface JournalLock { release: () => void }

/**
 * The journal's lock, named for its real path, or null while another holder has it (this process included): an
 * abstract socket on Linux, a named mutex on Windows, an flock beside it elsewhere. One that cannot be taken at all is
 * treated as held: nothing is changed without it.
 */
export function takeJournalLock(stateDir: string, port: JournalKey): JournalLock | null {
  const path = resolve(journalPath(stateDir, port));
  let key = path;
  try { key = join(realpathSync(dirname(path)), basename(path)); } catch { /* a folder not made yet: its plain path */ }
  const name = `ovis-move-journal-${Bun.hash(key).toString(36)}`;
  try {
    switch (process.platform) {
      case "linux":
      case "android": {
        const release = abstractSocketLock(`${name}-${process.getuid!()}`);
        return release === null ? null : { release };
      }
      case "win32": {
        const release = namedMutexLock(`Local\\${name}`);
        return release === null ? null : { release };
      }
      case "darwin":
      case "aix":
      case "cygwin":
      case "freebsd":
      case "haiku":
      case "netbsd":
      case "openbsd":
      case "sunos":
        return takeClaimLock(`${path}.lock`);
    }
  } catch (error) {
    if (error instanceof KernelLockFailed || error instanceof MoveLockUnsafe) {
      console.warn(`Ovis: the move journal's lock could not be taken, so the journal is left as it is: ${error.message}`);
      return null;
    }
    throw error;
  }
}

/**
 * Writes `journal` with its lock held by the caller, only over the same move (`create`: only where none is), so no writer
 * puts back a move set aside or overwrites another one. False when it wrote nothing.
 */
export function writeHeldJournal(stateDir: string, port: JournalKey, journal: MoveJournal, create = false): boolean {
  const path = journalPath(stateDir, port);
  if (create ? existsSync(path) : readJournal(stateDir, port)?.id !== journal.id) return false;
  writePrivateState(path, journal);
  return true;
}

/** The journal a result was shown from: its move id (null for one that cannot be read) and its state then. */
export interface ShownJournal { id: string | null; state: string }

const asideName = (port: JournalKey, id: string): string => `runtime-move-${port}.${id}.json`;

/**
 * Sets aside, never deleted, the journal shown (`expected`), under its lock: `busy` while a live writer holds it,
 * `changed` when what is there now is not that move in that state (nothing is touched), `archived` once it is aside.
 */
export function archiveJournal(stateDir: string, port: JournalKey, expected: ShownJournal): "archived" | "changed" | "busy" {
  const lock = takeJournalLock(stateDir, port);
  if (lock === null) return "busy";
  try {
    const now = inspectJournal(stateDir, port);
    if (now.kind === "none") return "changed";
    const shown = now.kind === "unreadable" ? { id: null, state: "unreadable" } : { id: now.journal.id, state: now.journal.state };
    if (shown.id !== expected.id || shown.state !== expected.state) return "changed";
    renameSync(journalPath(stateDir, port), join(stateDir, asideName(port, shown.id ?? `unreadable-${Date.now()}`)));
    return "archived";
  } finally { lock.release(); }
}

/**
 * Why an interrupted move lists an agent: only that the move ended or moved it. Where it runs now was never checked, so
 * no row says, a row an older Ovis settled included.
 */
const UNCHECKED = "unchecked";

export function journalStatus(journal: MoveJournal | null): MoveStatus | null {
  if (!journal) return null;
  if (journal.state === "done" || journal.state === "committed") return { state: "done" };
  const uncleared = journal.uncleared ? { uncleared: true as const } : {};
  if (journal.state === "rolled_back") return { state: journal.state, reason: journal.reason ?? "", left: journal.left, ...uncleared };
  if (journal.state === "interrupted") return { state: journal.state, reason: journal.reason ?? "", left: journal.left.map((entry) => ({ ...entry, why: UNCHECKED })), ...uncleared };
  return null;
}

/** the agents an interrupted move lists: each it ended in herdr or started on herdr-core, once */
export function touched(journal: MoveJournal): MoveJournal["left"] {
  const rows = new Map<string, MoveJournal["left"][number]>();
  for (const entry of [...journal.ended, ...journal.moved ?? []]) if (!rows.has(entry.pane_id)) rows.set(entry.pane_id, { pane_id: entry.pane_id, agent: entry.agent, why: UNCHECKED });
  return [...rows.values()];
}

const STEP: Readonly<Record<Phase, Extract<MoveStatus, { state: "moving" }>["step"]>> = {
  ending: "ending_agents", building: "building", starting: "starting_agents", switching: "switching", rolling_back: "ending_agents",
};

/**
 * What the journal says after settling: `none`; `unreadable` (kept as it is); `pending` while a live writer holds its lock
 * (a move or a reopen on another server), shown as it is and settled on a later read; or `move`, settled, its journal
 * (null once a finished move was set aside).
 */
export type Settled =
  | { kind: "none" }
  | { kind: "unreadable" }
  | { kind: "pending"; status: MoveStatus; shown: ShownJournal }
  | { kind: "move"; journal: MoveJournal | null };

/**
 * Settles a move no live writer holds: one its server left mid-move is `interrupted`, a switch that came up is `done`.
 * `coreTaken`: whether another Ovis serves the core a move went to now (its lock is held), which is why a switch to it
 * did not complete.
 */
export function settleJournal(stateDir: string, port: JournalKey, serving: RuntimeName, coreTaken: (core: string) => boolean = () => false): Settled {
  const first = inspectJournal(stateDir, port);
  if (first.kind === "none") return first;
  const lock = takeJournalLock(stateDir, port);
  if (lock === null) {
    if (first.kind === "unreadable") return first;
    const { journal } = first;
    const shown = { id: journal.id, state: journal.state };
    const status = journalStatus(journal) ?? { state: "moving", step: STEP[journal.state as Phase], done: 0, total: 0 };
    return { kind: "pending", status, shown };
  }
  try {
    const now = inspectJournal(stateDir, port);
    if (now.kind !== "move") return now;
    return { kind: "move", journal: settleHeld(stateDir, port, now.journal, serving, coreTaken) };
  } finally { lock.release(); }
}

function settleHeld(stateDir: string, port: JournalKey, journal: MoveJournal, serving: RuntimeName, coreTaken: (core: string) => boolean): MoveJournal | null {
  if (journal.state === "done" && serving === "herdr") {
    renameSync(journalPath(stateDir, port), join(stateDir, asideName(port, journal.id)));
    return null;
  }
  if (journal.state === "committed" || journal.state === "switching") {
    journal.state = serving === "herdr-core" ? "done" : "interrupted";
    if (serving === "herdr") {
      journal.reason = journal.core !== undefined && coreTaken(journal.core) ? "core_taken" : "switch_not_started";
      journal.left = touched(journal);
    }
  } else if (journal.state !== "done" && journal.state !== "rolled_back" && journal.state !== "interrupted") {
    journal.left = touched(journal);
    journal.reason = "server_stopped";
    journal.state = "interrupted";
  } else {
    return journal;
  }
  writeHeldJournal(stateDir, port, journal);
  return journal;
}
