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
    let terminal = "", background = false, status: "working" | "unknown" | "idle" = "working", mark = "1";
    const none = (): never => { throw new Error("Only looks"); };
    const runtime: Runtime = {
      kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, screen: none,
      state: async () => ({ agent: "claude", status, background, mark, since: 1 }),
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
    // a long answer fills the screen, and herdr does not know for a while what the agent does
    Object.assign(claude, { staysAtWork: true });
    background = false;
    const chats = new Chats(runtime), found: string[] = [];
    terminal = words.join("\n");
    await chats.read("p");
    terminal = "The third paragraph.";
    for (const says of ["unknown", "working"] as const) {
      [status, mark] = [says, says];
      found.push((await chats.read("p")).from);
    }
    // so it says of one at rest too, which may go to another conversation
    for (const [says, shows] of [["idle", words.join("\n")], ["unknown", "Ask anything…"]] as const) {
      [status, mark, terminal] = [says, says, shows];
      found.push((await chats.read("p")).from);
    }
    expect(found).toEqual(["record", "record", "record", "screen"]);
    // one that may leave its conversation at work is known by the words that it tells itself
    chats.writes.set(join(home, "projects/-shop/a.jsonl"), "One reason.\n\nAnother reason.\n\nThe last reason.");
    terminal = "Another reason.\nThe last reason.";
    expect((await chats.read("p")).from).toBe("record");
  } finally {
    Object.assign(claude, { staysAtWork: stays });
    rmSync(home, { recursive: true, force: true });
  }
});
