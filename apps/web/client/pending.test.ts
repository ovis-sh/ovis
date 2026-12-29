import { expect, test } from "bun:test";
import type { Entity, Pane, Question } from "../../../packages/wire/v1.ts";
import type { PcView } from "./pc.ts";
import type { Arrivals as Rows } from "./pending.ts";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })) });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { Arrivals } = await import("./pending.ts"), { rowOf } = await import("./pcs.ts");
type Arrivals = Rows;

const claude = { id: "claude", name: "Claude Code" };
const pane = (id: string, status: Pane["status"], more: Partial<Pane> = {}): Pane => ({ kind: "pane", id, agent: claude, status, title: id, folder: "/work", since: 1_000, ...more });
const asks = (id: string, of: string, text = "May I?"): Question => ({ kind: "question", id, pane: of, asked: 1_000, text, about: null, options: [{ id: "1", label: "Yes", detail: null }], many: false, write: false });

/** A PC with one workspace that has all of its panes. */
function pc(entities: readonly (Pane | Question)[], more: Partial<PcView> & { run?: string; problem?: string | null } = {}): PcView {
  const { run = "first", problem = null, ...view } = more, panes = entities.flatMap((one) => one.kind === "pane" ? [one.id] : []);
  const all = [{ kind: "pc", name: "desk", runtime: "herdr", version: "1.0", run, problem, workspaces: ["w"] }, { kind: "workspace", id: "w", name: "work", panes, tabs: [] }, ...entities] as Entity[];
  return { id: null, address: "", name: "desk", connection: "live", brief: false, seen: 1, watch: false, entities: new Map(all.map((one) => [one.kind === "pc" ? "pc" : `${one.kind}:${one.id}`, one])), ...view };
}
const none = new Map<string, number | null>();
const ids = (arrivals: Arrivals, pcs: readonly PcView[], marks: ReadonlyMap<string, number | null> = none): string[] => arrivals.follow(pcs, marks).map(({ pane }) => pane.id);

test("what waits is a question, a failure or a finish nobody read, each once", () => {
  const all = [pane("asks", "blocked"), pane("goes", "working", { asks: 1 }), pane("failed", "idle", { failed: true }), pane("done", "done"), pane("rests", "idle"), pane("works", "working"), pane("shell", "unknown", { agent: null }), pane("quiet", "done", { quiet: true })];
  const rows = new Arrivals().follow([pc(all)], none);
  expect(Object.fromEntries(rows.map(({ pane, kind }) => [pane.id, kind]))).toEqual({ asks: "question", goes: "question", failed: "failed", done: "done" });
  expect(new Arrivals().follow([pc([pane("both", "blocked", { failed: true })])], none).map(({ kind }) => kind)).toEqual(["question"]);
});

test("a helper that finished waits though the one that started it works on", () => {
  expect(ids(new Arrivals(), [pc([pane("lead", "working"), pane("other", "working", { parent: "lead" }), pane("helper", "done", { parent: "lead" })])])).toEqual(["helper"]);
});

test("what came last stands first, and what was there before stands below it by its time", () => {
  const arrivals = new Arrivals();
  expect(ids(arrivals, [pc([pane("old", "done", { since: 10 }), pane("new", "done", { since: 20 }), pane("undated", "done", { since: undefined }), pane("a", "working"), pane("b", "working")])])).toEqual(["new", "old", "undated"]);
  // the clock of its PC says that it finished long ago
  expect(ids(arrivals, [pc([pane("old", "done", { since: 10 }), pane("new", "done", { since: 20 }), pane("undated", "done", { since: undefined }), pane("a", "done", { since: 1 }), pane("b", "working")])])).toEqual(["a", "new", "old", "undated"]);
  expect(ids(arrivals, [pc([pane("old", "done", { since: 10 }), pane("new", "done", { since: 20 }), pane("undated", "done", { since: undefined }), pane("a", "done", { since: 1 }), pane("b", "done", { since: 0 })])])).toEqual(["b", "a", "new", "old", "undated"]);
});

test("a time that is mended moves nobody", () => {
  const arrivals = new Arrivals();
  ids(arrivals, [pc([pane("a", "working"), pane("b", "working"), pane("c", "done", { since: 5 }), pane("d", "done", { since: 6 })])]);
  ids(arrivals, [pc([pane("a", "done"), pane("b", "working"), pane("c", "done", { since: 5 }), pane("d", "done", { since: 6 })])]);
  expect(ids(arrivals, [pc([pane("a", "done"), pane("b", "done"), pane("c", "done", { since: 5 }), pane("d", "done", { since: 6 })])])).toEqual(["b", "a", "d", "c"]);
  expect(ids(arrivals, [pc([pane("a", "done", { since: 9_999 }), pane("b", "done"), pane("c", "done", { since: 9_999 }), pane("d", "done", { since: 6 })])])).toEqual(["b", "a", "d", "c"]);
});

test("another question, more of them and another state come anew; fewer do not", () => {
  const arrivals = new Arrivals(), later = pane("later", "done");
  ids(arrivals, [pc([pane("a", "working"), pane("later", "working")])]);
  ids(arrivals, [pc([pane("a", "blocked"), asks("q1", "a"), pane("later", "working")])]);
  expect(ids(arrivals, [pc([pane("a", "blocked"), asks("q1", "a"), later])])).toEqual(["later", "a"]);
  // the same words, asked once more
  expect(ids(arrivals, [pc([pane("a", "blocked"), asks("q2", "a"), later])])).toEqual(["a", "later"]);

  const counted = new Arrivals();
  ids(counted, [pc([pane("a", "working"), pane("later", "working")])]);
  ids(counted, [pc([pane("a", "working", { asks: 2 }), pane("later", "working")])]);
  expect(ids(counted, [pc([pane("a", "working", { asks: 2 }), later])])).toEqual(["later", "a"]);
  expect(ids(counted, [pc([pane("a", "working", { asks: 1 }), later])])).toEqual(["later", "a"]);
  expect(ids(counted, [pc([pane("a", "working", { asks: 2 }), later])])).toEqual(["a", "later"]);
  ids(counted, [pc([pane("a", "working", { asks: 2 }), pane("later", "working")])]);
  ids(counted, [pc([pane("a", "working", { asks: 2 }), later])]);
  expect(ids(counted, [pc([pane("a", "idle", { failed: true }), later])])).toEqual(["a", "later"]);
});

test("a question that is told a moment after its pane asks is no other one", () => {
  const arrivals = new Arrivals();
  ids(arrivals, [pc([pane("a", "working"), pane("later", "working")])]);
  ids(arrivals, [pc([pane("a", "blocked"), pane("later", "working")])]);
  ids(arrivals, [pc([pane("a", "blocked"), pane("later", "done")])]);
  expect(ids(arrivals, [pc([pane("a", "blocked"), asks("q1", "a"), pane("later", "done")])])).toEqual(["later", "a"]);
});

test("after a cut the same question keeps its place, though Ovis gave it another id", () => {
  const cut = (entities: readonly (Pane | Question)[], back: readonly (Pane | Question)[], how: Parameters<typeof pc>[1] = { connection: "lost" }): string[] => {
    const arrivals = new Arrivals(), before = entities.filter((one) => one.kind === "pane").map((one) => ({ ...one, status: "working" as const, asks: undefined }));
    ids(arrivals, [pc(before)]);
    ids(arrivals, [pc([...entities.filter(({ id }) => id !== "later"), pane("later", "working")])]);
    ids(arrivals, [pc(entities)]);
    expect(ids(arrivals, [pc(entities, how)])).toEqual([]);
    return ids(arrivals, [pc(back)]);
  };
  const later = pane("later", "done");
  expect(cut([pane("a", "blocked"), asks("q1", "a"), later], [pane("a", "blocked"), asks("q9", "a"), later])).toEqual(["later", "a"]);
  expect(cut([pane("a", "blocked"), asks("q1", "a"), later], [pane("a", "blocked"), asks("q9", "a", "And this?"), later])).toEqual(["a", "later"]);
  expect(cut([pane("a", "working", { asks: 1 }), later], [pane("a", "working", { asks: 1 }), later])).toEqual(["later", "a"]);
  expect(cut([pane("a", "working", { asks: 1 }), later], [pane("a", "working", { asks: 2 }), later])).toEqual(["a", "later"]);
  // what runs the terminals was down, and Ovis there was not
  expect(cut([pane("a", "done"), later], [pane("a", "done", { since: 7_777 }), later], { problem: "It does not answer" })).toEqual(["later", "a"]);
});

test("a question that comes a moment after its PC is back is the same one still", () => {
  const arrivals = new Arrivals(), later = pane("later", "done"), detailed = (id: string, detail: string): Question => ({ ...asks(id, "a"), options: [{ id: "1", label: "Yes", detail }] });
  const back = (question: Question): string[] => { ids(arrivals, [pc([pane("a", "blocked"), later], { connection: "lost" })]); ids(arrivals, [pc([pane("a", "blocked"), later])]); ids(arrivals, [pc([pane("a", "blocked"), later])]); return ids(arrivals, [pc([pane("a", "blocked"), question, later])]); };
  ids(arrivals, [pc([pane("a", "working"), pane("later", "working")])]);
  ids(arrivals, [pc([pane("a", "blocked"), detailed("q1", "once"), pane("later", "working")])]);
  ids(arrivals, [pc([pane("a", "blocked"), detailed("q1", "once"), later])]);
  expect(back(detailed("q9", "once"))).toEqual(["later", "a"]);
  // from here on its id counts again
  expect(ids(arrivals, [pc([pane("a", "blocked"), detailed("q10", "once"), later])])).toEqual(["a", "later"]);
  ids(arrivals, [pc([pane("a", "blocked"), detailed("q10", "once"), pane("later", "working")])]);
  ids(arrivals, [pc([pane("a", "blocked"), detailed("q10", "once"), later])]);
  expect(back(detailed("q11", "always"))).toEqual(["a", "later"]);
});

test("a question that cannot be read for a moment after a cut is no other one", () => {
  const arrivals = new Arrivals(), later = pane("later", "done"), unread: Question = { ...asks("q8", "a", ""), options: [] };
  ids(arrivals, [pc([pane("a", "working"), pane("later", "working")])]);
  ids(arrivals, [pc([pane("a", "blocked"), asks("q1", "a"), pane("later", "working")])]);
  ids(arrivals, [pc([pane("a", "blocked"), asks("q1", "a"), later])]);
  ids(arrivals, [pc([], { connection: "lost" })]);
  expect(ids(arrivals, [pc([pane("a", "blocked"), unread, later])])).toEqual(["later", "a"]);
  expect(ids(arrivals, [pc([pane("a", "blocked"), asks("q8", "a"), later])])).toEqual(["later", "a"]);
  // it was out of sight already as its PC went
  ids(arrivals, [pc([pane("a", "blocked"), unread, later])]);
  ids(arrivals, [pc([], { connection: "lost" })]);
  ids(arrivals, [pc([pane("a", "blocked"), { ...unread, id: "q11" }, later])]);
  expect(ids(arrivals, [pc([pane("a", "blocked"), asks("q11", "a"), later])])).toEqual(["later", "a"]);
  ids(arrivals, [pc([], { connection: "lost" })]);
  ids(arrivals, [pc([pane("a", "blocked"), { ...unread, id: "q12" }, later])]);
  expect(ids(arrivals, [pc([pane("a", "blocked"), asks("q12", "a", "And this?"), later])])).toEqual(["a", "later"]);
});

test("one that nobody could read stays where it is as it can be read, and comes anew once it was answered", () => {
  for (const [next, order] of [["q1", ["later", "a"]], ["read", ["later", "a"]], ["q1~1", ["a", "later"]]] as const) {
    const arrivals = new Arrivals(), later = pane("later", "done"), unread = (id: string): Question => ({ ...asks(id, "a", ""), options: [] });
    ids(arrivals, [pc([pane("a", "working"), pane("later", "working")])]);
    ids(arrivals, [pc([pane("a", "blocked"), pane("later", "working")])]);
    ids(arrivals, [pc([pane("a", "blocked"), later])]);
    ids(arrivals, [pc([], { connection: "lost" })]);
    expect(ids(arrivals, [pc([pane("a", "blocked"), unread("q1"), later])])).toEqual(["later", "a"]);
    expect(ids(arrivals, [pc([pane("a", "blocked"), asks(next, "a"), later])])).toEqual([...order]);
  }
});

test("one that nobody could ever read keeps its place whatever its id is, until it was answered", () => {
  const arrivals = new Arrivals(), later = pane("later", "done"), unread = (id: string): Question => ({ ...asks(id, "a", ""), options: [] });
  ids(arrivals, [pc([pane("a", "working"), pane("later", "working")])]);
  ids(arrivals, [pc([pane("a", "blocked"), unread("q1"), pane("later", "working")])]);
  ids(arrivals, [pc([pane("a", "blocked"), unread("q1"), later])]);
  ids(arrivals, [pc([], { connection: "lost" })]);
  expect(ids(arrivals, [pc([pane("a", "blocked"), unread("q2"), later])])).toEqual(["later", "a"]);
  // a window that is another row high gives it another one
  expect(ids(arrivals, [pc([pane("a", "blocked"), unread("q3"), later])])).toEqual(["later", "a"]);
  // its PC has forgotten how often it was answered
  ids(arrivals, [pc([pane("a", "blocked"), unread("q4~1"), later])]);
  expect(ids(arrivals, [pc([pane("a", "blocked"), unread("q4"), later])])).toEqual(["later", "a"]);
  // the one before that was answered
  expect(ids(arrivals, [pc([pane("a", "blocked"), unread("q2~1"), later])])).toEqual(["a", "later"]);
});

/** Every order of what one pane may tell of its question: what is kept can always be said by whoever saw it all. */
test("in every sequence a question keeps its place exactly as long as it is the same one", () => {
  const later = pane("later", "done"), steps = ["same", "other", "unread", "gone", "cut"] as const;
  const sequences = (length: number): (typeof steps)[number][][] => length === 0 ? [[]] : sequences(length - 1).flatMap((before) => steps.map((step) => [...before, step]));
  for (const sequence of sequences(6)) {
    const arrivals = new Arrivals();
    ids(arrivals, [pc([pane("a", "working"), pane("later", "working")])]);
    ids(arrivals, [pc([pane("a", "blocked"), asks("read 0.0", "a", "0"), pane("later", "working")])]);
    ids(arrivals, [pc([pane("a", "blocked"), asks("read 0.0", "a", "0"), later])]);
    // which question it is, and which start of Ovis names it
    let asked = 0, start = 0, anew = false, told = 0, seen = ["later", "a"];
    for (const step of sequence) {
      if (step === "cut") { start += 1; ids(arrivals, [pc([], { connection: "lost" })]); continue; }
      if (step === "other") { asked += 1; anew = true; }
      // one that cannot be read may have another id each time (packages/api/questions.ts)
      const question = asks(step === "unread" ? `unread ${told += 1}` : `read ${start}.${asked}`, "a", String(asked));
      seen = ids(arrivals, [pc([pane("a", "blocked"), ...step === "gone" ? [] : [step === "unread" ? { ...question, text: "", options: [] } : question], later])]);
    }
    if (sequence.some((step) => step !== "cut")) expect([sequence.join(" "), seen.join()]).toEqual([sequence.join(" "), anew ? "a,later" : "later,a"]);
  }
});

test("more questions come anew also beside one that is told", () => {
  const arrivals = new Arrivals(), later = pane("later", "done"), both = (count: number): Pane => pane("a", "working", { asks: count });
  ids(arrivals, [pc([pane("a", "working"), pane("later", "working")])]);
  ids(arrivals, [pc([both(1), asks("q1", "a"), pane("later", "working")])]);
  expect(ids(arrivals, [pc([both(1), asks("q1", "a"), later])])).toEqual(["later", "a"]);
  expect(ids(arrivals, [pc([both(2), asks("q1", "a"), later])])).toEqual(["a", "later"]);
});

test("a PC that is slow to answer, and one whose runtime was started anew, bring what was there before", () => {
  const arrivals = new Arrivals(), other = (entities: readonly Pane[], more: Parameters<typeof pc>[1] = {}): PcView => pc(entities, { id: "mini", address: "/pc/mini", ...more });
  ids(arrivals, [pc([pane("a", "working")]), other([], { connection: "connecting" })]);
  ids(arrivals, [pc([pane("a", "done", { since: 1 })]), other([], { connection: "connecting" })]);
  expect(ids(arrivals, [pc([pane("a", "done", { since: 1 })]), other([pane("b", "done", { since: 9_000 })])])).toEqual(["a", "b"]);
  expect(ids(arrivals, [pc([pane("a", "done", { since: 1 })]), other([pane("b", "done", { since: 9_000 }), pane("c", "done")], { run: "second" })])).toEqual(["a", "b", "c"]);
});

test("one that was read waits no more, also by the other address of its PC", () => {
  const own = pc([pane("a", "done")], { server: "s", address: "/own", id: "own" }), done = pane("a", "done");
  const twin = pc([done], { server: "s", address: "/pc/far", id: "far", twin: true }), copy = pc([done], { server: "s", address: "/pc/copy", id: "copy" });
  expect(ids(new Arrivals(), [own], new Map([["/own|a", 1_000]]))).toEqual([]);
  // it finished once more since
  expect(ids(new Arrivals(), [own], new Map([["/own|a", 900]]))).toEqual(["a"]);
  expect(ids(new Arrivals(), [own, twin])).toEqual(["a"]);
  expect(ids(new Arrivals(), [own, twin], new Map([["/pc/far|a", 1_000]]))).toEqual([]);
  // a copied machine that says it is the same is another one
  expect(ids(new Arrivals(), [own, copy], new Map([["/pc/copy|a", 1_000]]))).toEqual(["a"]);
});

test("one that waits anew is another one, also where nothing else tells them apart", () => {
  const arrivals = new Arrivals(), done = pane("a", "done", { since: undefined }), turn = (...pcs: PcView[]): number | undefined => arrivals.follow(pcs, none)[0]?.turn;
  const first = turn(pc([done]));
  expect(turn(pc([done]))).toBe(first);
  expect(turn(pc([pane("a", "working")]))).toBeUndefined();
  const second = turn(pc([done]));
  expect(second).not.toBe(first);
  // that of a runtime which gives the ids out again, though it is there from the first word on
  const third = turn(pc([done], { run: "second" }));
  expect(third).toBeNumber();
  expect([first, second]).not.toContain(third);
});

test("a pane has the row of its PC in the list, and none where nobody could close it", () => {
  const done = pane("a", "done"), own = pc([done], { server: "s", address: "/own", id: "own" });
  const twin = pc([done], { server: "s", address: "/pc/far", id: "far", twin: true }), copy = pc([done], { server: "s", address: "/pc/copy", id: "copy" }), pcs = [own, twin, copy];
  expect(["/own", "/pc/far", "/pc/copy", "/pc/gone"].map((address) => rowOf(pcs, address, done))).toEqual(["/own|a", "/own|a", "/pc/copy|a", undefined]);
  // also while its PC is away: the mark would be told once it is back
  expect(rowOf([{ ...own, connection: "lost" }], "/own", done)).toBe("/own|a");
  for (const none of [{ quiet: true }, { agent: null }, { failed: true }]) expect(rowOf(pcs, "/own", pane("a", "done", none))).toBeUndefined();
});

test("what waits again came again", () => {
  const arrivals = new Arrivals();
  ids(arrivals, [pc([pane("a", "done"), pane("b", "working")])]);
  ids(arrivals, [pc([pane("a", "done"), pane("b", "done")])]);
  expect(ids(arrivals, [pc([pane("a", "working"), pane("b", "done")])])).toEqual(["b"]);
  expect(ids(arrivals, [pc([pane("a", "done"), pane("b", "done")])])).toEqual(["a", "b"]);
});
