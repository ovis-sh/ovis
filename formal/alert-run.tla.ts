/**
 * Formal TLA-ts model of `AlertRun` (`apps/host/services/notify/alert-run.ts`).
 *
 * Imports and drives the production `AlertRun` class directly, for one finish told to one phone, with a clock of its own.
 * `timePasses` runs the timers that come due, each at its exact time, up to the next minute or the next try, so the
 * two-second looks of a held alert run as they do in the app. A person uses a window, leaves it, comes back, and the page
 * tells each of these, as it tells that nobody used it for a while (`windowsChanged`); the page
 * reports the finish as read, by itself or because it was just brought into view; the pane goes on; a roster says that
 * the finish is over; the push service takes the alert or not. A try has three parts: `send` begins to read what to say,
 * `speaks` keeps the order of the checks in `alertFor` (`apps/host/services/notify/push.ts`), and `pushAnswered` ends it.
 *
 * Verifies:
 * - `nothingWrongWasTold`, judged as a push leaves: none leaves while a window is in use, unless it was held for as long
 *   as an alert is; none after the finish was brought into view, or a window was used again after the page's report, however
 *   short that was; none but a first one already being written after the pane went on or the roster denied it; none after one was taken.
 * - `whoLeftIsTold`: an alert that ends untold had a reason, and "the page reported it" is one only where somebody used
 *   a window after that report.
 * - `heldNoLongerThanNeeded`: held no longer than LEFT_MS and one look after the last use ended, and never past `HELD_UNTIL`.
 * - `endsOnce`: `over` comes once, with no timer left and no try under way.
 *
 * Bounds: 1 phone, 1 further try after a minute, held for 170 seconds, 2 uses of a window, 1 report by the page itself,
 * and one of what ends a finish: it is brought into view, the pane goes on or the roster denies it. What people do falls
 * on full minutes or while a try is under way, which takes no time: a window comes into use then, or the finish ends
 * (with `--full` it is also left, or the page reports). `inUse` is one page's: PAGE_USE_LASTS_MS after the last key or
 * pointer, or until it is left. Left out: other lengths of the first wait and a roster's word during it, several phones
 * (each has its own waits), the wait a push service asks for, muting, and two pages at once.
 *
 * Traceability: `apps/host/services/notify/alert-run.ts`, `apps/host/services/notify/push.ts`
 */
import { AlertRun, HELD_LOOK_MS, LEFT_MS, type AlertTry, type AlertTryNow } from "../apps/host/services/notify/alert-run.ts";
import { PAGE_USE_LASTS_MS } from "../packages/protocol/notify-policy.ts";
import { FULL } from "./bounds.ts";

const HELD_UNTIL = 170_000;
const RETRY = 60_000;
const ACTS_EVERY = 60_000;
const FIRST_WAIT = 10_000;

let now = 0;
const timers: { readonly at: number; readonly ms: number; readonly run: () => void }[] = [];

/** the last key or pointer at the page; IDLE: too long ago; null: it is hidden or closed */
const IDLE = -PAGE_USE_LASTS_MS;
let usedAt: number | null = null;
let uses = 0;
/** while the alert is held: since when no window is in use (null: one is) */
let awaySince: number | null = null;

let finish = 1;
let denied = false;
/** when the page reported the finish by itself, and whether somebody used a window after that */
let reportedAt: number | null = null;
let usedSinceReport = false;
let awaySinceReport = false;
/** a window was in use again after none was, both after the report */
let cameBack = false;
let broughtIntoView = false;

let trying: { readonly stage: "reading" | "sent"; readonly wasOver: boolean; readonly now: AlertTryNow; readonly settle: (left: AlertTry<"phone">) => void } | null = null;
let heldSince: number | null = null;
let heldTooLong = false;
let taken = false;
let refusals = 0;
let gaveUp = false;
let ended = 0;
let endedUntold = false;
let violation: string | null = null;

const inUse = (): boolean => usedAt !== null && now - usedAt < PAGE_USE_LASTS_MS;

/** What the person did shows only in time: called after every change of the clock or the window. */
function lookAtTheWindow(): void {
  if (inUse()) {
    if (awaySinceReport) cameBack = true;
    awaySince = null;
    return;
  }
  if (heldSince !== null) awaySince ??= now;
  if (reportedAt !== null) awaySinceReport = true;
  if (usedAt !== null) usedAt = IDLE;
}

const over = (): boolean => ended > 0;

/** What an alert that ended leaves to look at is its timers: the rest is let go, so that all ends are one. */
function ends(): void {
  ended += 1;
  if (!taken && !gaveUp && !isOver() && !(reportedAt !== null && usedSinceReport)) endedUntold = true;
  run = null;
  now = 0;
  usedAt = heldSince = awaySince = reportedAt = null;
  uses = refusals = 0;
  usedSinceReport = awaySinceReport = cameBack = broughtIntoView = denied = taken = gaveUp = false;
  finish = 1;
}

let run: AlertRun<"phone"> | null = new AlertRun<"phone">({
  clock: {
    now: () => now,
    after: (ms, fire) => {
      const timer = { at: now + ms, ms, run: fire };
      timers.push(timer);
      if (ms <= HELD_LOOK_MS && heldSince === null) { heldSince = now; awaySince = inUse() ? null : now; }
      return () => {
        const index = timers.indexOf(timer);
        if (index >= 0) timers.splice(index, 1);
      };
    },
  },
  retries: [RETRY],
  heldUntil: HELD_UNTIL,
  inUse,
  standing: () => true,
  about: () => finish,
  send: (_to, attempt) => new Promise((settle) => {
    heldSince = null;
    awaySince = null;
    trying = { stage: "reading", wasOver: finish > 1 || denied, now: attempt, settle };
  }),
  track: () => {},
  over: ends,
});

void run!.start(["phone"], FIRST_WAIT);

const isOver = (): boolean => broughtIntoView || finish > 1 || denied;
/** Between the marks people act only while a try is under way, where it matters what came first. */
const onAMark = (): boolean => !over() && (now % ACTS_EVERY === 0 || trying !== null);

export const timePasses = (): void => {
  if (over() || trying !== null) return;
  const until = (Math.floor(now / ACTS_EVERY) + 1) * ACTS_EVERY;
  while (trying === null) {
    let next = -1;
    for (let i = 0; i < timers.length; i += 1) if (timers[i]!.at <= until && (next < 0 || timers[i]!.at < timers[next]!.at)) next = i;
    // the page says by itself that nobody used it for a while
    const idleAt = inUse() ? usedAt! + PAGE_USE_LASTS_MS : -1;
    if (idleAt >= 0 && idleAt <= until && (next < 0 || idleAt <= timers[next]!.at)) {
      now = idleAt;
      lookAtTheWindow();
      run?.windowsChanged();
      continue;
    }
    if (next < 0) { now = until; break; }
    const [timer] = timers.splice(next, 1);
    now = timer!.at;
    lookAtTheWindow();
    if (heldSince !== null && (now > HELD_UNTIL || (awaySince !== null && now - awaySince > LEFT_MS + HELD_LOOK_MS))) heldTooLong = true;
    timer!.run();
  }
  lookAtTheWindow();
};

export const usesAWindow = (): void => {
  if (!onAMark() || uses >= 2 || usedAt === now) return;
  uses += 1;
  const was = inUse();
  usedAt = now;
  if (reportedAt !== null) usedSinceReport = true;
  lookAtTheWindow();
  if (!was) run?.windowsChanged();
};

export const leavesIt = (): void => {
  if (!onAMark() || usedAt === null || (trying !== null && !FULL)) return;
  const was = inUse();
  usedAt = null;
  lookAtTheWindow();
  if (was) run?.windowsChanged();
};

export const pageReportsIt = (): void => {
  if (!onAMark() || reportedAt !== null || usedAt === null || (trying !== null && !FULL)) return;
  reportedAt = now;
  lookAtTheWindow();
  run?.read(false);
};

export const isBroughtIntoView = (): void => {
  if (!onAMark() || isOver() || usedAt === null) return;
  if (inUse()) broughtIntoView = true;
  else if (reportedAt === null) reportedAt = now;
  else return;
  lookAtTheWindow();
  run?.read(true);
};

/** The pane works again or asks. Nothing calls off the alert of a terminal that ended: `about` has to tell. */
export const paneGoesOn = (callsOff: boolean): void => {
  if (!onAMark() || isOver() || (!callsOff && now < FIRST_WAIT)) return;
  finish = 2;
  if (!callsOff) return;
  run?.cancel();
};

export const rosterDeniesIt = (): void => {
  if (!onAMark() || isOver() || now < FIRST_WAIT) return;
  denied = true;
  run?.dropLate();
};

/** `alertFor` in push.ts, once the title and the prompt are read. */
export const speaks = (): void => {
  if (trying?.stage !== "reading") return;
  const { settle, now: attempt, wasOver } = trying;
  const { first, overtime, stopped } = attempt;
  if (stopped() || ((overtime || !first) && finish > 1)) { trying = null; settle([]); return; }
  if (!overtime && inUse()) { trying = null; settle("held"); return; }
  if (inUse() && now < HELD_UNTIL) violation ??= "told while a window is in use";
  if (broughtIntoView) violation ??= "told after it was brought into view";
  if (inUse() && reportedAt !== null && now - reportedAt >= PAGE_USE_LASTS_MS) violation ??= "told after a window was used long after the report";
  if (cameBack) violation ??= "told after somebody came back to a window that has it";
  if (wasOver || (!first && (finish > 1 || denied))) violation ??= "told though it is over";
  if (taken) violation ??= "told twice";
  trying = { ...trying, stage: "sent" };
};

export const pushAnswered = (answer: "taken" | "later" | "never"): void => {
  if (trying?.stage !== "sent") return;
  const { settle } = trying;
  trying = null;
  if (answer === "taken") taken = true;
  else refusals += 1;
  gaveUp = answer === "never" || refusals > 1;
  settle(answer === "later" ? [{ to: "phone", after: 0 }] : []);
};

export const nothingWrongWasTold = (): boolean => violation === null;
export const whoLeftIsTold = (): boolean => !endedUntold;
export const heldNoLongerThanNeeded = (): boolean => !heldTooLong;
export const endsOnce = (): boolean => ended <= 1 && (!over() || (timers.length === 0 && trying === null));
