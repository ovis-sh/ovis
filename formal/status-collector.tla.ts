/**
 * Formal TLA-ts model of the short gap between two of Herdr 1's status subscriptions
 * (`startStatusCollector` in `apps/host/herdr-host/collector.ts`).
 *
 * Imports and drives the production collector directly, with its real 500 ms debounce, 150 ms settle wait and
 * reconcile loop. The model is herdr (two streams, the snapshot call, the panes) and the clock. A pane opens beside the
 * agent's, so the status stream was closed and its successor asked for; the search begins there, with the agent last
 * told as working or as at rest (`unknown`, which is how Codex at rest reads).
 *
 * Verifies:
 * - `nothingWrongWasTold`: no change is told twice, out of order, under an address the agent left, or as a silent
 *   correction, and a moved pane is never reported ended;
 * - `atRestEveryPaneIsHeard`: once nothing is on its way, a live status subscription names exactly the panes there are;
 * - `atRestTheStatusWasTold`: once nothing is on its way, the last status told is the one the agent has, at its address.
 *
 * Bounds: 2 panes; `CHANGES` of these in any order: a status change (2 at most), the pane's move, its coming to the front.
 * A snapshot answers with any roster herdr held between the question and the answer.
 * Assumes: what herdr sent before a question was asked, or before a settle wait began, is read before that answer or
 * that wait's end; a timer never ends before an earlier one that is no longer; a focus sends no status event.
 * Left out: the start, a lost stream (`events_lost`), a snapshot that fails, a herdr that is replaced, exits, closes and
 * reused pane IDs (`verify-status-collector` covers opens, closes and lost streams), the 60 s backstop, `done`.
 *
 * Traceability: `apps/host/herdr-host/collector.ts`
 */
import { startStatusCollector, type CollectorHerdr } from "../apps/host/herdr-host/collector.ts";
import { HerdrLifetime } from "../apps/host/herdr-host/herdr-lifetime.ts";
import type { HerdrPane } from "../packages/protocol/protocol.ts";

type Status = "working" | "unknown";
type Frame = Record<string, unknown>;
interface Stream {
  readonly ids: readonly string[];
  readonly handlers: Parameters<CollectorHerdr["subscribe"]>[1];
  live: boolean;
  readonly frames: Frame[];
}
/** what a request or a wait outlasts: the frames already sent on each stream when it began */
interface Wait { lifecycle: number; status: number }

const CHANGES = 2;
const SETTLE_MS = 150;

const agent: { pane: "p1" | "p2"; status: Status; turn: number } = { pane: "p1", status: "working", turn: 0 };
let focused = false;
let changes = 0;

let lifecycle: Stream | null = null;
let status: (Stream & { readonly after: Wait }) | null = null;
/** `rosters`: what herdr held at any time since it was asked; the answer is one of them */
let asked: { readonly answer: (roster: { panes: HerdrPane[] }) => void; readonly after: Wait; readonly rosters: { panes: HerdrPane[] }[] } | null = null;
const timers: { readonly ms: number; readonly after: Wait; readonly run: () => void }[] = [];
let caughtUp = false;
let booted = false;

/** what the person was told last of the agent, and under which pane */
let told: { pane: string; status: string; turn: number } = { pane: "p1", status: "working", turn: 0 };
let wrong: string | null = null;

const roster = (): { panes: HerdrPane[] } => ({
  panes: [
    { pane_id: agent.pane, agent_status: agent.status, agent: `turn ${String(agent.turn)}` },
    { pane_id: "p3", agent_status: "idle", agent: null },
  ] as unknown as HerdrPane[],
});
const turnOf = (name: string | null | undefined): number => Number((name ?? "turn 0").slice(5));
const sentSoFar = (): Wait => ({ lifecycle: lifecycle?.frames.length ?? 0, status: status?.frames.length ?? 0 });
const over = (wait: Wait): boolean => wait.lifecycle === 0 && wait.status === 0;

const collector = startStatusCollector(
  {
    onStatus: (paneId, next, name) => {
      const turn = turnOf(name);
      if (!booted) { told = { pane: paneId, status: next, turn }; return; }
      if (paneId !== told.pane) wrong ??= `told ${paneId} of the agent in ${told.pane}`;
      if (turn <= told.turn) wrong ??= `turn ${String(turn)} told after turn ${String(told.turn)}`;
      told = { pane: paneId, status: next, turn };
    },
    onBaseline: () => {},
    onResync: () => { wrong ??= "a change was corrected without telling it, though no connection was lost"; },
    onPaneEnded: () => { wrong ??= "a pane that moved was reported ended"; },
    onPaneMoved: (from, to, next) => {
      if (from !== told.pane) wrong ??= `${from} moved, but the agent was in ${told.pane}`;
      told = { pane: to, status: next === "working" ? next : told.status, turn: told.turn };
    },
    onFocus: () => {},
    onStructureChange: () => {},
    herdrLive: { boundary: new HerdrLifetime(() => "herdr", () => "epoch"), identity: () => "herdr", onChange: () => {} },
  },
  {
    subscribe: (subscriptions, handlers) => {
      const ids = subscriptions.flatMap((one) => ("pane_id" in one && typeof one.pane_id === "string" ? [one.pane_id] : []));
      const stream = { ids, handlers, live: false, frames: [], after: sentSoFar() };
      if (ids.length === 0) lifecycle = stream;
      else { stream.after.status = 0; status = stream; }
      if (ids.includes("p3")) { booted = true; gapOpens.resolve(); }
      else if (!booted) queueMicrotask(() => { stream.live = true; handlers.onStarted?.(); });
      return { close: () => {
        if (status !== stream) return;
        status = null;
        if (asked !== null) asked.after.status = 0;
        for (const timer of timers) timer.after.status = 0;
      } };
    },
    snapshot: () => {
      if (!booted) return Promise.resolve({ panes: roster().panes.slice(0, caughtUp ? 2 : 1) });
      return new Promise((answer) => { asked = { answer, after: sentSoFar(), rosters: [roster()] }; });
    },
    clock: {
      now: () => 0,
      after: (ms, run) => {
        if (!booted) { queueMicrotask(run); return () => {}; }
        const timer = { ms, run, after: ms === SETTLE_MS ? sentSoFar() : { lifecycle: 0, status: 0 } };
        timers.push(timer);
        return () => { if (timers.includes(timer)) timers.splice(timers.indexOf(timer), 1); };
      },
      every: () => () => {},
    },
  },
);

const gapOpens = Promise.withResolvers<void>();
/** p3 opens beside the agent's pane, last told as `as`: the status stream is closed for it and its successor asked for. The rest begins there. */
export const anotherPaneOpens = async (as: Status): Promise<void> => {
  if (booted) return;
  await collector.ready;
  agent.status = as;
  if (as !== told.status) sendStatus();
  while (status!.frames.length > 0) status!.handlers.onEvent(status!.frames.shift() as never);
  caughtUp = true;
  lifecycle!.handlers.onEvent({ event: "pane_created", data: { type: "pane_created", pane: { pane_id: "p3", agent_status: "idle" } } });
  await gapOpens.promise;
};

/** Something happens in herdr, while the bound allows it. A snapshot asked for before can show the panes as they are then. */
const happens = (allowed: boolean, change: () => void): void => {
  if (!booted || !allowed || changes >= CHANGES) return;
  changes += 1;
  change();
  asked?.rosters.push(roster());
};

const sendStatus = (): void => {
  if (status?.live && status.ids.includes(agent.pane)) status.frames.push({ event: "pane.agent_status_changed", data: { pane_id: agent.pane, agent_status: agent.status, agent: `turn ${String(agent.turn)}` } });
};

export const agentTurns = (): void => {
  happens(agent.turn < 2, () => {
    agent.turn += 1;
    agent.status = agent.status === "working" ? "unknown" : "working";
    sendStatus();
  });
};

export const paneMoves = (): void => {
  happens(agent.pane === "p1", () => {
    agent.pane = "p2";
    lifecycle!.frames.push({ event: "pane_moved", data: { type: "pane_moved", previous_pane_id: "p1", pane: { pane_id: "p2", agent_status: agent.status, agent: `turn ${String(agent.turn)}` } } });
  });
};

/** herdr sends no status event with it: Codex at rest reads `unknown`, in front or not (measured, herdr 0.9.5) */
export const paneComesToTheFront = (): void => {
  happens(!focused, () => {
    focused = true;
    lifecycle!.frames.push({ event: "pane_focused", data: { type: "pane_focused", pane_id: agent.pane } });
  });
};

export const frameArrives = (on: "lifecycle" | "status"): void => {
  const stream = on === "lifecycle" ? lifecycle : status;
  const frame = stream?.frames.shift();
  if (!stream || !frame) return;
  for (const wait of [status?.after, asked?.after, ...timers.map((timer) => timer.after)]) if (wait && wait[on] > 0) wait[on] -= 1;
  stream.handlers.onEvent(frame as never);
};

export const herdrAnswersSubscribe = (): void => {
  const stream = status;
  if (!booted || stream === null || stream.live || !over(stream.after)) return;
  if (stream.ids.every((id) => id === agent.pane || id === "p3")) {
    stream.live = true;
    stream.handlers.onStarted?.();
    return;
  }
  stream.handlers.onError?.(Object.assign(new Error("no such pane"), { name: "HerdrError", code: "pane_not_found" }));
  stream.handlers.onClose?.();
};

export const snapshotArrives = (as: 0 | 1 | 2 | 3): void => {
  const read = asked?.rosters[as];
  if (asked === null || read === undefined || !over(asked.after)) return;
  const { answer } = asked;
  asked = null;
  answer(read);
};

/** A timer ends: any, except that one never ends before a timer that started earlier and is no longer. */
export const timerEnds = (at: 0 | 1): void => {
  const timer = timers[at];
  if (timer === undefined || !over(timer.after) || timers.some((other, before) => before < at && other.ms <= timer.ms)) return;
  timers.splice(at, 1);
  timer.run();
};

const atRest = (): boolean => booted && timers.length === 0 && asked === null && lifecycle!.frames.length === 0
  && (status === null || (status.live && status.frames.length === 0));

export const nothingWrongWasTold = (): boolean => wrong === null;
export const atRestEveryPaneIsHeard = (): boolean => !atRest() || (status !== null && status.ids.includes(agent.pane) && status.ids.length === 2);
export const atRestTheStatusWasTold = (): boolean => !atRest() || (told.status === agent.status && told.pane === agent.pane);
