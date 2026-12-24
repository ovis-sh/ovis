import { afterEach, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Later } from "./later.ts";
import { Receipts } from "./receipts.ts";

const OPENS = Date.parse("2026-12-24T19:24:00Z"), DUE = OPENS + 120_000;
const folder = mkdtempSync(join(tmpdir(), "next-later-")), file = join(folder, "next-later.json");
const open: Later[] = [];
afterEach(() => { for (const later of open.splice(0)) later.stop(); rmSync(file, { force: true }); });

/** A pane whose chat ends with a limit, `is` what is different there. */
function pane(is: Partial<{ conversation: string; entry: string; opens: number | null; itself: boolean }> = {}, may: (owner: string | null) => boolean = () => true, path = file) {
  const said: string[] = [], put: string[] = [], at = { limit: { conversation: "c", entry: "e", opens: OPENS as number | null, itself: false, ...is } as object | null | Error, since: undefined as string | undefined };
  const chats = { later: new Map<string, { at: number }>(), limit: async (_: string, since?: string) => { at.since = since; if (at.limit instanceof Error) throw at.limit; return at.limit; } };
  const talk = { message: async (_: string, given: { text: string; conversation: string }) => { said.push(`${given.conversation}: ${given.text}`); return { request: "", result: "delivered" as const }; }, staysPut: async (name: string, request: string) => { put.push(name); return { request, result: "delivered" as const }; } };
  const later = new Later(chats as never, talk as never, new Receipts(null), path, may);
  open.push(later);
  return { said, put, at, later, chats, keep: async (owner: string | null = null) => (await later.wish("p", { request: crypto.randomUUID(), conversation: "c", entry: "e", text: "Go on" }, owner)).result, off: async () => (await later.wish("p", { request: crypto.randomUUID(), off: true }, null)).result };
}

it("says it once, when the limit is over, and forgets it before that", async () => {
  const { keep, later, said, chats } = pane();
  expect(await keep()).toBe("delivered");
  expect([...chats.later].map(([name, { at }]) => [name, at])).toEqual([["p", DUE]]);
  await later.look(DUE - 1);
  expect(said).toEqual([]);
  await Promise.all([later.look(DUE), later.look(DUE), later.look(DUE + 15_000)]);
  await later.look(DUE + 30_000);
  expect([said, readFileSync(file, "utf8"), chats.later.size]).toEqual([["c: Go on"], "{}", 0]);
});

it("knows it again after a new start, also long after the time, and says it once", async () => {
  await pane().keep();
  const next = pane();
  await Promise.all([next.later.look(DUE + 86_400_000), next.later.look(DUE + 86_400_000)]);
  const third = pane();
  await third.later.look(DUE + 86_400_000);
  expect([next.said, third.said]).toEqual([["c: Go on"], []]);
});

it("is taken back with one press, and leaves a program that goes on by itself to its own key", async () => {
  const { keep, off, later, said, put } = pane();
  await keep();
  expect([await off(), put]).toEqual(["delivered", []]);
  await later.look(DUE);
  expect([said, await off(), put]).toEqual([[], "delivered", ["p"]]);
});

it("keeps nothing where the chat has gone on, nobody knows the time, or the program goes on by itself", async () => {
  for (const is of [{ conversation: "d" }, { entry: "f" }, { opens: null }, { itself: true }]) expect([is, await pane(is).keep(), existsSync(file)]).toEqual([is, "refused", false]);
  const gone = pane();
  gone.at.limit = null;
  expect(await gone.keep()).toBe("refused");
  // what cannot be written down could be forgotten
  expect(await pane({}, undefined, join(folder, "none", "x.json")).keep()).toBe("refused");
});

it("says nothing where somebody has said something since, another chat is there, the limit lasts longer, or the program goes on by itself", async () => {
  for (const limit of [null, { conversation: "d", entry: "e", opens: OPENS, itself: false }, { conversation: "c", entry: "f", opens: DUE + 60_000, itself: false }, { conversation: "c", entry: "f", opens: null, itself: false }, { conversation: "c", entry: "e", opens: OPENS, itself: true }]) {
    const { keep, later, said, at } = pane();
    await keep();
    at.limit = limit;
    await later.look(DUE);
    expect(at.since).toBe("e");
    at.limit = { conversation: "c", entry: "e", opens: OPENS, itself: false };
    await later.look(DUE + 60_000);
    expect([limit, said]).toEqual([limit, []]);
  }
});

it("says nothing for a device that may type no more by then", async () => {
  const let_in = new Set(["ann"]), { keep, later, said } = pane({}, (owner) => let_in.has(owner!));
  await keep("ann");
  let_in.clear();
  await later.look(DUE);
  expect(said).toEqual([]);
});

it("waits some minutes for a runtime that does not answer, and says it then", async () => {
  const { keep, later, said, at } = pane(), { limit } = at;
  await keep();
  at.limit = new Error("No herdr");
  await later.look(DUE);
  at.limit = limit;
  await later.look(DUE + 60_000);
  expect(said).toEqual(["c: Go on"]);
  await keep();
  at.limit = new Error("No herdr");
  await later.look(DUE + 11 * 60_000);
  at.limit = limit;
  await later.look(DUE + 12 * 60_000);
  expect(said).toHaveLength(1);
});

it("begins with none where its file cannot be read", async () => {
  writeFileSync(file, "{");
  const { later, said } = pane();
  await later.look(DUE);
  expect(said).toEqual([]);
});
