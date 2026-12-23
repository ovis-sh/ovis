/**
 * Formal TLA-ts model of herdr's late status events at the queue's turn gate (`apps/host/panes/pending-input.ts`), order B
 * of #4118. A snapshot can answer ahead of status events herdr sent before it, so the events of one turn may come after
 * the Enter that started the next. Drives the production `PendingInputs` with what `readTurnAgain` in
 * `apps/host/core/turn-looks.ts` does: herdr is asked again as an Enter is committed and, once its send is over, for each
 * event that may have shown its turn, one look at a time, and its answer comes any time later. A send reads the pane, commits
 * its Enter, and has it at the terminal and is over in steps of their own, as each runtime takes time to write a key, and herdr
 * may read the turn before late: that it runs up to the first commit, and that it is over up to that Enter. Verifies:
 * - `queueWaitsForTurnEvidence`: once an Enter is at the terminal the queue sends no message until herdr itself has since
 *   read the agent at work and then at rest, or the start timeout gave the messages back.
 * - `queueGoesOn`: once herdr has read that and everything it sent has come, the next message is offered, also after a turn
 *   too short for any look at work. Only where no reading at all counted between the Enter and the end of its turn can
 *   nothing tell that turn from the one before: the start timeout then gives the messages back. A Send now that may have
 *   joined the turn before waits for the start timeout too, and then the next message is offered: the queue reads the pane
 *   before it types that one (`apps/host/core/pending-dispatch.ts`), and puts it off behind a turn at work.
 *
 * Bounds: one pane, three messages, two Enters, the first of them the queue's or a Send now, 3 changes herdr reads after an
 * Enter, 1 event of work that is lost, 1 status Ovis reads itself, 1 start timeout an Enter, within which herdr reads a turn
 * that Enter starts. Left out: an agent that asks or leaves, a Codex restart, a herdr that counts no turns (the
 * `verify-turn-gate` explorer has them), and, as in its README's `limit-slow-enter`, an agent that works between a commit and
 * its Enter, and a status Ovis reads itself in between.
 */
import { PendingInputs, PENDING_START_TIMEOUT_MS } from "../apps/host/panes/pending-input.ts";

const PANE = "p";
let clockMs = 1_000;
let nextId = 1;
let enters = 0;
let changes = 0;
let ownReads = 0;
let expired = false;
// herdr's side: what it reads, how many turns it has counted, and the events it sent that have not come yet
let reads: "working" | "idle" = "idle";
let turns = 0;
let onTheirWay: ("working" | "idle")[] = [];
let eventLost = false;
/** what herdr has read of the turn before the first Enter, which the agent has ended */
let before: "nothing" | "work" | "rest" = "nothing";
/** the look herdr was asked for, whether that was after the last Enter's send, and its answer once it has one */
let look: { token: object; later: boolean; overtaken: boolean; answer: { status: "working" | "idle"; turns: number; during: boolean } | null } | null = null;
/** what herdr has yet to read of the turn the last Enter started */
let needs: "nothing" | "work" | "rest" = "nothing";
let sentEarly = false;
/** whether a reading made between the last Enter and the end of its turn has counted */
let placed = false;

const pending = new PendingInputs<string, null>(() => {}, () => clockMs, PENDING_START_TIMEOUT_MS, () => `m${String(nextId++)}`);
const rows = ["X", "Y", "Z"].map((text) => pending.enqueue("a", PANE, nextId, text, null, { agent: "pi", terminalId: "t1", session: null }));
const FIRST = rows[0]!;
pending.status(PANE, "idle");

/** the send under way, and whether it read the turn before at work */
let send: { item: typeof FIRST; steering: boolean; committed: boolean } | null = null;
/** whether the last Enter is one that read the turn before at work */
let joining = false;

/** herdr reads the agent, after the last Enter. */
const seen = (): void => {
  if (needs === "work" && reads === "working") needs = "rest";
  else if (needs === "rest" && reads === "idle") needs = "nothing";
};

/** readTurnAgain: herdr is asked as soon as the class wants a look and none is under way. */
const askHerdr = (): void => {
  if (look !== null) return;
  const token = pending.look(PANE);
  if (token !== null) look = { token, later: send === null, overtaken: false, answer: null };
};

export const herdrReadsTheTurnBefore = (): void => {
  if (before !== "nothing" || enters > 0) return;
  before = "work";
  reads = "working";
  onTheirWay = [...onTheirWay, reads];
};

export const herdrReadsTheEndOfTheTurnBefore = (): void => {
  if (before !== "work") return;
  before = "rest";
  turns += 1;
  reads = "idle";
  onTheirWay = [...onTheirWay, reads];
};

export const queueTakesUpTheNext = (): void => {
  if (enters >= 2 || send !== null) return;
  const item = pending.next(PANE);
  if (item === null || !pending.claim(item, true)) return;
  if (reads === "working") {
    pending.observe(PANE, "working", pending.mark(PANE));
    pending.settle(item, { code: "pending_wait", message: "The agent is working again" }, false, true);
    return;
  }
  if (needs !== "nothing") sentEarly = true;
  send = { item, steering: false, committed: false };
};

export const sendNowReadsThePane = (): void => {
  if (enters > 0 || send !== null || !pending.claim(FIRST, false)) return;
  send = { item: FIRST, steering: reads === "working", committed: false };
};

export const enterIsCommitted = (): void => {
  if (send === null || send.committed) return;
  enters += 1;
  joining = send.steering;
  send = { ...send, committed: true };
  pending.committing(send.item, joining);
  placed = false;
  expired = false;
  if (look !== null) look = { ...look, later: false };
  askHerdr();
};

export const enterReachesTheTerminal = (): void => {
  if (send === null || !send.committed) return;
  const { item } = send;
  send = null;
  before = "rest";
  needs = "work";
  seen();
  pending.settle(item);
  askHerdr();
};

export const herdrReadsChange = (): void => {
  if (needs === "nothing" || changes >= 3) return;
  changes += 1;
  if (reads === "working") turns += 1;
  reads = reads === "working" ? "idle" : "working";
  onTheirWay = [...onTheirWay, reads];
  seen();
};

export const eventComes = (): void => {
  const [status, ...rest] = onTheirWay;
  if (status === undefined) return;
  onTheirWay = rest;
  pending.heard(PANE, status);
  askHerdr();
};

/** herdr's subscription ended and began again: an event of work in between never comes. */
export const eventOfWorkIsLost = (): void => {
  const [status, ...rest] = onTheirWay;
  if (eventLost || status !== "working") return;
  eventLost = true;
  onTheirWay = rest;
};

export const herdrAnswers = (): void => {
  if (look === null || look.answer !== null) return;
  look = { ...look, answer: { status: reads, turns, during: needs !== "nothing" } };
  seen();
};

export const answerComes = (): void => {
  if (look === null || look.answer === null) return;
  const { token, later, answer, overtaken } = look;
  look = null;
  if (later && !overtaken && answer.during) placed = true;
  pending.reread(PANE, token, answer.status, answer.turns);
  askHerdr();
};

/** A reading of Ovis's own, taken and told at once. */
export const ovisReads = (): void => {
  if (enters === 0 || ownReads >= 1 || send?.committed) return;
  ownReads += 1;
  if (reads === "working") placed = true;
  if (look !== null) look = { ...look, overtaken: true };
  seen();
  pending.status(PANE, reads);
};

export const startTimeoutPasses = (): void => {
  if (enters === 0 || send !== null || expired || (needs !== "work" && placed && !joining)) return;
  expired = true;
  clockMs += PENDING_START_TIMEOUT_MS + 1;
  pending.expire();
  if ((joining && needs === "work") || !pending.list("a", PANE).some((message) => message.state === "queued")) needs = "nothing";
};

export const queueWaitsForTurnEvidence = (): boolean => !sentEarly && (needs === "nothing" || (joining && expired) || pending.next(PANE) === null);

export const queueGoesOn = (): boolean => send !== null || needs !== "nothing" || (!expired && (!placed || joining)) || onTheirWay.length > 0 || look !== null || pending.next(PANE) !== null
  || !pending.list("a", PANE).some((message) => message.state === "queued");
