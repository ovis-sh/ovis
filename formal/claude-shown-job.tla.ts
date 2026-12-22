/**
 * Formal TLA-ts model of a Chat send while Claude Code moves the conversation to a background job
 * (`apps/host/agents/claude/claude-shown-job.ts`, used by `claudeForegroundSession`).
 *
 * Imports and drives the production `shownJob`, which reads Claude's files to tell what the pane shows. Every file is
 * read at a moment of its own and the write is one more, so between any two of them the person at the terminal can leave
 * the conversation for the list of agents, open the job or another one and leave again, a second terminal can open and
 * leave a job, and a worker's late flag can follow.
 *
 * Verifies `onlyTheOneItWasWrittenFor`: a write lands only while the pane shows the conversation the message was written
 * for: the old one before the move, the job after it.
 *
 * Bounds: 1 write, which stands for the paste as for the Enter, since each asks anew; 2 jobs; 1 other terminal. Comings and
 * goings, and requests to try a refused write again, are not bounded. The other job's worker may still be starting, with
 * no record yet, for as long as it likes.
 * Assumes, as measured on 2.1.345 and 2.1.354: a terminal's journal comes and goes as it opens and leaves a job, a worker's
 * flag is right within ATTACH_SETTLE_MS (13 ms measured), a worker's first record is not flagged `unwatched`, and the PID
 * record names the job as the conversation moves.
 * The comparison `claudeWriteTarget` makes before a write, and its guard at the write itself, are written out here;
 * `claude-selection.test.ts` runs the real ones, with the queue that uses them. What becomes of a refused message, which is
 * neither lost nor sent twice, is `pending-turn-gate.tla.ts`'s.
 * Left out: the moment between that guard and the bytes, as for `/resume`; the proof that the conversation went on in this
 * job (`claudeMovedSession`); /clear inside it; that a job shown alone is found, which the tests check; and a terminal of a
 * Claude Code that keeps no journal while the other job is still starting, the one case no file tells.
 *
 * Traceability: `apps/host/agents/claude/claude-shown-job.ts`, `apps/host/agents/claude/claude-sessions.ts`
 * (`claudeForegroundSession`), `apps/host/agents/claude/claude-selection.ts` (`claudeWriteTarget`)
 */
import { ATTACH_SETTLE_MS, type AttachedTerminals, type JobWorker, shownJob } from "../apps/host/agents/claude/claude-shown-job.ts";

type Job = "job" | "other";
const NOW = ATTACH_SETTLE_MS;

/** what the pane shows, and the second terminal; `older`: it shows the job too, in a Claude Code that keeps no journal */
let pane: "old" | "list" | Job = "old";
let second: "none" | "older" | Job = "none";
let otherStarting = false;
/** no terminal came or left for a second */
let quiet = true;
/** each worker's flag as its record has it: the truth, or what it was before */
let jobWatched = false;
let otherWatched = false;
/** the files the send under way has read, which its write is guarded by */
type Seen = "not read" | "same" | "changed";
let journals: Seen = "not read";
let jobRecord: Seen = "not read";

/** the conversation the message was written for */
let written: "old" | "job" | "not yet" = "not yet";
let state: "waiting" | "sending" | "sent" = "waiting";
let violation: string | null = null;
/** the next read, or the write, of the send under way, for `goOn` to let happen */
let next: (() => void) | null = null;

const step = (): Promise<void> => new Promise((resolve) => { next = resolve; });
const showsJob = (): boolean => pane === "job" || second === "job" || second === "older";
const showsOther = (): boolean => pane === "other" || second === "other";
/** the message was written, or the conversation it was for has gone for good: nothing that follows tells more */
const over = (): boolean => written === "not yet" || state === "sent" || (written === "old" && pane !== "old" && state === "waiting");

async function terminals(): Promise<AttachedTerminals> {
  await step();
  journals = "same";
  return {
    own: pane === "job" || pane === "other", others: second === "job" || second === "other" ? 1 : 0,
    changed: quiet ? 0 : NOW, unchanged: () => journals === "same",
  };
}

/** Each record is read by itself: what the first says may be over once the second is read. */
async function workers(): Promise<JobWorker[]> {
  const worker = (job: Job, watched: boolean, unchanged: () => boolean): JobWorker => ({ job, sessionId: job, waitingFor: null, unwatched: !watched, unchanged });
  await step();
  jobRecord = "same";
  const mine = worker("job", jobWatched, () => jobRecord === "same");
  await step();
  return otherStarting ? [mine] : [mine, worker("other", otherWatched, () => true)];
}

/**
 * `claudeWriteTarget`: the session is read again before each write (`claudeForegroundSession`: the PID record names the old
 * conversation until it moved, and its job from then on), and the files it was read from are looked at in the write.
 */
async function admitted(): Promise<boolean> {
  if (pane === "old") {
    await step();
    return written === "old" && pane === "old";
  }
  const shown = await shownJob("job", { terminals, workers }, () => NOW);
  if (shown.shows !== "job" || written !== "job") return false;
  await step();
  return shown.unchanged();
}

export const write = (conversation: "old" | "job"): void => { if (written === "not yet") written = conversation; };

/** The queue's own turn, or the person's Send now after a refusal. */
export const send = (): void => {
  if (over() || state !== "waiting") return;
  state = "sending";
  void admitted().then((may) => {
    state = may ? "sent" : "waiting";
    journals = jobRecord = "not read";
    if (may && pane !== written) violation = `wrote into ${pane}, not ${written}`;
  });
};

export const goOn = (): void => {
  const go = next;
  next = null;
  go?.();
};

function terminalChanged(): void {
  quiet = false;
  if (journals === "same") journals = "changed";
}

export const moveToJob = (): void => { if (!over() && pane === "old") pane = "list"; };
export const open = (job: Job, starting: boolean): void => {
  if (over() || pane !== "list" || (starting && (job === "job" || second === "other" || second === "older"))) return;
  pane = job;
  if (job === "other") { otherStarting = starting; otherWatched = otherWatched && !starting; }
  terminalChanged();
};
export const leave = (): void => { if (!over() && (pane === "job" || pane === "other")) { pane = "list"; terminalChanged(); } };
export const secondOpens = (as: "older" | Job): void => {
  if (over() || pane === "old" || second !== "none" || (otherStarting && as !== "job")) return;
  second = as;
  if (as !== "older") terminalChanged();
};
export const secondLeaves = (): void => {
  if (over() || second === "none") return;
  if (second !== "older") terminalChanged();
  second = "none";
};
/** Its first record carries no flag, and so reads as watched. */
export const workerStarted = (): void => { if (!over() && otherStarting) { otherStarting = false; otherWatched = true; } };
export const flagFollows = (job: Job): void => {
  if (over()) return;
  if (job === "other") { if (!otherStarting) otherWatched = showsOther(); }
  else if (jobWatched !== showsJob()) { jobWatched = showsJob(); if (jobRecord === "same") jobRecord = "changed"; }
};
/** A second passes with no terminal coming or leaving, by which every flag is right. */
export const secondPasses = (): void => { if (!over() && jobWatched === showsJob() && (otherStarting || otherWatched === showsOther())) quiet = true; };

export const onlyTheOneItWasWrittenFor = (): boolean => violation === null;
