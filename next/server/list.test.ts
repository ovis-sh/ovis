import { expect, it, setSystemTime } from "bun:test";
import { join } from "node:path";
import { Event, type Pane } from "../protocol/v1.ts";
import { arrange } from "./core.ts";
import { createNext } from "./index.ts";
import { List } from "./list.ts";
import { type Reading, type Runtime, titleOf } from "./runtime.ts";

const reading: Reading = {
  version: "1", workspaces: [{ kind: "workspace", id: "w", name: "shop", panes: ["p"] }],
  panes: [{ kind: "pane", id: "p", agent: { id: "claude", name: "Claude Code" }, status: "working", title: "Fix", folder: "/shop" }],
  marks: new Map([["p", "1"]]),
};
/** A runtime that shows what `now` holds, and does not answer while it holds null. */
function fake(now: { reading: Reading | null }): Runtime {
  const none = (): never => { throw new Error("The list only reads"); };
  return { kind: "herdr", read: async () => { if (now.reading === null) throw new Error("gone"); return now.reading; }, state: none, screen: none, history: none, type: none, running: none, open: none, watched: none, seen: none };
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

it("shows the question of an agent that has just started, while the runtime does not know yet that it waits", async () => {
  const screen = await Bun.file(join(import.meta.dir, "../agents/claude/recordings/2.1.356-trust.txt")).text();
  const panes = [{ ...reading.panes[0]!, status: "unknown" as const }];
  const runtime: Runtime = { ...fake({ reading: { ...reading, panes } }), state: async () => ({ agent: "claude", status: "unknown", mark: "1", since: null }), screen: async () => screen };
  const list = new List(runtime, "desk");
  await list.refresh();
  expect(list.all()).toMatchObject({ entities: [{ kind: "pc" }, { kind: "workspace" }, { kind: "pane" }, { kind: "question", pane: "p", options: [{ label: expect.stringMatching(/^No/) }, { label: expect.stringMatching(/^Yes/) }] }] });
});

it("tells an agent as working that the runtime calls blocked for a question it goes on without", async () => {
  const screen = await Bun.file(join(import.meta.dir, "../agents/codex/recordings/0.179.0-aside.ansi")).text();
  const panes = [{ ...reading.panes[0]!, agent: { id: "codex", name: "Codex" }, status: "blocked" as const }];
  const list = new List({ ...fake({ reading: { ...reading, panes } }), state: async () => ({ agent: "codex", status: "blocked", mark: "1", since: null }), screen: async () => screen }, "desk");
  await list.refresh();
  expect(list.all()).toMatchObject({ entities: [{ kind: "pc" }, { kind: "workspace" }, { kind: "pane", status: "working" }] });
});

it("shows a dialog that a message opened, however long the agent worked before, also when nobody listened meanwhile", async () => {
  let screen = "", looks = 0;
  const now = { reading };
  const runtime: Runtime = { ...fake(now), state: async () => ({ agent: "claude", status: "working", mark: "1", since: null }), screen: async () => { looks++; return screen; } };
  const list = new List(runtime, "desk");
  await list.refresh();
  expect(looks).toBe(0);
  list.expect("p");
  await list.refresh();
  screen = await Bun.file(join(import.meta.dir, "../agents/claude/recordings/2.1.356-trust.txt")).text();
  now.reading = { ...reading, panes: [{ ...reading.panes[0]!, status: "idle" }] };
  try {
    setSystemTime(Date.now() + 60_000);
    await list.refresh();
  } finally { setSystemTime(); }
  expect(list.all()).toMatchObject({ entities: [{}, {}, {}, { kind: "question", pane: "p" }] });
});

it("shows a dialog in which an agent waits that the runtime calls at rest, also one from before anybody listened", async () => {
  const dialog = await Bun.file(join(import.meta.dir, "../agents/agy/recordings/1.5.19-edit-file.txt")).text();
  let status: "idle" | "working" = "idle", screen: string | null = "Done", looks = 0, up = true;
  const panes = (): Reading["panes"] => [{ ...reading.panes[0]!, agent: { id: "agy", name: "Antigravity" }, status }];
  const runtime: Runtime = {
    ...fake({ reading }), read: async () => { if (!up) throw new Error("gone"); return { ...reading, panes: panes() }; }, state: async () => ({ agent: "agy", status, mark: status, since: null }),
    screen: async () => { looks++; if (screen === null) throw new Error("busy"); return screen; },
  };
  const asks = async (list: List): Promise<boolean> => { await list.refresh(); return JSON.stringify(list.all()).includes('"kind":"question"'); };
  // one that rests without a dialog costs one look and no more
  const calm = new List(runtime, "desk");
  (await calm.listen(() => {}))();
  for (let times = 0; times < 4; times++) await calm.refresh();
  expect(looks).toBe(1);

  const list = new List(runtime, "desk");
  // read for an answer into another pane, while nobody listens
  await list.refresh();
  await list.refresh();
  screen = null;
  const end = await list.listen(() => {});
  expect(await asks(list)).toBe(false);
  screen = dialog;
  expect(await asks(list)).toBe(true);
  [status, screen] = ["working", "Reading"];
  expect(await asks(list)).toBe(false);
  // it comes to rest a moment before its dialog is drawn
  status = "idle";
  expect(await asks(list)).toBe(false);
  screen = dialog;
  expect(await asks(list)).toBe(true);
  end();

  up = false;
  const early = new List(runtime, "desk"), over = await early.listen(() => {});
  up = true;
  expect(await asks(early)).toBe(true);
  over();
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

it("tells a device that may only look that it is one", async () => {
  const told = async (types: boolean): Promise<unknown> => {
    const reader = (await createNext(fake({ reading })).fetch(new Request("http://pc/v1/events"), undefined, null, types))!.body!.getReader();
    const { watch } = Event.parse(JSON.parse(new TextDecoder().decode((await reader.read()).value).replace("data: ", ""))) as { watch?: true };
    await reader.cancel();
    return watch;
  };
  expect([await told(false), await told(true)]).toEqual([true, undefined]);
});

it("listens to nothing once the right to read ended, even before the first event", async () => {
  let released = false;
  const list = new List(fake({ reading }), "desk");
  const stopped = Promise.withResolvers<void>();
  const listen = list.listen.bind(list);
  list.listen = async (listener) => { const stop = await listen(listener); return () => { stop(); stopped.resolve(); }; };
  const answer = await createNext(fake({ reading }), null, null, undefined, undefined, list).fetch(new Request("http://pc/v1/events"), (end) => { end(); return () => { released = true; }; });
  await stopped.promise;
  expect(await answer!.body!.getReader().read()).toEqual({ done: true, value: undefined });
  expect(released).toBe(true);
});

it("keeps nothing for a reader that fell behind, and tells it everything afresh", async () => {
  const now: { reading: Reading | null } = { reading };
  const list = new List(fake(now), "desk");
  const reader = (await createNext(fake(now), null, null, undefined, undefined, list).fetch(new Request("http://pc/v1/events")))!.body!.getReader();
  const next = async (): Promise<unknown> => Event.parse(JSON.parse(new TextDecoder().decode((await reader.read()).value).replace("data: ", "")));
  const title = (words: string): Promise<void> => { now.reading = { ...reading, panes: [{ ...reading.panes[0]!, title: words }] }; return list.refresh(); };
  expect(await next()).toMatchObject({ type: "all" });
  for (const words of ["One", "Two", "Three"]) await title(words);
  expect(await next()).toMatchObject({ type: "all", entities: [{ kind: "pc" }, { kind: "workspace" }, { title: "Three" }] });
  await title("Four");
  expect(await next()).toMatchObject({ type: "change", put: [{ title: "Four" }] });
  await reader.cancel();
});

it("orders herdr-core's terminals by the layout, a started one beside the one that started it, another machine's not at all", () => {
  const terminal = (address: string, more: object = {}) => ({ address, state: "live", cwd: `/${address}`, labels: {}, records: {}, ...more });
  const own = { workspaces: [{ id: "b", tabs: [{ root: { split: "right", first: { leaf: "t3" }, second: { leaf: "t2" } } }] }, { id: "a", tabs: [] }] };
  const terminals = [
    terminal("t1", { labels: { "herdr.space": "a", "ovis.workspace": "Shop" } }), terminal("t2", { labels: { "herdr.space": "b" } }), terminal("t3", { labels: { "herdr.space": "b" } }),
    terminal("t4", { parent: "t1" }), terminal("t5"), terminal("vps/t6"), terminal("t7", { state: "finished" }),
  ];
  const names = ({ workspaces }: Omit<Reading, "version">) => workspaces.map(({ id, name, panes }) => `${id} ${name}: ${panes.join(" ")}`);
  expect(names(arrange(terminals, {}, own))).toEqual(["b t3: t3 t2", "a Shop: t1 t4", "hc-other Other terminals: t5"]);
  // where the Herdr app arranges the core, its document says what is where
  const app = { spaces: [{ id: "x", name: "Mine", tabs: [{ root: { content: { terminal: "t5" } } }] }] };
  expect(names(arrange(terminals, app, own))).toEqual(["x Mine: t5", "a Shop: t1 t4", "b t2: t2 t3"]);
});

it("tells which checkout a herdr-core workspace is on, from its terminals' labels, else the folder it was opened in", () => {
  const checkout = { repo_key: "/shop/.git", checkout_path: "/trees/retry", is_linked_worktree: true };
  const terminal = (address: string, labels: Record<string, string>) => ({ address, state: "live", cwd: `/${address}`, labels, records: {}, foreground: { cwd: "/elsewhere" } });
  const { workspaces } = arrange([terminal("t1", { "herdr.space": "a" }), terminal("t2", { "herdr.space": "a", "ovis.worktree": JSON.stringify(checkout) }), terminal("t3", { "herdr.space": "b", "ovis.worktree": "{" }), terminal("t4", {})], {}, {});
  expect(workspaces.map(({ id, folder, repo }) => [id, folder, repo])).toEqual([["a", "/trees/retry", { id: "/shop/.git", linked: true }], ["b", "/t3", undefined], ["hc-other", undefined, undefined]]);
});

it("shows a herdr-core turn as finished until somebody looked, on whichever client", () => {
  const status = (turn: number, labels: Record<string, string>) =>
    arrange([{ address: "t1", state: "live", cwd: "/", turn, labels, status: { app: "claude", state: "idle" }, records: {} }], {}, {}, new Map([["t1", 1]])).panes[0]!.status;
  expect([status(1, {}), status(2, {}), status(2, { "herdr.seen": "2" }), status(3, { "herdr.seen": "2" }), status(2, { "herdr.seen": "2x" })]).toEqual(["idle", "done", "idle", "done", "done"]);
});

it("takes an agent that says its commands still run as one at work in the background, and the same words of another as nothing", () => {
  const read = (app: string, msg?: string): unknown => {
    const [{ status, background, since }] = arrange([{ address: "t1", state: "live", cwd: "/", labels: {}, status: { app, state: "working", msg }, status_ms: 5, records: {} }], {}, {}).panes as [Pane];
    return { status, background, since };
  };
  expect(read("claude-code", "2 shells still running")).toEqual({ status: "working", background: true });
  for (const said of [read("claude-code"), read("claude-code", "Fixing the login"), read("codex", "2 shells still running")]) expect(said).toEqual({ status: "working", since: 5 });
});

it("calls an agent by what it works on, and by its folder while only its shell has named the terminal", () => {
  const titled = (said: string) => titleOf(null, { id: "claude", name: "Claude Code" }, said, "/home/sam/shop");
  expect(["✳ Fix the login", "/review the login", "sam@desk: ~/shop", "~/shop", "/home/sam/shop", "/srv/old", ""].map(titled)).toEqual(["Fix the login", "/review the login", "shop", "shop", "shop", "shop", "shop"]);
});
