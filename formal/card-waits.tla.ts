/**
 * Formal TLA-ts model of `CardWaits` (`apps/host/panes/card-waits.ts`).
 *
 * Imports and drives the production `CardWaits` class directly, around one pane whose agent asks up to twice. A read of
 * the screen is in flight between `startTick` and `finishRead`, so answers and new askings land in the middle of it.
 * `answerStarts` and `answerDelivered` keep the order of `stopAnswered` in `apps/host/core/status.ts`: the wait and its
 * asking are taken as the answer begins and handed over once it was delivered.
 *
 * Verifies:
 * - `nothingWrongWasSeen`, judged as a wait begins or ends:
 *   - waits begin and end in turn, and one asking alerts at most once;
 *   - an asking whose answer was already delivered never starts a wait;
 *   - a read without a card ends a wait only as the second in a row, or where an answer to its asking, or one begun while
 *     it waited, was delivered and no answer since that read began.
 * - `anUnansweredCardIsWaitedOn`: once a read returned the card on screen, the pane waits.
 * - `aGoneCardIsLetGo`: once two reads in a row found no card, or one that may end the wait as above, the pane waits no
 *   longer.
 *
 * Bounds: 1 pane, 2 askings in the same or other words, 1 answer each, 2 reads, 1 read caught mid-repaint. Left out: a
 * change of agent, failed reads, panes with a tracker of their own, and several panes read at once.
 *
 * Known weakness, kept out of the search: a read begun after an answer that catches a repaint (no card) drops what is
 * kept of that answer. If the answered card is drawn again for the next read, it alerts once more, and that wait ends
 * as any other.
 *
 * Traceability: `apps/host/panes/card-waits.ts`, `apps/host/core/status.ts`
 */
import { CardWaits, type CardRead, type Roster } from "../apps/host/panes/card-waits.ts";
import type { HerdrPane } from "../packages/protocol/protocol.ts";

const PANE = "p1";
const pane = { pane_id: PANE, agent: "claude" } as HerdrPane;

/** The asking drawn on screen (0: none). An answered one stays drawn until `cardTornDown`. */
let shown = 0;
let asked = 0;
let secondInOtherWords = false;
let ticks = 0;
let repainted = false;
let ticking = false;
let read: { readonly settle: (found: CardRead) => void; readonly saw: number; readonly afterAnswer: boolean; readonly mayEnd: boolean } | null = null;
let answer: { readonly to: number; readonly generation: number | undefined; readonly began: string | undefined } | null = null;
let answersStarted = 0;
/** an answer was delivered while the read under way ran: what that read does not find may be a repaint before the answer */
let answeredMeanwhile = false;
const delivered = [false, false, false];
const alerted = [0, 0, 0];
/** the asking the read that settles now returns, then what the last settled reads found */
let returning = 0;
let returned = 0;
let emptyReads = 0;
let emptyAfterAnswer = false;
let told = false;
/** the asking the pane waits on (0: none), and whether an answer to it, or one begun while it waited, was delivered */
let waitsOn = 0;
let waitAnswered = false;
let violation: string | null = null;

const card = (n: number): CardRead => ({ kind: "question", id: n === 2 && secondInOtherWords ? "other" : "words", asking: `asking:${String(n)}` });

const cards = new CardWaits(
  () => new Promise<CardRead>((settle) => { read = { settle, saw: shown, afterAnswer: delivered[shown] === true || delivered[asked] === true, mayEnd: waitAnswered }; }),
  (_pane, waiting) => {
    if (waiting === told) violation ??= waiting ? "a wait began inside a wait" : "a wait ended twice";
    told = waiting;
    waitsOn = waiting ? returning : 0;
    waitAnswered = false;
    if (!waiting) {
      if (returning === 0 && emptyReads < 2 && !emptyAfterAnswer) violation ??= "a wait ended at a read that may have caught a repaint";
      return;
    }
    alerted[returning] = alerted[returning]! + 1;
    if (delivered[returning]) violation ??= `asking ${String(returning)} alerted after its answer was delivered`;
    if (alerted[returning]! > 1) violation ??= `asking ${String(returning)} alerted twice`;
  },
);

const roster: Roster = { all: () => [pane], pane: () => pane, lifetime: () => 0 };

/** An asking off the screen that no read under way saw and no answer goes to never comes back: what it did is let go. */
function settleGone(): void {
  for (let n = 1; n <= asked; n += 1) {
    if (n === shown || n === read?.saw || n === answer?.to) continue;
    delivered[n] = false;
    alerted[n] = 0;
  }
}

export const asks = (otherWords: boolean): void => {
  if (shown !== 0 || asked >= 2 || (asked === 0 && otherWords)) return;
  asked += 1;
  shown = asked;
  secondInOtherWords = otherWords;
  returned = 0;
};

export const startTick = (): void => {
  if (ticking || ticks >= 2) return;
  ticks += 1;
  ticking = true;
  answeredMeanwhile = false;
  void cards.tick(roster, () => true).then(() => { ticking = false; returning = 0; answeredMeanwhile = false; settleGone(); });
};

/** The read returns the screen as it was when it began, as it is now, or once a repaint with no card on it. */
export const finishRead = (saw: "start" | "now" | "repaint"): void => {
  const running = read;
  if (running === null) return;
  if (saw === "now" && running.saw === shown) return;
  if (saw === "repaint" && (repainted || shown === 0 || running.afterAnswer)) return;
  if (saw === "repaint") repainted = true;
  read = null;
  returning = saw === "start" ? running.saw : saw === "now" ? shown : 0;
  returned = returning;
  emptyReads = returning === 0 ? Math.min(emptyReads + 1, 2) : 0;
  emptyAfterAnswer = returning === 0 && running.mayEnd && !answeredMeanwhile;
  running.settle(returning === 0 ? null : card(returning));
};

export const answerStarts = (): void => {
  if (answer !== null || shown === 0 || delivered[shown] || answersStarted >= shown) return;
  answersStarted = shown;
  answer = { to: shown, generation: cards.generation(PANE), began: cards.askingOf(PANE) };
};

export const answerDelivered = (): void => {
  if (answer === null) return;
  const { to, generation, began } = answer;
  answer = null;
  delivered[to] = true;
  if (told && (to === waitsOn || generation === cards.generation(PANE))) waitAnswered = true;
  cards.answer(PANE, generation, `asking:${String(to)}`, 0, began);
  if (ticking) answeredMeanwhile = true;
  else settleGone();
};

/** An answered card leaves the screen, or the user answered it in the terminal. */
export const cardTornDown = (): void => {
  if (shown === 0 || answer !== null) return;
  shown = 0;
  if (!ticking) settleGone();
};

export const nothingWrongWasSeen = (): boolean => violation === null;
export const tellsWhatItKeeps = (): boolean => told === cards.waiting(PANE);
export const anUnansweredCardIsWaitedOn = (): boolean => ticking || returned === 0 || returned !== shown || delivered[shown] === true || cards.waiting(PANE);
export const aGoneCardIsLetGo = (): boolean => ticking || shown !== 0 || !(emptyReads >= 2 || emptyAfterAnswer) || !cards.waiting(PANE);
