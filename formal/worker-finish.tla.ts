/**
 * Formal TLA-ts model of `WorkerFinishes` (`apps/host/core/worker-finish.ts`).
 *
 * Imports and drives the production class: an agent gives two others a task each, and every order in which the turns
 * begin and end, a report comes, the book ends the task, somebody types and the agent that gave the tasks rests, goes on
 * or is gone is walked. A finish of a worker is up for telling until the worker goes on; whoever tells it asks
 * `alertOf` at any time after it (`alertLooks`), as a push does after its wait and a page at once.
 *
 * Verifies:
 * - `onlyWhatTheOtherHasIsHushed`: a finish nobody is told of has its report in, is of the task's own turn, is no
 *   person's, and the agent that gave the task is there.
 * - `noneIsToldTwice`: a worker's finish is not alerted while the agent that gave the task works on with its report, and
 *   that agent speaks for its workers only while it has a report no finish of its own has spoken for.
 * - `everyFinishIsHeardOf`: once all rest and nothing is waited for, something called the person since the report of each
 *   hushed finish: the agent that gave the task, which finished and spoke for it (as after a long turn), or, where that
 *   one stopped to wait for a second worker and that brought no report, the finish of the second worker.
 * - `waitsEnd`: each finish that waits for that agent has its one timer, and nothing else has.
 *
 * Bounds: 2 workers with 1 task and 1 turn each, or 1 worker with 2 turns that somebody types into once; the agent that
 * gave the tasks goes on once. With `--full` it goes on twice, and the first worker also asks. Left out: a second task of
 * a worker, panes that move, workers that give tasks themselves, a runtime that is replaced, and alerts of questions and
 * errors, which do not ask (each has a test: worker-finish.test.ts, worker-finish-alerts.test.ts); and a task that ends before
 * its worker began: where the agent that gave it had stopped to wait for it, nothing rings for the ones it heard of before.
 *
 * `formal/alert-run.tla.ts` stays as it is: a finish that waits for that agent is an alert held as under a window in use,
 * and `AlertRun` asks its `send` again at each look either way.
 *
 * Traceability: `apps/host/core/worker-finish.ts`, `apps/host/core/delegations.ts`, `apps/host/services/notify/push.ts`
 */
import { WorkerFinishes } from "../apps/host/core/worker-finish.ts";
import type { DelegationState } from "../packages/protocol/delegation.ts";
import { FULL } from "./bounds.ts";

const LEAD = "lead";
const PANES = ["one", "two"] as const;
type At = 0 | 1;

let lead: "works" | "rests" | "gone" = "works";
let leadTurns = 0;

interface Worker {
  status: "rests" | "works" | "asks";
  turns: number;
  task: "none" | "open" | "ended";
  reported: boolean;
  /** somebody typed into it, once; the turn at hand, or the last one, is then theirs, or the next one if it rested after its task */
  typed: boolean;
  persons: boolean;
  nextIsPersons: boolean;
  /** the turn at hand, or the last one, is not the task's */
  later: boolean;
  /** its finish is up for telling */
  due: boolean;
  /** nobody was told of its finish, and nothing has spoken for it since its report */
  owed: boolean;
  /** since its report a worker was alerted; or the agent that gave the task finished and spoke for it */
  called: boolean;
  spoken: boolean;
  /** that agent did not go back to work in time */
  late: boolean;
}
const fresh = (): Worker => ({ status: "rests", turns: 0, task: "none", reported: false, typed: false, persons: false, nextIsPersons: false, later: false, due: false, owed: false, called: false, spoken: false, late: false });
const workers: [Worker, Worker] = [fresh(), fresh()];

let timers: { readonly run: () => void }[] = [];
let violation: string | null = null;
let told: string | null = null;

const finishes = new WorkerFinishes({
  atWork: () => lead === "works",
  changed: () => {},
  after: (_ms, run) => {
    const timer = { run };
    timers.push(timer);
    return () => { timers = timers.filter((other) => other !== timer); };
  },
});

function book(at: At, state: DelegationState): void {
  finishes.tasks([{ id: PANES[at], task_id: PANES[at], from: LEAD, from_agent: "claude", to: PANES[at], to_agent: "claude", summary: "", state, created_at: 0, updated_at: 0 }]);
}

/** Either a second worker, or a first one that somebody types into or that goes on after its task's turn: not both at once. */
const alone = (): boolean => workers[1].task === "none";
const plain = (): boolean => workers[0].turns < 2 && !workers[0].typed;

export const givesATask = (at: At): void => {
  const worker = workers[at];
  if (lead !== "works" || worker.task !== "none" || (at === 1 && !plain())) return;
  worker.task = "open";
  book(at, "accepted");
};

export const workerWorks = (at: At): void => {
  const worker = workers[at];
  if (worker.task === "none" || worker.status !== "rests" || worker.turns >= (at === 0 && (worker.turns === 0 || alone()) ? 2 : 1)) return;
  worker.turns += 1;
  worker.status = "works";
  worker.due = false;
  worker.later = worker.task === "ended";
  worker.persons ||= worker.nextIsPersons;
  finishes.status(PANES[at], "working");
};

export const workerAsks = (at: At): void => {
  const worker = workers[at];
  if (!FULL || at === 1 || worker.status !== "works") return;
  worker.status = "asks";
  finishes.status(PANES[at], "blocked");
};

/** An answer goes in while the pane asks; then it works on. */
export const isAnswered = (at: At): void => {
  const worker = workers[at];
  if (worker.status !== "asks") return;
  finishes.typed(PANES[at]);
  worker.status = "works";
  finishes.status(PANES[at], "working");
};

export const somebodyTypes = (at: At): void => {
  const worker = workers[at];
  if (at === 1 || worker.task === "none" || worker.status === "asks" || worker.typed || !alone()) return;
  worker.typed = true;
  if (worker.task === "ended" && worker.status === "rests") worker.nextIsPersons = true;
  else worker.persons = true;
  finishes.typed(PANES[at]);
};

/** The report comes amid a turn: the task's, or a later one nobody asked for. */
export const reports = (at: At): void => {
  const worker = workers[at];
  if (worker.status !== "works" || worker.reported) return;
  worker.reported = true;
  worker.later = false;
  finishes.reported(PANES[at]);
};

/** Codex's task ends by its receipt, before the pane rests or after; that of others as the pane rests. */
export const taskEnds = (at: At): void => {
  const worker = workers[at];
  if (worker.task !== "open" || worker.turns === 0) return;
  worker.task = "ended";
  book(at, "done");
};

export const workerRests = (at: At): void => {
  const worker = workers[at];
  if (worker.status !== "works") return;
  worker.status = "rests";
  worker.due = true;
  finishes.status(PANES[at], "done");
};

export const leadGoesOn = (): void => {
  if (lead !== "rests" || leadTurns >= (FULL ? 2 : 1)) return;
  leadTurns += 1;
  lead = "works";
  finishes.status(LEAD, "working");
};

export const leadRests = (): void => {
  if (lead !== "works") return;
  lead = "rests";
  finishes.status(LEAD, "done");
  if (finishes.alertOf(LEAD) !== "long") return;
  if (workers.every((worker) => !worker.reported || worker.spoken)) told ??= "speaks for its workers though nothing is new";
  for (const worker of workers) if (worker.reported) { worker.spoken = true; worker.owed = false; }
};

export const leadIsGone = (): void => {
  if (lead === "gone") return;
  lead = "gone";
  finishes.left(LEAD);
  // whoever closed it, or its own alert, says so
  for (const worker of workers) worker.owed = false;
};

export const nobodyCameBack = (): void => {
  if (timers.length === 0) return;
  if (lead !== "works") for (const worker of workers) if (worker.reported && worker.status === "rests") worker.late = true;
  const due = timers;
  timers = [];
  for (const { run } of due) run();
};

export const alertLooks = (at: At): void => {
  const worker = workers[at];
  if (!worker.due) return;
  const word = finishes.alertOf(PANES[at]);
  if (word === "held") return;
  worker.due = false;
  if (word === "told") {
    if (!worker.reported) violation ??= "hushed without a report";
    if (worker.persons) violation ??= "hushed though it is a person's";
    if (worker.later) violation ??= "hushed though it is of a later turn";
    if (lead === "gone") violation ??= "hushed though nobody goes on with it";
    if (!worker.spoken && !worker.called) worker.owed = true;
    return;
  }
  if (worker.reported && !worker.later && !worker.persons && !worker.late && lead === "works") told ??= "told though the other goes on with it";
  for (const other of workers) if (other.reported) { other.called = true; other.owed = false; }
};

const over = (): boolean => lead !== "works" && timers.length === 0 && workers.every((worker) => worker.status === "rests" && !worker.due && worker.task !== "open");

export const onlyWhatTheOtherHasIsHushed = (): boolean => violation === null;
export const noneIsToldTwice = (): boolean => told === null;
export const everyFinishIsHeardOf = (): boolean => !over() || workers.every((worker) => !worker.owed);
export const waitsEnd = (): boolean => timers.length === workers.filter((worker, at) => worker.status === "rests" && finishes.alertOf(PANES[at as At]) === "held").length;
