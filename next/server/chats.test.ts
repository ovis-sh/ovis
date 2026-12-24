import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentOf } from "../agents/index.ts";
import { Chats } from "./chats.ts";
import type { Runtime } from "./runtime.ts";

it("keeps the conversation of an agent at work whose screen shows nothing of it only where the agent is known to stay in it, and its turn is not over", async () => {
  const home = process.env["CLAUDE_CONFIG_DIR"] = mkdtempSync(join(tmpdir(), "chats-")), claude = agentOf("claude")!, stays = claude.staysAtWork;
  try {
    const words = ["Fix the login", "The login works again."];
    mkdirSync(join(home, "projects/-shop"), { recursive: true });
    writeFileSync(join(home, "projects/-shop/a.jsonl"), words.map((text, at) => `${JSON.stringify({ type: at ? "assistant" : "user", uuid: `${at}`, message: { content: [{ type: "text", text }] } })}\n`).join(""));
    let terminal = "", background = false;
    const none = (): never => { throw new Error("Only looks"); };
    const runtime: Runtime = {
      kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, screen: none,
      state: async () => ({ agent: "claude", status: "working", background, mark: "1", since: 1 }),
      history: async () => terminal,
      running: async () => ({ folder: "/shop", processes: [], session: null }),
    };
    for (const [known, over, from] of [[true, false, "record"], [true, true, "screen"], [undefined, false, "screen"]] as const) {
      Object.assign(claude, { staysAtWork: known });
      background = over;
      const chats = new Chats(runtime);
      terminal = words.join("\n");
      expect((await chats.read("p")).from).toBe("record");
      terminal = "Ask anything…";
      expect([known, over, (await chats.read("p")).from]).toEqual([known, over, from]);
    }
  } finally {
    Object.assign(claude, { staysAtWork: stays });
    rmSync(home, { recursive: true, force: true });
  }
});
