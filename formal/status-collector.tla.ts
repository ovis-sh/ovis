/**
 * Formal TLA-ts model of the short gap between two of Herdr 1's status subscriptions
 * (`startStatusCollector` in `apps/host/herdr-host/collector.ts`).
 *
 * Imports and drives the production collector directly, with its real 500 ms debounce, 150 ms settle wait and
 * reconcile loop. The model is herdr (two streams, the snapshot call, the panes) and the clock. A pane opens beside the
 * agent's, so the status stream was closed and its successor asked for; the search begins there, with the agent last
 * told as working or as at rest. Codex at rest always reads `unknown`; Claude reads `done` until its pane comes to the
 * front, then `idle`, and one that finishes in front reads `idle` at once.
 *
 * Verifies:
 * - `nothingWrongWasTold`: no change is told twice, out of order, under an address the agent left, or as a silent
 *   correction, a moved pane is never reported ended, and a finish is told as seen only when it had been told as `done`,
 *   the person came to it after that, and it is still the same conversation's;
 * - `atRestEveryPaneIsHeard`: once nothing is on its way, a live status subscription names exactly the panes there are;
 * - `atRestTheStatusWasTold`: once nothing is on its way, the last status told is the one the agent has, at its address;
 * - `atRestAFinishSeenAfterItWasToldIsNotMarked`: once nothing is on its way, a finish the person came to after it was
 *   told is not `done`;
 * - `atRestEveryFinishWasDone`: once nothing is on its way, the last finish was told as `done`, whoever came when, unless
 *   its turn began in the same gap: then all that is read of it is one rest after another.
 *
 * One spare alert is meant: when the turn ends and the person comes in the same gap, nothing Ovis reads says which was
 * first, so the finish is told and stays `done` even if they came after it. They may also have come before it and gone on
 * to a phone or a browser, which herdr says nothing of, and a missed finish costs more.
 *
 * Bounds: 2 panes; `CHANGES` of these in any order: a status change (2 at most), the pane's move, the person coming to
 * it, another agent taking the pane over (its turn, if one went on, is then over).
 * A snapshot answers with any roster herdr held between the question and the answer.
 * Assumes: what herdr sent before a question was asked, or before a settle wait began, is read before that answer or
 * that wait's end; a timer never ends before an earlier one that is no longer.
 * What `status.ts` makes of the collector's words (`done` or not) is written out here, as `CompletionTracker` and
 * `onFocus` do it; `apps/host/core/status.test.ts` runs the real ones.
 * Left out: the start, a lost stream (`events_lost`), a snapshot that fails, a herdr that is replaced, exits, closes and
 * reused pane IDs (`verify-status-collector` covers opens, closes and lost streams), the 60 s backstop.
 *
 * Traceability: `apps/host/herdr-host/collector.ts`
 */
import { startStatusCollector, type CollectorHerdr } from "../apps/host/herdr-host/collector.ts";
import { HerdrLifetime } from "../apps/host/herdr-host/herdr-lifetime.ts";
import type { HerdrPane } from "../packages/protocol/protocol.ts";

type Status = "working" | "unknown" | "done" | "idle";
type Start = "codex working" | "codex unknown" | "claude working" | "claude done";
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

const agent: { kind: "codex" | "claude"; conversation: "a" | "b"; pane: "p1" | "p2"; status: Status; turn: number } = { kind: "codex", conversation: "a", pane: "p1", status: "working", turn: 0 };
let focused = false;
/** whether the agent there ended a turn and began none since, and whether the person came once that had been told */
let finished = false;
let cameToTold = false;
let changes = 0;

let lifecycle: Stream | null = null;
let status: (Stream & { readonly after: Wait }) | null = null;
/** `seen`: whether the person had come to the finish told last, and its agent was still there */
interface Roster { panes: HerdrPane[]; readonly seen: boolean }
/** `rosters`: what herdr held at any time since it was asked; the answer is one of them */
let asked: { readonly answer: (roster: Roster) => void; readonly after: Wait; readonly rosters: Roster[] } | null = null;
let answeredSeen = false;
const timers: { readonly ms: number; readonly after: Wait; readonly run: () => void }[] = [];
let caughtUp = false;
let booted = false;

/** what the person was told last of the agent, and under which pane */
let told: { pane: string; status: string; turn: number } = { pane: "p1", status: "working", turn: 0 };
/** `done` as status.ts shows it: herdr's own, or a rest after work that it takes for a finish */
let marked: "herdr" | "ovis" | null = null;
let doneTurn = 0;
let wrong: string | null = null;

const busy = (status: string): boolean => status === "working";
const roster = (): Roster => ({
  panes: [
    {
      pane_id: agent.pane, terminal_id: "t1", agent_status: agent.status, agent: agent.kind, core_status_time: turnTime(),
      agent_session: { agent: agent.kind, kind: "id", source: "hook", value: agent.conversation },
    },
    { pane_id: "p3", terminal_id: "t3", agent_status: "idle", agent: null },
  ] as unknown as HerdrPane[],
  seen: cameToTold,
});
/** herdr 1 gives no time with a status: it carries the number of the turn here, for the rules alone */
const turnTime = (): { state: string; status_ms: number } => ({ state: busy(agent.status) ? "working" : "idle", status_ms: agent.turn });
const sentSoFar = (): Wait => ({ lifecycle: lifecycle?.frames.length ?? 0, status: status?.frames.length ?? 0 });
const over = (wait: Wait): boolean => wait.lifecycle === 0 && wait.status === 0;

const collector = startStatusCollector(
  {
    onStatus: (paneId, next, _agent, replay, time) => {
      const turn = time?.status_ms ?? 0;
      const finish = busy(replay?.before ?? told.status) && !busy(next);
      if (booted) {
        if (paneId !== told.pane) wrong ??= `told ${paneId} of the agent in ${told.pane}`;
        // herdr says `idle` of the same turn once the person came to its finish
        if (turn < told.turn || (turn === told.turn && next !== "idle")) wrong ??= `turn ${String(turn)} told after turn ${String(told.turn)}`;
        if (replay?.seen && !(told.status === "done" && turn === told.turn && answeredSeen)) wrong ??= "a finish was told as seen, but herdr had not said so of this one";
      }
      told = { pane: paneId, status: next, turn };
      if (busy(next)) marked = null;
      else if (next === "done") marked = "herdr";
      else if (finish) marked = "ovis";
      else if (marked === "herdr") marked = null;
      if (marked !== null) doneTurn = turn;
    },
    onBaseline: () => {},
    onResync: () => { wrong ??= "a change was corrected without telling it, though no connection was lost"; },
    onPaneEnded: () => { wrong ??= "a pane that moved was reported ended"; },
    onPaneMoved: (from, to, next) => {
      if (from !== told.pane) wrong ??= `${from} moved, but the agent was in ${told.pane}`;
      told = { pane: to, status: next === "working" ? next : told.status, turn: told.turn };
    },
    onFocus: (paneId) => { if (paneId === told.pane && marked === "ovis") marked = null; },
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
/** p3 opens beside the agent's pane, last told as `as` says: the status stream is closed for it and its successor asked for. The rest begins there. */
export const anotherPaneOpens = async (as: Start): Promise<void> => {
  if (booted) return;
  await collector.ready;
  const [kind, last] = as.split(" ") as ["codex" | "claude", Status];
  agent.kind = kind;
  agent.status = last;
  if (last !== told.status) sendStatus();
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
  if (status?.live && status.ids.includes(agent.pane)) status.frames.push({ event: "pane.agent_status_changed", data: { pane_id: agent.pane, agent_status: agent.status, agent: agent.kind, core_status_time: turnTime() } });
};

const atRestAs = (): Status => (agent.kind === "codex" ? "unknown" : focused ? "idle" : "done");

export const agentTurns = (): void => {
  happens(agent.turn < 2, () => {
    agent.turn += 1;
    finished = busy(agent.status);
    agent.status = finished ? atRestAs() : "working";
    cameToTold = false;
    sendStatus();
  });
};

export const paneMoves = (): void => {
  happens(agent.pane === "p1", () => {
    agent.pane = "p2";
    lifecycle!.frames.push({ event: "pane_moved", data: { type: "pane_moved", previous_pane_id: "p1", pane: { pane_id: "p2", agent_status: agent.status, agent: agent.kind } } });
  });
};

/** Another of its kind, in the same terminal: at the end of a turn of its own if the first was at work, else with none yet. */
export const anotherAgentTakesOver = (): void => {
  happens(agent.conversation === "a", () => {
    const was = agent.status;
    agent.conversation = "b";
    finished = busy(was);
    if (finished) agent.turn += 1;
    agent.status = finished ? atRestAs() : agent.kind === "codex" ? "unknown" : "idle";
    cameToTold = false;
    if (agent.status !== was) sendStatus();
  });
};

/**
 * herdr reads a `done` that was come to as `idle`, and says so in an event; Codex at rest reads `unknown` either way
 * (measured, herdr 0.9.5). That the person goes on to a phone or a browser is nothing herdr says.
 */
export const personComes = (): void => {
  happens(!focused, () => {
    focused = true;
    cameToTold = !busy(told.status) && told.turn === agent.turn && (finished || agent.conversation === "a");
    if (agent.status === "done") { agent.status = "idle"; sendStatus(); }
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
  answeredSeen = read.seen;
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
export const atRestTheStatusWasTold = (): boolean => !atRest() || (busy(told.status) === busy(agent.status) && told.pane === agent.pane);
export const atRestAFinishSeenAfterItWasToldIsNotMarked = (): boolean => !atRest() || !cameToTold || marked === null;
export const atRestEveryFinishWasDone = (): boolean => !atRest() || !finished || doneTurn === agent.turn || told.turn < agent.turn - 1;
