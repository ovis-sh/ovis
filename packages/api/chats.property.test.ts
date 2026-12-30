import { afterAll, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Claim } from "../agents/agent.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import { Chats } from "./chats.ts";
import type { Runtime } from "./runtime.ts";

const root = mkdtempSync(join(tmpdir(), "chats-dsh-")), FIRST = Bun.stripANSI(readFileSync(new URL("../agents/dsh-tui/recordings/0.19.0-draft-empty.ansi", import.meta.url), "utf8"));
afterAll(() => rmSync(root, { recursive: true }));

let made = 0;
/** A conversation of DeepSeek Harness in which so many messages were answered: its log, and the screen of that. */
function conversation(name: string, messages: number): { log: string; said: string[]; screen: string } {
  const folder = join(root, String(++made)), log = join(folder, "session.v4.jsonl"), said = Array.from({ length: messages }, (_, at) => [`Bake ${name} number ${at}`, `The ${name} ${at} is in the oven.`]).flat();
  mkdirSync(folder);
  const rows = [{ type: "session", version: 4, id: String(made), cwd: "/shop", delegationDepth: 0 }, ...said.map((text, at) => at % 2
    ? { type: "assistant/message", seq: at, time: at, data: { message: { role: "assistant", content: [{ type: "text", text }] } } } : { type: "user/message", seq: at, time: at, data: { source: { kind: "user" }, content: [{ type: "text", text }] } })];
  writeFileSync(log, rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
  const box = "─".repeat(70);
  return { log, said, screen: [...said.flatMap((text, at) => [`  ${at % 2 ? "●" : "❯"} ${text}`, ""]), `  ╭${box}╮`, `  │ ❯${" ".repeat(68)}│`, `  ╰${box}╯`, "   deepseek-flash · max · shop"].join("\n") };
}

it("shows the conversation that a DeepSeek Harness is in, also once it has let go of that one's lock, and an empty one where somebody began anew (#2453)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom("speaks" as const, "rests" as const, "begins anew" as const), { minLength: 1, maxLength: 8 }), async (story) => {
    let claim: Claim = undefined, terminal = FIRST, looks = 0, said: string[] = [], had: string | undefined;
    const chats = new Chats({
      kind: "herdr", state: async () => ({ agent: "dsh-tui", status: "idle", mark: String(looks), since: 1 }), history: async () => terminal, screen: async () => terminal,
      running: async () => ({ folder: "/shop", processes: [{ pid: 7, argv: ["node"] }], session: null, held: () => claim }),
    } as Partial<Runtime> as Runtime);
    for (const happens of ["begins anew" as const, ...story]) {
      looks++;
      if (happens === "speaks") { const one = conversation(`loaf${looks}`, 2); claim = had = one.log; ({ said, screen: terminal } = one); }
      // a new conversation has no log before something is said in it, and its program holds no lock then
      if (happens === "begins anew") { terminal = FIRST; said = []; }
      if (happens !== "speaks") claim = had && { among: [had] };
      const { from, entries } = await chats.read("p");
      expect([happens, from, entries.flatMap((entry) => "text" in entry ? [entry.text] : [])]).toEqual([happens, "record", said]);
    }
  }), { numRuns: 40, examples: [[["speaks", "rests", "begins anew", "speaks"]]] });
});
