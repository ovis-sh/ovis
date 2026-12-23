import { expect, it } from "bun:test";
import { Event } from "../protocol/v1.ts";
import { arrange } from "./core.ts";
import { createNext } from "./index.ts";
import { List } from "./list.ts";
import type { Reading, Runtime } from "./runtime.ts";

const reading: Reading = {
  version: "1", workspaces: [{ kind: "workspace", id: "w", name: "shop", panes: ["p"] }],
  panes: [{ kind: "pane", id: "p", agent: { id: "claude", name: "Claude Code" }, status: "working", title: "Fix", folder: "/shop" }],
};
/** A runtime that shows what `now` holds, and does not answer while it holds null. */
function fake(now: { reading: Reading | null }): Runtime {
  return { kind: "herdr", read: async () => { if (now.reading === null) throw new Error("gone"); return now.reading; } };
}

it("keeps the list while the runtime does not answer, and says so", async () => {
  const now: { reading: Reading | null } = { reading };
  const list = new List(fake(now), "desk");
  const events: Event[] = [];
  const end = await list.listen((event) => events.push(event));
  now.reading = null;
  await list.refresh();
  expect(events[1]).toEqual({ type: "change", put: [expect.objectContaining({ kind: "pc", problem: "gone", workspaces: ["w"] })], gone: [] });
  now.reading = { ...reading, workspaces: [{ ...reading.workspaces[0]!, panes: [] }], panes: [] };
  await list.refresh();
  expect(events[2]).toMatchObject({ put: [{ kind: "pc", problem: null }, { kind: "workspace", panes: [] }], gone: ["pane:p"] });
  end();
});

it("ends the stream with the right to read it", async () => {
  let endRight = (): void => {};
  let released = false;
  const answer = await createNext(fake({ reading })).fetch(new Request("http://pc/v1/events"), (end) => { endRight = end; return () => { released = true; }; });
  const reader = answer!.body!.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  expect(Event.parse(JSON.parse(first.replace("data: ", "")))).toMatchObject({ type: "all" });
  endRight();
  expect(await reader.read()).toEqual({ done: true, value: undefined });
  expect(released).toBe(true);
});

it("orders herdr-core's terminals by the layout, a started one beside the one that started it, another machine's not at all", () => {
  const terminal = (address: string, more: object = {}) => ({ address, state: "live", cwd: `/${address}`, labels: {}, records: {}, ...more });
  const own = { workspaces: [{ id: "b", tabs: [{ root: { split: "right", first: { leaf: "t3" }, second: { leaf: "t2" } } }] }, { id: "a", tabs: [] }] };
  const terminals = [
    terminal("t1", { labels: { "herdr.space": "a", "ovis.workspace": "Shop" } }), terminal("t2", { labels: { "herdr.space": "b" } }), terminal("t3", { labels: { "herdr.space": "b" } }),
    terminal("t4", { parent: "t1" }), terminal("t5"), terminal("vps/t6"), terminal("t7", { state: "finished" }),
  ];
  const names = ({ workspaces }: Omit<Reading, "version">) => workspaces.map(({ name, panes }) => `${name}: ${panes.join(" ")}`);
  expect(names(arrange(terminals, {}, own))).toEqual(["t3: t3 t2", "Shop: t1 t4", "Other terminals: t5"]);
  // where the Herdr app arranges the core, its document says what is where
  const app = { spaces: [{ id: "x", name: "Mine", tabs: [{ root: { content: { terminal: "t5" } } }] }] };
  expect(names(arrange(terminals, app, own))).toEqual(["Mine: t5", "Shop: t1 t4", "t2: t2 t3"]);
});
