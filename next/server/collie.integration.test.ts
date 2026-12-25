import { closeSync, constants, mkdtempSync, openSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "bun:test";
import { createNext } from "./index.ts";
import type { Reading, Runtime } from "./runtime.ts";

const reading: Reading = {
  version: "test",
  workspaces: [{ kind: "workspace", id: "w", name: "Collie", panes: ["p"], tabs: ["t"] }],
  tabs: [{ kind: "tab", id: "t", name: null, shape: { pane: "p" }, alone: null }],
  panes: [{ kind: "pane", id: "p", agent: { id: "claude", name: "Claude Code" }, status: "idle", given: null, titled: "Collie", terminal: "p", folder: "/tmp" }],
  marks: new Map([["p", "0"]]),
};

const runtime = (): Runtime => {
  const none = (): never => { throw new Error("not used by this test"); };
  return { kind: "herdr", read: async () => reading, state: async () => ({ agent: "claude", status: "idle", mark: "0", since: null }), screen: async () => "", history: async () => "", running: async () => ({ folder: "/tmp", processes: [], session: null }), type: none, open: none, change: none, watched: async () => false, seen: async () => true };
};

function readPipe(fd: number): string {
  const bytes = Buffer.alloc(4_096);
  try { return bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, null)).toString(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "EAGAIN") return ""; throw error; }
}

it("exposes a Collie entity and routes its chat through the channel", async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-collie-integration-")), channelFolder = join(root, ".collie");
  Bun.spawnSync(["mkdir", "-p", channelFolder]);
  Bun.spawnSync(["mkfifo", join(channelFolder, "in")]);
  const pipe = openSync(join(channelFolder, "in"), constants.O_RDONLY | constants.O_NONBLOCK);
  const next = createNext(runtime(), null, null, undefined, undefined, undefined, { pane: "p", folder: channelFolder });
  try {
    const answer = (await next.fetch(new Request("http://pc/v1/events")))!;
    const first = JSON.parse(new TextDecoder().decode((await answer.body!.getReader().read()).value).replace(/^data: /, "").trim());
    expect(first.entities).toContainEqual({ kind: "collie", id: "collie", pane: "p", with: "claude", away: false });
    const request = crypto.randomUUID();
    const result = await next.fetch(new Request("http://pc/v1/panes/p/message", { method: "POST", body: JSON.stringify({ request, conversation: null, text: "hello", files: [] }) }));
    expect(await result!.json()).toEqual({ request, result: "delivered" });
    expect(JSON.parse(readPipe(pipe))).toMatchObject({ type: "user", message: { content: "hello" } });
  } finally { await next.stop(); closeSync(pipe); rmSync(root, { recursive: true, force: true }); }
});

it("creates the hidden pane only when the first Collie message is posted", async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-collie-lazy-")), channelFolder = join(root, ".collie"), commands: string[] = [];
  Bun.spawnSync(["mkdir", "-p", channelFolder]);
  let pipe: number | undefined;
  const base = runtime();
  const next = createNext({ ...base, change: async () => "p", type: async (_pane, input) => { if ("command" in input) { commands.push(input.command); Bun.spawnSync(["mkfifo", join(channelFolder, "in")]); pipe = openSync(join(channelFolder, "in"), constants.O_RDONLY | constants.O_NONBLOCK); } } }, null, null, undefined, undefined, undefined, { pane: null, folder: channelFolder });
  try {
    const first = (await next.fetch(new Request("http://pc/v1/events")))!;
    const initial = JSON.parse(new TextDecoder().decode((await first.body!.getReader().read()).value).replace(/^data: /, "").trim());
    expect(initial.entities).toContainEqual(expect.objectContaining({ kind: "collie", pane: null }));
    const request = crypto.randomUUID();
    const result = await next.fetch(new Request("http://pc/v1/collie", { method: "POST", body: JSON.stringify({ request, act: "wake", text: "hello" }) }));
    expect(await result!.json()).toEqual({ request, result: "delivered" });
    expect(commands).toHaveLength(1);
    expect(JSON.parse(readPipe(pipe!))).toMatchObject({ type: "user", message: { content: "hello" } });
  } finally { await next.stop(); if (pipe !== undefined) closeSync(pipe); rmSync(root, { recursive: true, force: true }); }
});

