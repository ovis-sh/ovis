/**
 * Agents a restart of the PC, of herdr or of herdr-core stopped, as the host saw them run before it
 * (apps/host/core/stopped-sessions.ts), and the person's ask to start them again in their panes.
 *
 * GET  /api/sessions/stopped -> StoppedSessionsResponse
 * POST /api/sessions/stopped  StoppedSessionsRequest -> StoppedSessionsOutcome
 */
export const STOPPED_SESSIONS_PATH = "/api/sessions/stopped";

/** One agent the restart stopped, offered while its pane is still there with no agent in it. */
export interface StoppedSession {
  pane_id: string;
  /** the agent's kind, as the pane named it before the restart */
  agent: string;
  /** the folder the agent ran in, the one its pane's shell came back in */
  cwd: string;
  /**
   * true: the agent reopens the conversation it showed, which it told the host of itself until the restart (a plain
   * Claude's watched PID record). false: the agent starts fresh.
   */
  resumes: boolean;
  /** for an agent that starts fresh: the conversation it was last seen on, which Earlier sessions can resume */
  last_seen?: { id: string; title: string | null };
}

export interface StoppedSessionsResponse {
  /** the restart these sessions were stopped by, named back on a restore or dismiss; null when none was seen */
  restart: string | null;
  sessions: StoppedSession[];
  /**
   * A restart was found a moment ago: nothing is offered while herdr or herdr-core may still resume agents in their own
   * panes. Ask again after this long.
   */
  ready_in_ms?: number;
}

/** Restore the panes named (each only while it is still offered), or set them aside without starting anything. */
export interface StoppedSessionsRequest {
  restart: string;
  action: "restore" | "dismiss";
  pane_ids: string[];
}

/**
 * What a restore did to each pane asked for: `resumed` on its conversation, `started` fresh, `refused` before anything
 * was typed (it stays offered), or `unconfirmed`: the start's answer was lost, so the pane is not offered again. A
 * dismiss answers `dismissed` for each pane it set aside.
 */
export interface StoppedSessionResult {
  pane_id: string;
  outcome: "resumed" | "started" | "refused" | "unconfirmed" | "dismissed";
  error?: { code: string; message: string };
}

export interface StoppedSessionsOutcome {
  results: StoppedSessionResult[];
}
