import { expect, it, setSystemTime } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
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
    // after a start of ours in the middle of a long answer only the program itself tells, and at rest in a terminal that is too small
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
    expect(after).toEqual([true, true, true, true, true, true, true]);
    // its note stays on the old conversation when that went on in the background; and it may be one of a dead process
    status = "working";
    for (const more of [{ parkedJobId: "1a2b3c4d" }, { procStart: "1" }]) {
      note(more);
      expect((await new Chats(runtime).find("p")).chat).toBeNull();
    }
    // another agent writes the same at the same time, and has it in its record first
    note({});
    writeFileSync(join(home, "projects/-shop/a.jsonl"), terminal.split("\n").map((text, at) => `${JSON.stringify({ type: "assistant", uuid: `${at}`, message: { content: [{ type: "text", text }] } })}\n`).join(""));
    status = "working";
    expect((await anew.find("p")).chat?.record).toEndWith(`${id}.jsonl`);
    // at rest it may have gone on in that one, whatever its note says
    status = "idle";
    expect((await anew.find("p")).chat?.record).toEndWith("/a.jsonl");
    // but not where that is only a row or two of many
    writeFileSync(join(home, "projects/-shop/a.jsonl"), [...Array.from({ length: 10 }, (_, at) => `Something else, number ${at}, that is nowhere on this terminal`), ...terminal.split("\n")].map((text, at) => `${JSON.stringify({ type: "assistant", uuid: `${at}`, message: { content: [{ type: "text", text }] } })}\n`).join(""));
    expect((await anew.find("p")).chat).toMatchObject({ sure: true, record: expect.stringMatching(`${id}.jsonl$`) });
  } finally {
    Object.assign(claude, { staysAtWork: stays });
    rmSync(home, { recursive: true, force: true });
  }
});

it("follows an agent at work into the conversation it began, and into none that another pane is in", async () => {
  const home = process.env["CLAUDE_CONFIG_DIR"] = mkdtempSync(join(tmpdir(), "chats-")), old = "11111111-2222-4333-8444-555555555555";
  try {
    mkdirSync(join(home, "projects/-shop"), { recursive: true });
    const write = (name: string, at: number, ...words: string[]): void => {
      const path = join(home, `projects/-shop/${name}.jsonl`);
      writeFileSync(path, words.map((text, n) => `${JSON.stringify({ type: n % 2 ? "assistant" : "user", uuid: `${n}`, message: { content: [{ type: "text", text }] } })}\n`).join(""));
      utimesSync(path, at, at);
    };
    const none = (): never => { throw new Error("Only looks"); }, terminals: Record<string, string> = {};
    let status: "working" | "idle" = "working";
    const chats = new Chats({
      kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, screen: none,
      state: async () => ({ agent: "claude", status, mark: status, since: 1 }),
      history: async (pane) => terminals[pane]!,
      running: async (pane) => ({ folder: "/shop", processes: [{ pid: 2 ** 30, argv: pane === "p" ? ["claude", "--resume", old] : ["claude"] }], session: null }),
    }), of = async (pane: string): Promise<string | undefined> => /([^/\\]+)\.jsonl$/.exec((await chats.find(pane)).chat?.record ?? "")?.[1];
    write(old, 1, "Fix the login", "The login works again.");
    terminals["p"] = "Fix the login\nThe login works again.\n/clear\nWrite the invoice";
    expect(await of("p")).toBe(old);
    write("new", 2, "/clear", "", "Write the invoice", "The invoice is in out/invoice.pdf.");
    terminals["p"] += "\nThe invoice is in out/invoice.pdf.";
    expect(await of("p")).toBe("new");
    // another agent gives the same answer, and has it in its record first
    write("other", 3, "Write the invoice", "The invoice is in out/invoice.pdf.", "Write the reminder", "The reminder is in out/reminder.pdf.");
    terminals["q"] = "Write the invoice\nThe invoice is in out/invoice.pdf.\nWrite the reminder\nThe reminder is in out/reminder.pdf.";
    expect(await of("q")).toBe("other");
    terminals["p"] = terminals["q"]!;
    expect(await of("p")).toBe("new");
    // its turn is over after a while, and its own record not there yet; where that stays so, it did go to the other one
    setSystemTime(Date.now() + 4_000);
    expect(await of("p")).toBe("new");
    status = "idle";
    expect(await of("p")).toBe("new");
    expect((await chats.find("p")).chat?.sure).toBe(false);
    setSystemTime(Date.now() + 4_000);
    expect(await of("p")).toBe("other");

    // two begin with the same words, and each is taken for the other until they say something else
    status = "working";
    write("x", 6, "Read the plan and build it");
    write("y", 7, "Read the plan and build it");
    terminals["r"] = terminals["s"] = "Read the plan and build it";
    expect(await of("r")).toBe("y");
    write("x", 8, "Read the plan and build it");
    expect(await of("s")).toBe("x");
    write("x", 9, "Read the plan and build it", "The door comes first.");
    write("y", 9, "Read the plan and build it", "The window comes first.");
    terminals["r"] += "\nThe door comes first.";
    terminals["s"] += "\nThe window comes first.";
    for (const pane of ["r", "s", "r"]) await of(pane);
    expect([await of("r"), await of("s")]).toEqual(["x", "y"]);
  } finally { setSystemTime(); rmSync(home, { recursive: true, force: true }); }
});
