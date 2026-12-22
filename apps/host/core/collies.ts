import type { HerdrPane, SessionSnapshot, WorkspaceInfo } from "../../../packages/protocol/protocol.ts";

/** The processes in front of a terminal, and which of them a launch just made is. */
export interface Front { readonly pids: readonly number[]; readonly launched: number | null }

/** herdr never gives a terminal ID out again, as it does a pane ID. */
export interface CollieRow { readonly terminal: string; readonly pid: number }
interface Collie extends CollieRow { inFront: boolean }

const PROCESS_READS = 3;

type Roster = Pick<SessionSnapshot, "panes" | "workspaces">;

/** A repository with all its worktrees, else the one workspace. */
const projectOf = (workspace: Pick<WorkspaceInfo, "workspace_id" | "worktree">): string => workspace.worktree?.repo_key ?? workspace.workspace_id;

export class CollieExists extends Error {
  readonly code = "collie_exists";
  constructor() { super("This project already has a Collie. Refresh to see it."); }
}

/**
 * The agent of each project a person called as its Collie: the process it was started as, in the terminal it was started
 * in. A terminal and a process are all that is kept, and only here, so every device, a reload and a restarted server read
 * one answer. It is the Collie while herdr lists that process in front of that terminal: an agent that quit, or another one
 * started in its place, the same kind too, is none. Its project is where its tab is now, so a worktree made later, which
 * gives the workspace its repository, leaves it the Collie.
 */
export class CollieBook {
  private collies: Collie[];
  private readonly starting = new Set<string>();

  constructor(private readonly kept: { readonly rows: readonly CollieRow[]; save(rows: readonly CollieRow[]): void }, private readonly runtime: {
    roster(): Promise<Roster>;
    /** every snapshot waits for this one; undefined (it failed, or was late) leaves a Collie as it was */
    front(pane: HerdrPane): Promise<Front | undefined>;
  }) {
    this.collies = kept.rows.map((row) => ({ ...row, inFront: true }));
  }

  /** The snapshot with the panes of its Collies. The field is there with none too: it says that this server can call one. */
  readonly marked = async (snapshot: SessionSnapshot): Promise<SessionSnapshot> => ({ ...snapshot, collies: await this.panesOf(snapshot) });

  /**
   * Runs `launch` as the call of this workspace's Collie, unless its project has one or gets one now. The roster is read
   * once the project is taken: one read before could miss the Collie another device called while it was on its way.
   */
  async call<T extends { pane_id: string; agent_started: boolean }>(workspaceId: string, launch: () => Promise<T>): Promise<T> {
    const first = await this.runtime.roster();
    const project = projectIn(first, workspaceId);
    if (this.starting.has(project)) throw new CollieExists();
    this.starting.add(project);
    try {
      const earlier = [...this.collies];
      const roster = await this.runtime.roster();
      const live = await this.panesOf(roster);
      if (roster.panes.some((pane) => live.includes(pane.pane_id) && projectIn(roster, pane.workspace_id) === project)) throw new CollieExists();
      const result = await launch();
      if (result.agent_started) await this.keep(result.pane_id, earlier);
      return result;
    } finally {
      this.starting.delete(project);
    }
  }

  /** An agent whose process cannot be read is kept as none: bound later, another one in its terminal could be taken for it. */
  private async keep(paneId: string, earlier: readonly Collie[]): Promise<void> {
    for (let read = 0; read < PROCESS_READS; read += 1) {
      const roster = await this.runtime.roster().catch(() => null);
      const pane = roster?.panes.find((candidate) => candidate.pane_id === paneId);
      const pid = pane && (await this.runtime.front(pane))?.launched;
      if (!roster || !pane || pid == null) continue;
      const project = projectIn(roster, pane.workspace_id);
      const placeOf = new Map(roster.panes.map((candidate) => [candidate.terminal_id, projectIn(roster, candidate.workspace_id)]));
      this.collies = [
        // one that was called after `earlier` was listed may be missing from this roster and still be there
        ...this.collies.filter((collie) => placeOf.has(collie.terminal) ? placeOf.get(collie.terminal) !== project : !earlier.includes(collie)),
        { terminal: pane.terminal_id, pid, inFront: true },
      ];
      this.kept.save(this.collies.map(({ terminal, pid: process }) => ({ terminal, pid: process })));
      return;
    }
  }

  /** At most one of each project: where a tab was moved to a project that has its own, the one called last. */
  private async panesOf(roster: Roster): Promise<string[]> {
    if (this.collies.length === 0) return [];
    const byProject = new Map<string, string>();
    const rows = this.collies.flatMap((collie) => {
      const pane = roster.panes.find((candidate) => candidate.terminal_id === collie.terminal);
      return pane ? [{ collie, pane }] : [];
    });
    const live = await Promise.all(rows.map(({ collie, pane }) => this.inFront(collie, pane)));
    rows.forEach(({ pane }, index) => { if (live[index]) byProject.set(projectIn(roster, pane.workspace_id), pane.pane_id); });
    return [...byProject.values()];
  }

  private async inFront(collie: Collie, pane: HerdrPane): Promise<boolean> {
    const front = await this.runtime.front(pane);
    if (front) collie.inFront = front.pids.includes(collie.pid);
    return collie.inFront;
  }
}

function projectIn(roster: Roster, workspaceId: string): string {
  const workspace = roster.workspaces.find((candidate) => candidate.workspace_id === workspaceId);
  return workspace ? projectOf(workspace) : workspaceId;
}
