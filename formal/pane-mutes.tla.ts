/**
 * Formal TLA-ts model of `PaneMutes` (`apps/host/services/notify/pane-mutes.ts`).
 *
 * Imports and drives the production `PaneMutes` class directly, on one PC. herdr opens, moves and closes panes and gives
 * a free number out again, each to a terminal of its own. It can stop and start again, with every pane back under its
 * number in a terminal of a new name, or give way to another herdr with panes of the same numbers. A roster is asked for
 * by one action and answered by another, so that anything falls between, and another follows every change, as herdr's
 * word of a change makes the collector ask. A browser mutes or unmutes a pane at any moment, Ovis stops and starts again
 * on what it saved, and one save fails.
 *
 * Verifies:
 * - `noPaneIsMuteFromBirth`: once a roster asked for after the last change came, a pane is muted only if its terminal was.
 * - `aMuteStaysWithItsPane`: by then every pane whose terminal was muted is muted, wherever it is now.
 * - `noMuteIsLeftBehind`: by then the list names no pane that is gone, unless herdr has none at all and either just
 *   started or no roster ever showed the pane.
 *
 * Bounds: 2 numbers, 2 terminals, and 3 more steps in all of: a third terminal, 2 moves, 2 presses, 1 new start of herdr
 * or another herdr, and 1 stop of Ovis or failed save. `--full` takes 4 steps, for which the 2 GB a pull request's runner
 * gives Node are too few. Left out: a press on a number whose terminal changed since the last roster; before a roster
 * showed a pane just muted, that pane moving, its number given out again, or Ovis or herdr stopping (until then a mute
 * goes by the number alone); a change herdr made and stopped before any roster had it; and between herdr's new start and
 * its first roster with a pane, a pane that moves, and one that closes and whose number is given out again: nothing tells
 * the new terminal under that number from the old one come back, so it starts muted. The panes of other PCs, whose rosters
 * come through the same calls, are in pane-mutes.test.ts, as are a page shown a pane before the collector's roster has it,
 * and a failed write of the terminals.
 *
 * Traceability: `apps/host/services/notify/pane-mutes.ts`, `apps/host/core/status-collector.ts`
 */
import { type HerdrLife, type KeptTerminals, PaneMutes } from "../apps/host/services/notify/pane-mutes.ts";
import { FULL } from "./bounds.ts";

type Pane = "p1" | "p2";
const TERMINALS = 3;
const MOVES = 2;
const PRESSES = 2;
const IN_ALL = FULL ? 4 : 3;

/** the terminal under each number now (0: none) */
const world: Record<Pane, number> = { p1: 1, p2: 0 };
let opened = 1;
let moves = 0;
let presses = 0;
/** Ovis stopped, or a save failed */
let troubles = 0;
const spent = (): boolean => moves + presses + troubles + restarts + Math.max(0, opened - 2) >= IN_ALL;
let failing = false;
/** which herdr it is, and how often one started here */
let place = 0;
let restarts = 0;
const herdr = (): HerdrLife => ({ place: `h${place}`, life: `l${restarts}` });
/** a herdr that started, and that no roster with a pane came from yet: the one from before, or another */
let anew: "" | "again" | "another" = "";
/** the terminal under each number as the last roster said, which Ovis stopping does not change, nor herdr starting until it has a pane */
let told: Record<Pane, number> = { p1: 0, p2: 0 };
/** each terminal the person muted */
const wanted = new Set<number>();
let reading: { readonly panes: { pane_id: string; terminal_id: string }[]; readonly askedAt: number } | null = null;
/** the terminals of the last roster: a page shows no other */
let rostered: Record<Pane, number> = { p1: 0, p2: 0 };
/** nothing changed since the last roster was asked for */
let current = false;

let saved: string[] = [];
let kept: KeptTerminals = { terminals: {}, herdrs: {} };
/** a terminal's ID, new in each life of herdr */
const named = (terminal: number): string => `t${restarts}-${terminal}`;
const start = (): PaneMutes => new PaneMutes({
  muted: () => saved,
  mute: (keys) => { if (failing) { failing = false; throw new Error("EACCES"); } saved = keys; mutes.changed(clock); },
  kept: () => kept,
  keep: (next) => { kept = next; return true; },
});
let mutes = start();

/** the time of a press and of a request, of which only the order counts: it starts over once nothing is left to compare */
let clock = 0;
const tick = (): void => { clock = reading === null && !byNumber() ? 1 : clock + 1; };

/** a mute goes by its number alone, as no roster showed its pane yet */
const byNumber = (): boolean => saved.some((key) => kept.terminals[key] === undefined);

export const opens = (pane: Pane): void => {
  if (world[pane] !== 0 || opened >= TERMINALS || (opened >= 2 && spent()) || byNumber()) return;
  if (anew === "again" && told[pane] !== 0) return;
  opened += 1;
  world[pane] = opened;
  current = false;
};

export const closes = (pane: Pane): void => {
  if (world[pane] === 0) return;
  // its terminal never comes back
  wanted.delete(world[pane]);
  world[pane] = 0;
  current = false;
};

export const moved = (from: Pane, to: Pane): void => {
  if (from === to || world[from] === 0 || world[to] !== 0 || moves >= MOVES || spent() || byNumber() || anew === "again") return;
  moves += 1;
  world[to] = world[from];
  world[from] = 0;
  current = false;
};

export const asksForARoster = (): void => {
  if (reading !== null || current) return;
  current = true;
  tick();
  reading = { askedAt: clock, panes: (["p1", "p2"] as const).filter((pane) => world[pane] !== 0).map((pane) => ({ pane_id: pane, terminal_id: named(world[pane]) })) };
};

export const rosterComes = (saves: boolean): void => {
  if (reading === null || (!saves && (troubles > 0 || spent()))) return;
  failing = !saves;
  const read = reading;
  reading = null;
  mutes.roster("local", read.panes, read.askedAt, herdr());
  if (read.panes.length > 0) anew = "";
  for (const pane of ["p1", "p2"] as const) {
    rostered[pane] = Number(read.panes.find((row) => row.pane_id === pane)?.terminal_id.split("-")[1] ?? 0);
    if (anew === "") told[pane] = rostered[pane];
  }
  // a save that failed is made with the next roster
  if (!saves && !failing) { troubles += 1; current = false; }
  failing = false;
};

export const press = (pane: Pane): void => {
  const terminal = world[pane];
  if (terminal === 0 || presses >= PRESSES || spent() || (rostered[pane] !== 0 && rostered[pane] !== terminal)) return;
  // the bell the page draws is the list's: before it is settled it can still be another terminal's
  if (wanted.has(terminal) !== saved.includes(pane)) return;
  presses += 1;
  tick();
  if (wanted.delete(terminal)) saved = saved.filter((key) => key !== pane);
  else { wanted.add(terminal); saved = [...saved, pane]; }
  // the next roster shows a pane just made
  if (rostered[pane] === 0) current = false;
  mutes.changed(clock);
};

/** Ovis stops: a roster asked for is not answered. */
export const startsAgain = (): void => {
  if (troubles > 0 || spent() || byNumber()) return;
  troubles += 1;
  reading = null;
  rostered = { p1: 0, p2: 0 };
  current = false;
  mutes = start();
};

/** a herdr starts here; the roster asked of the one before is not answered */
const begins = (): void => {
  restarts += 1;
  reading = null;
  rostered = { p1: 0, p2: 0 };
  current = false;
  mutes.resetLocal();
};

/** herdr stops and starts again, for an update or with the PC: each pane is back under its number, in a terminal of a new name. */
export const herdrStartsAgain = (): void => {
  if (restarts > 0 || spent() || byNumber() || world.p1 !== told.p1 || world.p2 !== told.p2) return;
  anew = "again";
  begins();
};

/** Another herdr answers here: its panes have the same numbers, and nobody muted one of them. */
export const anotherHerdrAnswers = (): void => {
  if (restarts > 0 || spent() || byNumber()) return;
  place = 1;
  anew = "another";
  wanted.clear();
  begins();
};

const settled = (): boolean => current && reading === null;
const panes = (): Pane[] => (["p1", "p2"] as const).filter((pane) => world[pane] !== 0);

export const noPaneIsMuteFromBirth = (): boolean => !settled() || panes().every((pane) => !saved.includes(pane) || wanted.has(world[pane]));
export const aMuteStaysWithItsPane = (): boolean => !settled() || panes().every((pane) => !wanted.has(world[pane]) || saved.includes(pane));
export const noMuteIsLeftBehind = (): boolean => !settled() || saved.every((key) => world[key as Pane] !== 0
  || (panes().length === 0 && (anew !== "" || kept.terminals[key] === undefined)));
