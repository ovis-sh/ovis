import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentOf } from "../agents/index.ts";
import type { Pane } from "../protocol/v1.ts";
import { Chats } from "./chats.ts";
import { LIVE, until } from "./live.fixture.ts";
import type { Runtime } from "./runtime.ts";
import { Turns } from "./turns.ts";
import { change, conversations } from "./work.ts";

it("offers the conversations of a folder by what they were about, and says which is open", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "work-"))), before = process.env["CLAUDE_CONFIG_DIR"];
  process.env["CLAUDE_CONFIG_DIR"] = root;
  try {
    // Claude keeps both folders' conversations in one place
    const shop = join(root, "my-shop"), other = join(root, "my_shop"), place = join(root, "projects", shop.replace(/[^A-Za-z0-9]/g, "-"));
    for (const folder of [shop, other, place]) mkdirSync(folder, { recursive: true });
    const talk = (name: string, cwd: string, words: string | null, ...more: object[]) => writeFileSync(join(place, `${name}.jsonl`), [
      { type: "mode" }, ...words ? [{ type: "user", uuid: "1", cwd, message: { content: words } }] : [{ type: "system", uuid: "1", cwd }], ...more,
    ].map((line) => `${JSON.stringify(line)}\n`).join(""));
    talk("open", shop, "Fix the\nlogin");
    // its first lines are another conversation's, which it goes on from
    talk("named", shop, "Hello", { type: "custom-title", customTitle: "The old name", sessionId: "open" }, { type: "ai-title", aiTitle: "The checkout", sessionId: "named" });
    talk("silent", shop, null);
    talk("elsewhere", other, "Something else");
    const none = (): never => { throw new Error("Only looks"); };
    const pane: Pane = { kind: "pane", id: "p1", agent: { id: "claude", name: "Claude Code" }, status: "idle", folder: shop, title: "" };
    const runtime: Runtime = {
      kind: "herdr", type: none, open: none, change: none, watched: none, seen: none, screen: none,
      read: async () => ({ version: "1", workspaces: [], tabs: [], marks: new Map(), panes: [pane] }),
      state: async () => ({ agent: "claude", status: "idle", mark: "1", since: 1 }),
      history: async () => "Fix the\nlogin",
      running: async () => ({ folder: shop, processes: [], session: null }),
    };
    const found = (await conversations(runtime, new Chats(runtime), shop)).conversations;
    expect(found.map(({ agent, resume, title, pane }) => `${agent.id} ${resume}: ${title}, ${pane}`).toSorted()).toEqual(["claude named: The checkout, null", "claude open: Fix the login, p1"]);
  } finally {
    if (before === undefined) delete process.env["CLAUDE_CONFIG_DIR"]; else process.env["CLAUDE_CONFIG_DIR"] = before;
    rmSync(root, { recursive: true, force: true });
  }
});

for (const { name, here, start } of LIVE) it.skipIf(!here)(`${name}: opens a workspace in a folder, starts an agent in it, and closes all of it`, async () => {
  await using live = await start();
  const { runtime, root } = live, claude = agentOf("claude")!, own = { ...claude }, stays = new AbortController().signal;
  const shop = join(root, "shop");
  mkdirSync(shop);
  // what a shell works out itself was typed as a command, and nothing around it
  Object.assign(claude, { start: ({ resume }: { resume?: string }) => ["expr", "40", "+", resume ?? "0"] });
  try {
    const pane = (await change(runtime, { do: "new_workspace", folder: shop, start: { agent: "claude", resume: "2" } }, new Turns(), stays))!;
    await until(() => runtime.history(pane, 50), (text) => /^42$/m.test(text));
    const { workspaces, panes } = await runtime.read(), made = workspaces.find((workspace) => workspace.panes.includes(pane))!;
    expect([made.name, made.folder, panes.find(({ id }) => id === pane)?.folder]).toEqual(["shop", shop, shop]);
    const beside = (await change(runtime, { do: "new_tab", workspace: made.id, start: { agent: "claude" } }, new Turns(), stays))!;
    await until(() => runtime.history(beside, 50), (text) => /^40$/m.test(text));

    const said = (wanted: Parameters<typeof change>[1]) => change(runtime, wanted, new Turns(), stays).then(() => null, (error: Error) => error.message);
    expect(await said({ do: "new_workspace", folder: join(root, "nowhere") })).toContain("There is no folder");
    expect(await said({ do: "new_tab", workspace: made.id, start: { agent: "nobody" } })).toBe("Nobody knows how to start nobody");
    expect((await runtime.read()).workspaces.find(({ id }) => id === made.id)!.panes).toEqual([pane, beside]);
    // one that lost its access meanwhile starts nothing any more
    const over = new AbortController(), losing: Runtime = { ...runtime, type: (...typed) => { over.abort(new Error("no access")); return runtime.type(...typed); } };
    expect(await change(losing, { do: "new_tab", workspace: made.id, start: { agent: "claude" } }, new Turns(), over.signal).catch((error: Error) => error.message)).toMatch(/nothing was started.*no access/);
    const { workspaces: [now] } = await runtime.read(), lost = now!.panes.at(-1)!;
    await Bun.sleep(300);
    expect(await runtime.history(lost, 50)).not.toMatch(/40/);

    await change(runtime, { do: "close_workspace", workspace: made.id }, new Turns(), stays);
    await until(async () => (await runtime.read()).workspaces.every(({ id }) => id !== made.id));
  } finally { Object.assign(claude, own); }
}, 60_000);
