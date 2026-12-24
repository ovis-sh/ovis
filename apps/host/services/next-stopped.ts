import { agentNamed } from "../../../next/agents/index.ts";
import type { Host } from "../../../next/server/index.ts";
import type { Runtime } from "../../../next/server/runtime.ts";
import type { StoppedSessionsOutcome, StoppedSessionsResponse } from "../../../packages/protocol/stopped-sessions.ts";

type Answers = (restart: string, panes: readonly string[]) => Promise<StoppedSessionsOutcome>;

const RESULTS = { started: "started", dismissed: "left", refused: "refused", unconfirmed: "unsure" } as const;

/** What a restart of the runtime stopped, for the new client (next/): from the one record both clients offer from. */
export const nextStopped = (service: { offers(): StoppedSessionsResponse; restore: Answers; dismiss: Answers }): NonNullable<Host["stopped"]> => ({
  offers() {
    const { restart, sessions } = service.offers();
    return restart === null ? undefined : { restart, panes: sessions.map(({ pane_id, agent, last_seen_at }) => ({ pane: pane_id, agent: agentNamed(agent), at: last_seen_at })) };
  },
  async again({ restart, do: what, panes }) {
    const { results } = await (what === "start" ? service.restore(restart, panes) : service.dismiss(restart, panes));
    return { panes: results.map(({ pane_id, outcome, error }) => ({ pane: pane_id, result: RESULTS[outcome], ...error && { why: error.message } })) };
  },
});

/** The same where the panes are told by other ids than the runtime has: one that went to another workspace. */
export const stoppedAs = (stopped: NonNullable<Host["stopped"]>, runtime: Pick<Runtime, "own" | "told">): NonNullable<Host["stopped"]> => ({
  offers() {
    const all = stopped.offers();
    return all && { ...all, panes: all.panes.flatMap((one) => { const pane = runtime.told ? runtime.told(one.pane) : one.pane; return pane === undefined ? [] : [{ ...one, pane }]; }) };
  },
  async again(asked) {
    const ids = new Map(asked.panes.map((pane) => [runtime.own?.(pane) ?? pane, pane])), done = await stopped.again({ ...asked, panes: [...ids.keys()] });
    return { panes: done.panes.map((one) => ({ ...one, pane: ids.get(one.pane) ?? one.pane })) };
  },
});
