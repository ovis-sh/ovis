import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { collieFile } from "./collie-file.ts";
import { CollieBook, type Front } from "./collies.ts";
import { launchedAgent } from "./launched-agent.ts";

interface Tab { pane: string; terminal: string; workspace: string; pid: number | null; agent?: string }

let dir: string;
let file: string;
let tabs: Tab[];
let repos: Record<string, { repo_key: string; is_linked_worktree: boolean }>;
/** the runtime does not say what runs in front */
let silent: boolean;
/** what stands in front at the first reads, before the agent does */
let before: (Front | undefined)[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ovis-collies-"));
  file = join(dir, "collies.json");
  tabs = [];
  repos = {};
  silent = false;
  before = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const roster = (): SessionSnapshot => ({
  workspaces: ["w1", "w2", "w3"].map((id) => ({ workspace_id: id, ...(repos[id] && { worktree: repos[id] }) })),
  panes: tabs.map((tab) => ({ pane_id: tab.pane, terminal_id: tab.terminal, workspace_id: tab.workspace, agent: tab.pid === null ? null : tab.agent ?? "claude" })),
}) as unknown as SessionSnapshot;

/** An Ovis server on this PC: another one from the same folder is what a restart starts. */
const server = (stateDir: string | undefined = dir) => new CollieBook(collieFile(stateDir), { ...runtime, launched: (paneId) => launchedAgent(runtime, paneId, 4, 1) });
const runtime = {
  roster: async () => roster(),
  front: async (pane: { pane_id: string }): Promise<Front | undefined> => {
    if (before.length > 0) return before.shift();
    const pid = tabs.find((tab) => tab.pane === pane.pane_id)?.pid ?? null;
    return silent ? undefined : { pids: pid === null ? [] : [pid, pid + 1000], agent: pid, job: null };
  },
};

let made = 0;
const start = (workspace: string, agent_started = true) => async () => {
  made += 1;
  tabs.push({ pane: `p${made}`, terminal: `t${made}`, workspace, pid: agent_started ? 100 + made : null });
  return { pane_id: `p${made}`, agent_started };
};
const shown = async (book: CollieBook) => (await book.marked(roster())).collies;
const last = () => tabs.at(-1)!;

it("names the pane it called on every snapshot, a restarted server's too", async () => {
  const book = server();
  expect(await shown(book)).toEqual([]);
  await book.call("w1", start("w1"));
  expect(await shown(book)).toEqual([last().pane]);
  expect(await shown(server())).toEqual([last().pane]);
});

it("ends with its agent, and with another one in its place, the same kind too", async () => {
  const book = server();
  await book.call("w1", start("w1"));
  const tab = last();
  tab.pid = null;
  expect(await shown(book)).toEqual([]);
  tab.pid = 7;
  expect(await shown(book)).toEqual([]);
  expect(await shown(server())).toEqual([]);
});

it("follows its terminal to another pane, never a pane ID given out again", async () => {
  const book = server();
  await book.call("w1", start("w1"));
  const tab = last();
  const before = tab.pane;
  tab.pane = "moved";
  tabs.push({ pane: before, terminal: "other", workspace: "w1", pid: tab.pid });
  expect(await shown(book)).toEqual(["moved"]);
});

it("stays the Collie as its first worktree gives the workspace a repository, and is that repository's", async () => {
  const book = server();
  await book.call("w1", start("w1"));
  repos = { w1: { repo_key: "/r/.git", is_linked_worktree: false }, w2: { repo_key: "/r/.git", is_linked_worktree: true } };
  expect(await shown(book)).toEqual([last().pane]);
  await expect(book.call("w2", start("w2"))).rejects.toMatchObject({ code: "collie_exists" });
});

it("refuses a second one while the project has one, on a server started again too, and takes another once it ended", async () => {
  const book = server();
  await book.call("w1", start("w1"));
  const first = last();
  await expect(book.call("w1", start("w1"))).rejects.toMatchObject({ code: "collie_exists" });
  await expect(server().call("w1", start("w1"))).rejects.toMatchObject({ code: "collie_exists" });
  expect(tabs).toHaveLength(1);
  await book.call("w2", start("w2"));
  first.pid = null;
  await book.call("w1", start("w1"));
  expect(await shown(book)).toEqual([tabs[1]!.pane, tabs[2]!.pane]);
  // the one suspended before is in front again: its project has a Collie by now
  first.pid = 101;
  expect((await shown(book))!.includes(first.pane)).toBe(false);
});

it("starts one agent for two devices that call at once", async () => {
  const book = server();
  const answers = await Promise.allSettled([book.call("w1", start("w1")), book.call("w1", start("w1"))]);
  expect(answers.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
  expect(tabs).toHaveLength(1);
});

it("keeps nothing of an agent that did not start, and leaves the project free", async () => {
  const book = server();
  await book.call("w1", start("w1", false));
  expect(await shown(book)).toEqual([]);
  await expect(book.call("w1", async () => { throw new Error("no tab"); })).rejects.toThrow("no tab");
  await book.call("w1", start("w1"));
  expect(await shown(book)).toEqual([last().pane]);
});

it("keeps no agent whose process it could not read, so another one in its terminal is never taken for it", async () => {
  const book = server();
  silent = true;
  await book.call("w1", start("w1"));
  silent = false;
  last().pid = 7;
  expect(await shown(book)).toEqual([]);
  await book.call("w1", start("w1"));
  expect(await shown(book)).toEqual([last().pane]);
});

it("waits for its agent to stand in front, and takes no helper of the shell's startup file for it", async () => {
  const book = server();
  before = [undefined, { pids: [900], agent: null, job: 900 }, { pids: [900, 901], agent: null, job: 901 }];
  await book.call("w1", start("w1"));
  expect(before).toEqual([]);
  expect(await shown(book)).toEqual([last().pane]);
  expect(await shown(server())).toEqual([last().pane]);
});

it("takes the job of a launcher that names no agent once none came", async () => {
  const book = server();
  const launcher: Front = { pids: [20], agent: null, job: 20 };
  before = Array.from({ length: 5 }, () => launcher);
  await book.call("w1", start("w1"));
  // four reads: the snapshot below is the fifth
  expect(before).toEqual([launcher]);
  expect(await shown(book)).toEqual([last().pane]);
});

it("leaves the Collie as it was while the runtime does not say what runs", async () => {
  const book = server();
  await book.call("w1", start("w1"));
  silent = true;
  expect(await shown(book)).toEqual([last().pane]);
  await expect(book.call("w1", start("w1"))).rejects.toMatchObject({ code: "collie_exists" });
  silent = false;
  last().pid = null;
  expect(await shown(book)).toEqual([]);
  silent = true;
  expect(await shown(book)).toEqual([]);
});

it("shows one of a project whose other Collie was moved into it", async () => {
  const book = server();
  await book.call("w1", start("w1"));
  await book.call("w2", start("w2"));
  tabs[0]!.workspace = "w2";
  expect(await shown(book)).toEqual([tabs[1]!.pane]);
});

it("keeps the file a newer Ovis wrote, and a copy of one that cannot be read", async () => {
  const newer = JSON.stringify({ version: 2, collies: "another shape" });
  writeFileSync(file, newer);
  const book = server();
  await book.call("w1", start("w1"));
  expect(await shown(book)).toEqual([last().pane]);
  expect(readFileSync(file, "utf8")).toBe(newer);

  writeFileSync(file, "{ not JSON");
  await server().call("w2", start("w2"));
  expect(readFileSync(`${file}.bad`, "utf8")).toBe("{ not JSON");
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ version: 1, collies: [{ terminal: last().terminal, pid: last().pid }] });
});

it("keeps them in memory without a state folder", async () => {
  const book = new CollieBook(collieFile(undefined), { roster: async () => roster(), front: async () => ({ pids: [1], agent: 1, job: null }), launched: async (paneId) => ({ roster: roster(), pane: roster().panes.find(({ pane_id }) => pane_id === paneId)!, pid: 1 }) });
  await book.call("w1", start("w1"));
  expect(await shown(book)).toEqual([last().pane]);
});
