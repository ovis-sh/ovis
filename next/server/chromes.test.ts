import { expect, it } from "bun:test";
import { entitiesIn, type Entity, Event, type OwnChrome, type Question } from "../protocol/v1.ts";
import type { Chromes } from "./chromes.ts";
import { createNext, type Host } from "./index.ts";
import type { Runtime } from "./runtime.ts";

const MINE: OwnChrome = { id: "c1", name: "MacBook", is: "ready", panes: [] }, AT = "macbook";
const ASKED: Question = { kind: "question", id: "my Chrome 1", pane: "p", asked: 7, text: "", about: "https://shop.test/", topic: "MacBook", tool: "my Chrome", options: [{ id: "yes", label: "Yes", detail: null }, { id: "no", label: "No", detail: null }], many: false, write: false };

/** This PC, whose agent in the pane `p` works, and what was done with the Chromes of its person. */
function ovis({ has = true } = {}) {
  const done: unknown[][] = [], does = (what: string) => (...given: unknown[]): boolean => { done.push([what, ...given]); return given[0] !== "another"; };
  let asked: Question | undefined, isThere = true;
  const chromes: Chromes = {
    shown: () => [MINE], computers: async () => [{ at: AT, name: "MacBook", detail: null }], begins: async (at) => { done.push(["begins", at]); return at === AT ? MINE.id : null; },
    again: does("again"), leaves: does("leaves"), forbids: does("forbids"), asked: (pane) => pane === "p" ? asked : undefined,
    answers: (question, yes) => { done.push(["answers", question, yes]); const was = asked?.id === question; if (was) asked = undefined; return was; },
  };
  const host = { usage: () => false, hidden: () => null, order: () => [], kept: [], run: () => undefined, access: () => "all", finish: () => undefined, muted: () => false, mute() {}, typed() {}, seen() {}, server: () => undefined, others: () => [], ask: async () => new Response(), ...has && { chromes } } as unknown as Host;
  const none = (): never => { throw new Error("Nothing is typed there, nor read from its screen"); };
  const runtime: Runtime = {
    kind: "herdr", state: none, screen: none, history: none, type: none, running: none, open: none, change: none, watched: none, seen: none,
    read: async () => { if (!isThere) throw new Error("gone"); return { version: "1", workspaces: [{ kind: "workspace", id: "w", name: "shop", panes: ["p"], tabs: ["t"] }], tabs: [{ kind: "tab", id: "t", name: null, shape: { pane: "p" }, alone: null }], panes: [{ kind: "pane", id: "p", agent: { id: "claude", name: "Claude Code" }, status: "working", since: 3, given: null, titled: "Fix", terminal: "1", folder: "/shop" }], marks: new Map([["p", "1"]]) }; },
  };
  const next = createNext(runtime, null, host);
  /** `person`: one for sure. `types`: it may use this PC. */
  const ask = async (path: string, method: string, body?: unknown, { person = true, types = true } = {}): Promise<unknown[]> => {
    const answer = (await next.fetch(new Request(`http://pc${path}`, { method, ...body !== undefined && { body: JSON.stringify(body) } }), undefined, null, types, person))!, text = await answer.text();
    return [answer.status, ...text ? [JSON.parse(text)] : []];
  };
  return {
    done, ask, asks: (question: Question | undefined) => { asked = question; }, falls: () => { isThere = false; },
    all: async (): Promise<Entity[]> => {
      const reader = (await next.fetch(new Request("http://pc/v1/events")))!.body!.getReader(), first = Event.parse(JSON.parse(new TextDecoder().decode((await reader.read()).value).replace("data: ", "")));
      await reader.cancel();
      return first.type === "all" ? entitiesIn(first.entities) : [];
    },
  };
}
const error = (code: string) => ({ error: { code, message: expect.any(String) } });

it("tells whoever uses this PC which computers have a Chrome to connect, and has a person alone connect one or end that", async () => {
  const { ask, done } = ovis(), program = { person: false };
  expect(await ask("/v1/chromes", "GET", undefined, program)).toEqual([200, { computers: [{ at: AT, name: "MacBook", detail: null }] }]);
  expect(await ask("/v1/chromes", "GET", undefined, { person: false, types: false })).toEqual([403, error("person_only")]);
  for (const change of [{ do: "begin", at: AT }, { do: "again", chrome: "c1" }, { do: "leave", chrome: "c1" }, { do: "forbid", chrome: "c1", pane: "p" }]) expect(await ask("/v1/chromes", "POST", change, program)).toEqual([403, error("person_only")]);
  expect(done).toEqual([]);
  expect(await ask("/v1/chromes", "POST", { do: "begin", at: AT })).toEqual([200, { chrome: "c1" }]);
  for (const change of [{ do: "again", chrome: "c1" }, { do: "forbid", chrome: "c1", pane: "p" }, { do: "leave", chrome: "c1" }]) expect(await ask("/v1/chromes", "POST", change)).toEqual([204]);
  expect(done).toEqual([["begins", AT], ["again", "c1"], ["forbids", "c1", "p"], ["leaves", "c1"]]);
  for (const change of [{ do: "begin", at: "elsewhere" }, { do: "again", chrome: "another" }, { do: "leave", chrome: "another" }, { do: "forbid", chrome: "another", pane: "p" }]) expect(await ask("/v1/chromes", "POST", change)).toEqual([404, error("not_found")]);
  for (const change of [null, {}, { do: "begin" }, { do: "forbid", chrome: "c1" }, { do: "leave" }]) expect(await ask("/v1/chromes", "POST", change)).toEqual([400, error("invalid")]);
  expect([await ask("/v1/chromes", "PUT", {}), await ovis({ has: false }).ask("/v1/chromes", "GET")]).toEqual([[405, error("method_not_allowed")], [404, error("not_found")]]);
});

it("shows an agent that wants to work there as one that waits, with what its person is asked, until they have said it", async () => {
  const { all, asks, falls, ask } = ovis(), shown = async () => { const list = await all(); return { pane: list.find(({ kind }) => kind === "pane"), question: list.find(({ kind }) => kind === "question"), chromes: list.find((one) => one.kind === "pc")!.chromes }; };
  expect(await shown()).toMatchObject({ pane: { status: "working", since: 3 }, chromes: [MINE] });
  expect((await shown()).question).toBeUndefined();
  asks(ASKED);
  // neither its screen nor its keys have anything to do with it
  await ask("/v1/chromes", "POST", { do: "again", chrome: "c1" });
  expect(await shown()).toMatchObject({ pane: { status: "blocked", since: 7 }, question: ASKED });
  falls();
  await ask("/v1/chromes", "POST", { do: "again", chrome: "c1" });
  expect(await shown()).toMatchObject({ pane: { status: "blocked", since: 7 }, question: ASKED });
  asks(undefined);
  await ask("/v1/chromes", "POST", { do: "again", chrome: "c1" });
  expect(await shown()).toMatchObject({ pane: { status: "working", since: 3 }, question: undefined });
});

it("takes the yes to that of a person alone, once, and says so where it is not asked any more", async () => {
  const { ask, asks, done } = ovis(), press = () => crypto.randomUUID();
  const says = (options: string[], request = press(), more: { person?: boolean } = {}) => ask("/v1/panes/p/answer", "POST", { request, question: ASKED.id, options, text: null }, more);
  asks(ASKED);
  // an agent would let itself in
  const [one, two, three] = [press(), press(), press()];
  expect(await says(["yes"], one, { person: false })).toEqual([200, { request: one, result: "refused", why: "failed" }]);
  for (const options of [[], ["Yes"], ["maybe"]]) expect(await says(options)).toEqual([400, error("invalid")]);
  expect(done).toEqual([]);
  // the same press again, as its answer was lost
  for (let i = 0; i < 2; i++) expect(await says(["yes"], two)).toEqual([200, { request: two, result: "delivered" }]);
  expect(await says(["no"], three)).toEqual([200, { request: three, result: "gone", now: null }]);
  expect(done).toEqual([["answers", ASKED.id, true], ["answers", ASKED.id, false]]);
});
