import { expect, it } from "bun:test";
import * as v1 from "./v1.ts";
import { Commands, type Entry, entitiesIn, entriesIn, Event, limitIn, type Limit, type Pane, type Pc, type Question, Receipt, type Tab, type Workspace } from "./v1.ts";

/** What an older version is told, with a word for each that only a newer one has: what it stands in is still there. */
it("keeps all that a newer PC tells of in the list, and passes over kinds of things and fields it does not know", () => {
  const pane: Pane = { kind: "pane", id: "p", agent: null, status: "idle", title: "shop", folder: "/shop" }, pin = { kind: "pane" as const, id: "p" }, far = { id: "far", name: "far" };
  const desk: Pc = { kind: "pc", name: "desk", runtime: "herdr", version: "9", problem: null, workspaces: ["w"], others: [far], pins: [pin] };
  const pull = { number: 1, url: "https://github.com/me/shop/pull/1", title: "Till", state: "open" as const }, week = { span: "week" as const, of: null, used: 0.5, resets: null };
  const shop: Workspace = { kind: "workspace", id: "w", name: "shop", panes: ["p", "q"], tabs: ["t"], pulls: [pull] };
  const limit: Limit = { kind: "limit", id: "l", agent: "claude", account: "sam", plan: null, read: 1, windows: [week], extra: null, problem: null };
  expect(entitiesIn([{ kind: "weather", id: "1" }, { ...pane, mood: "good" }, desk, shop, limit])).toEqual([pane, desk, shop, limit]);
  expect(entitiesIn([
    { ...pane, status: "dancing", finish: "danced" }, { ...desk, runtime: "tmux", others: [{ ...far, update: "waits" }], pins: [{ kind: "file", id: "f" }, pin] },
    { ...shop, worktrees: "lends", pulls: [{ ...pull, state: "queued" }] }, { ...limit, problem: "on strike", windows: [{ ...week, span: "year" }] },
  ])).toEqual([{ ...pane, status: "unknown" }, { ...desk, runtime: "tmux" }, { ...shop, pulls: [{ ...pull, state: "other" }] }, { ...limit, problem: "failed", windows: [{ ...week, span: "other" }] }]);
  // the panes of a tab can be opened however they stand, and nobody changes that from here
  const tab: Tab = { kind: "tab", id: "t", name: "till", shape: { split: "right", share: 0.5, first: { pane: "p" }, second: { pane: "q" } }, alone: null };
  for (const shape of [{ stack: [{ pane: "p" }, { pane: "q" }], front: 1 }, { ...tab.shape, split: "over" }]) expect(entitiesIn([{ ...tab, shape }])).toEqual([{ ...tab, fixed: true }]);
});

it("lets nobody answer a question of a newer PC that is made otherwise, but says that it is there", () => {
  const asked: Question = { kind: "question", id: "q", pane: "p", asked: 1, text: "How loud?", about: null, options: [{ id: "1", label: "Loud", detail: null }], many: false, write: true };
  const unread: Question = { ...asked, options: [], write: false };
  expect(entitiesIn([asked, { ...asked, options: { from: 0, to: 10 } }, { ...asked, many: "ranked" }])).toEqual([asked, unread, unread]);
  const request = crypto.randomUUID();
  expect(Receipt.parse({ request, result: "gone", now: { ...asked, options: { from: 0, to: 10 } } })).toEqual({ request, result: "gone", now: null });
  // nothing was typed, for whatever reason
  expect(Receipt.parse({ request, result: "refused", why: "asleep" })).toEqual({ request, result: "refused", why: "failed" });
});

it("keeps the place of an entry of a newer PC in the chat, with its words", () => {
  const said = { type: "text", id: "a", at: 1, text: "Done" } as const;
  expect(entriesIn([said, { type: "drawing", id: "b", at: 2, text: "A till" }, { type: "sound", id: "c", seconds: 3 }, { type: "note", id: "d", at: 4, text: "It rains", of: "weather" }, { type: "nothing" }]))
    .toEqual([said, { type: "note", id: "b", at: 2, text: "A till" }, { type: "note", id: "c", at: null, text: "" }, { type: "note", id: "d", at: 4, text: "It rains" }]);
  // that it did not end well is known, in whatever way
  expect(entriesIn([{ type: "note", id: "e", at: 5, text: "", of: "task", ended: "abandoned" }])).toEqual([{ type: "note", id: "e", at: 5, text: "", of: "task", ended: "failed" }]);
  const clear = { name: "clear", about: "Empties it" };
  expect(Commands.parse({ commands: [clear, { ...clear, sign: "@" }] })).toEqual({ commands: [clear] });
  expect(Event.parse({ type: "away", pc: "far", why: "on holiday" })).toEqual({ type: "away", pc: "far", why: "off" });
});

/** The lists of words in a shape of which another word takes along what it stands in. */
function brittle(shape: unknown, seen = new Set<unknown>(), name = ""): string[] {
  if (typeof shape !== "object" || shape === null || seen.has(shape)) return [];
  seen.add(shape);
  const def = (shape as { _zod?: { def: { type: string; entries?: object; values?: unknown[] } } })._zod?.def;
  if (def?.type === "enum") return [Object.values(def.entries!).join()];
  // one word alone is a list too, but for those that say what a thing is
  if (def?.type === "literal" && typeof def.values![0] === "string" && !["kind", "type", "result"].includes(name)) return def.values!.map(String);
  if (def?.type === "lazy") return [];
  return Object.entries(def ?? shape).flatMap(([part, of]) => brittle(of, seen, def || /^\d+$/.test(part) ? name : part));
}
it("has no list of words, in all that a PC tells, that a newer PC could not make longer", () => {
  // a request is another thing: it is refused where a word in it is not known. And a tab is read again by `entitiesIn`
  const told = { Event: v1.Event, Entity: v1.Entity, Receipt: v1.Receipt, Entry: v1.Entry, Chat: v1.Chat, Models: v1.Models, AsideAnswer: v1.AsideAnswer, Commands: v1.Commands, Finds: v1.Finds, Work: v1.Work, Detail: v1.Detail, Worktrees: v1.Worktrees, Changed: v1.Changed, Agents: v1.Agents, Conversations: v1.Conversations, Begun: v1.Begun, TerminalWord: v1.TerminalWord, Folder: v1.Folder, Changes: v1.Changes, Load: v1.Load, Notices: v1.Notices, Alert: v1.Alert };
  expect(Object.entries(told).flatMap(([name, shape]) => brittle(shape).map((words) => `${name}: ${words}`))).toEqual(["Entity: right,down", "Entity: collie", "Entity: claude,codex"]);
  expect(brittle(v1.Pin)).toEqual(["workspace,pane"]);
});

it("tells the limit a chat ends with, past what its program notes, and none after a word, a stop, an answer or another error", () => {
  const limit = { type: "note", id: "l", at: 1, text: "You've hit your limit", failed: true, limit: { opens: 2 } } as const, note = (more: object): Entry => ({ type: "note", id: "n", at: 2, text: "", ...more });
  for (const last of [note({}), note({ of: "task" }), note({ of: "summary" }), { type: "files", id: "f", at: 2, changed: ["a.ts"] }] satisfies Entry[]) expect(limitIn([limit, last])).toEqual(limit);
  // Pi writes a turn that somebody stopped down as one that failed
  for (const last of [note({ of: "stop" }), note({ of: "session" }), note({ failed: true, text: "Operation aborted" }), { type: "user", id: "u", at: 2, text: "Go on", files: [] }, { type: "text", id: "t", at: 2, text: "Done" }] satisfies Entry[]) expect(limitIn([limit, last])).toBeUndefined();
});
