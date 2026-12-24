import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentOf } from "../agents/index.ts";
import { Chats } from "./chats.ts";
import type { Runtime } from "./runtime.ts";

it("knows a conversation that nobody has begun, also under what is left of another one", async () => {
  const home = process.env["CLAUDE_CONFIG_DIR"] = mkdtempSync(join(tmpdir(), "chats-"));
  try {
    mkdirSync(join(home, "projects/-shop"), { recursive: true });
    writeFileSync(join(home, "projects/-shop/a.jsonl"), ["Fix the login", "The login works again."].map((text, at) => `${JSON.stringify({ type: at ? "assistant" : "user", uuid: `${at}`, message: { content: [{ type: "text", text }] } })}\n`).join(""));
    const head = " ▐▛███▛█   Claude Code v2.1.357\n▝▜██████▀  Opus 5.6", line = "──────────\n❯ \n──────────", said = "❯ Fix the login\n\n● The login works again.\n";
    let terminal = "", status: "idle" | "working" = "idle";
    const none = (): never => { throw new Error("Only looks"); };
    const chats = new Chats({
      kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, screen: none,
      state: async () => ({ agent: "claude", status, background: false, mark: status, since: 1 }),
      history: async () => terminal,
      running: async () => ({ folder: "/shop", processes: [], session: null }),
    });
    const found: unknown[] = [];
    for (const [shows, does] of [[[head, line], "idle"], [[head, said, line], "idle"], [[head, said, "$ claude", head, line], "idle"], [[head, line], "working"], [[head, "❯ 1. Yes, I trust this folder"], "idle"], [["$ claude"], "idle"], [[head, "❯ /compact\n  ⎿  Compacted", line], "idle"]] as const) {
      [terminal, status] = [shows.join("\n"), does];
      const { from, conversation, entries } = await chats.read("p");
      found.push([from, conversation !== null, entries.length]);
    }
    expect(found).toEqual([["record", false, 0], ["record", true, 2], ["record", false, 0], ["record", false, 0], ["screen", false, 1], ["screen", false, 1], ["screen", false, 1]]);
  } finally { rmSync(home, { recursive: true, force: true }); delete process.env["CLAUDE_CONFIG_DIR"]; }
});

it("keeps the conversation of an agent at work whose screen shows nothing of it only where the agent is known to stay in it, and its turn is not over", async () => {
  const home = process.env["CLAUDE_CONFIG_DIR"] = mkdtempSync(join(tmpdir(), "chats-")), claude = agentOf("claude")!, stays = claude.staysAtWork;
  try {
    const words = ["Fix the login", "The login works again."];
    mkdirSync(join(home, "projects/-shop"), { recursive: true });
    writeFileSync(join(home, "projects/-shop/a.jsonl"), words.map((text, at) => `${JSON.stringify({ type: at ? "assistant" : "user", uuid: `${at}`, message: { content: [{ type: "text", text }] } })}\n`).join(""));
    let terminal = "", background = false, status: "working" | "unknown" | "blocked" | "idle" = "working", mark = "1", processes: { pid: number; argv: string[] }[] = [];
    const none = (): never => { throw new Error("Only looks"); };
    const runtime: Runtime = {
      kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, screen: none,
      state: async () => ({ agent: "claude", status, background, mark, since: 1 }),
      history: async () => terminal,
      running: async () => ({ folder: "/shop", processes, session: null }),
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
    // after a start of ours in the middle of a long answer only the program itself tells; at rest the screen has the word
    if (process.platform !== "linux") return;
    const id = "11111111-2222-4333-8444-555555555555", start = readFileSync("/proc/self/stat", "utf8").split(") ").at(-1)!.split(" ")[19];
    const note = (more: object): void => writeFileSync(join(home, `sessions/${process.pid}.json`), JSON.stringify({ sessionId: id, procStart: start, ...more }));
    mkdirSync(join(home, "sessions"));
    writeFileSync(join(home, `projects/-shop/${id}.jsonl`), JSON.stringify({ type: "user", uuid: "0", message: { content: "Count to sixty" } }));
    note({});
    processes = [{ pid: 1, argv: ["claude.sh"] }, { pid: process.pid, argv: ["claude"] }];
    terminal = "Fifty nine of them are done\nand sixty is the last";
    const anew = new Chats(runtime), after: unknown[] = [];
    for (const says of ["unknown", "unknown", "working", "working", "blocked", "working", "idle"] as const) {
      [status, mark] = [says, `${after.length}`];
      after.push((await anew.find("p")).chat?.sure);
    }
    expect(after).toEqual([true, true, true, true, true, true, undefined]);
    // its note stays on the old conversation when that went on in the background; and it may be one of a dead process
    status = "working";
    for (const more of [{ parkedJobId: "1a2b3c4d" }, { procStart: "1" }]) {
      note(more);
      expect((await new Chats(runtime).find("p")).chat).toBeNull();
    }
  } finally {
    Object.assign(claude, { staysAtWork: stays });
    rmSync(home, { recursive: true, force: true });
  }
});
