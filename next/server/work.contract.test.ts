import { expect, it } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { agentOf } from "../agents/index.ts";
import { LIVE, until } from "./live.fixture.ts";
import type { Runtime } from "./runtime.ts";
import { Turns } from "./turns.ts";
import { change } from "./work.ts";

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
