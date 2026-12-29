import { expect, it } from "bun:test";
import { panesIn } from "../protocol/shape.ts";
import type { Change } from "../protocol/v1.ts";
import { arrange } from "./core.ts";
import { changeCore, type Seen } from "./core-change.ts";
import { ownLayout } from "./core-layout.ts";
import { GONE, PART } from "./herdr-put.ts";

/** herdr-core in memory: `a` and `b` in one tab of shop, `c` in till, and `d` in none. A label on one of `refuses` is not taken. */
function pc() {
  const labels = (space: string, tab: string) => ({ "ovis.workspace": space, "herdr.space": space, "herdr.tab": tab });
  const terminals = Object.entries({ a: labels("shop", "1"), b: labels("shop", "1"), c: labels("till", "2"), d: {} }).map(([address, labels]) => ({ address, state: "live", cwd: "/", labels: labels as Record<string, string>, records: {} }));
  const it = { document: { value: undefined as unknown, version: 0 }, refuses: [] as string[], ends: [] as string[] };
  const look = async (): Promise<Seen> => { return { ...arrange(structuredClone(terminals), null, ownLayout(it.document.value)), terminals: structuredClone(terminals), byApp: false, document: it.document }; };
  const ask = async (method: string, params: object): Promise<unknown> => {
    const { terminal, labels, value } = params as { terminal: string; labels: Record<string, string>; value: unknown };
    if (method === "doc.set") it.document = { value, version: it.document.version + 1 };
    if (method === "terminal.label") { if (it.ends.includes(terminal)) terminals.splice(terminals.findIndex(({ address }) => address === terminal), 1); if (it.ends.includes(terminal) || it.refuses.includes(terminal)) throw new Error("refused"); Object.assign(terminals.find(({ address }) => address === terminal)!.labels, labels); }
    return {};
  };
  const tabOf = async (pane: string) => (await look()).tabs.find(({ shape }) => panesIn(shape).includes(pane))!;
  return Object.assign(it, { look, tabOf, change: (change: Change) => changeCore(ask, look, async () => ({}), change).then(() => null, (error: Error) => error.message) });
}

it("says so where only a part of a tab went, and that nothing did where that is so", async () => {
  for (const wanted of ["put", "own_tab"] as const) for (const [refuses, says] of [[["b"], PART], [["a", "b"], "refused"], [[], null]] as const) {
    const here = pc(), from = (await here.tabOf("a")).id, to = (await here.tabOf("c")).id;
    here.refuses = [...refuses];
    expect(await here.change(wanted === "put" ? { do: "put", pane: "a", all: true, beside: "c", side: "left", from, in: to } : { do: "own_tab", pane: "a", all: true, workspace: "till", before: null, from })).toBe(says);
    // each is somewhere, and where nothing went it stands as it did
    expect((await here.look()).tabs.flatMap(({ shape }) => panesIn(shape)).sort()).toEqual(["a", "b", "c", "d"]);
    if (says === "refused") expect((await here.tabOf("a")).shape).toEqual((await here.tabOf("b")).shape);
  }
});

it("does not say that one went which ended meanwhile, but does of the others of its tab", async () => {
  for (const [ends, says] of [[["a", "b"], GONE], [["b"], null]] as const) {
    const here = pc(), from = (await here.tabOf("a")).id;
    here.ends = [...ends];
    expect(await here.change({ do: "own_tab", pane: "a", all: true, workspace: "till", before: null, from })).toBe(says);
  }
});

it("keeps the place of a terminal that was in no tab", async () => {
  const here = pc(), before = (await here.tabOf("c")).id;
  expect(await here.change({ do: "own_tab", pane: "d", workspace: "till", before, from: (await here.tabOf("d")).id })).toBeNull();
  const { workspaces, tabs } = await here.look();
  expect(workspaces.find(({ id }) => id === "till")!.tabs.map((id) => panesIn(tabs.find((tab) => tab.id === id)!.shape).join())).toEqual(["d", "c"]);
  expect((await here.tabOf("d")).fixed).toBeUndefined();
});
