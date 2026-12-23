import { expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Entry, Pane } from "../protocol/v1.ts";
import type { Chats } from "./chats.ts";
import { Rests } from "./rests.ts";
import type { Runtime } from "./runtime.ts";

const pane: Pane = { kind: "pane", id: "p", agent: { id: "claude", name: "Claude Code" }, status: "working", title: "Fix", folder: "/shop" };
const suggesting = await Bun.file(join(import.meta.dir, "../agents/claude/recordings/2.1.311-suggestion-119.ansi")).text();
/** What the list tells of the pane once it was looked at. */
async function told(entries: Entry[], status: Pane["status"], since: number | null = null): Promise<Pane> {
  const runtime = { state: async () => ({ agent: "claude", status, mark: "1", since }), screen: async () => suggesting } as unknown as Runtime;
  const rests = new Rests(runtime, { last: async () => entries } as unknown as Chats);
  const now = { ...pane, status };
  expect(rests.of([now])).toEqual([now]);
  await Bun.sleep(0);
  return rests.of([now])[0]!;
}
const asked: Entry = { type: "user", id: "1", at: 1_000, text: "Fix it", files: [] };
const said: Entry = { type: "text", id: "2", at: 2_000, text: "I looked.\n\n- **Done**: see [the test](a.ts)\n\n```sh\nrm x\n```\n" };

it("tells since when an agent rests, its last words and what it proposes", async () => {
  expect(await told([asked, said], "idle")).toEqual({ ...pane, status: "idle", since: 2_000, said: "Done: see the test", suggestion: expect.stringMatching(/\w/) });
  expect(await told([asked, said], "idle", 3_000)).toMatchObject({ since: 3_000 });
});

it("tells of an agent at work only since when: its words are not the last ones yet", async () => {
  expect(await told([asked, said], "working")).toEqual({ ...pane, since: 1_000 });
});

it("says that an error ended the turn, and with which words", async () => {
  expect(await told([asked, said, { type: "note", id: "3", at: 4_000, text: "API Error: 529 overloaded", failed: true }], "idle")).toMatchObject({ since: 4_000, failed: true, said: "API Error: 529 overloaded" });
  expect(await told([asked, said, { type: "note", id: "3", at: 4_000, text: "Compacted" }], "idle")).not.toHaveProperty("failed");
});

it("keeps what somebody looked at, also after a restart, until the agent worked again", async () => {
  const folder = mkdtempSync(join(tmpdir(), "seen-"));
  const runtime = { state: async () => null, screen: async () => "", seen: async () => false } as unknown as Runtime;
  let entries = [asked, said];
  const start = (): Rests => new Rests(runtime, { last: async () => entries } as unknown as Chats, join(folder, "seen.json"));
  let rests = start();
  const status = async (now: Pane["status"]): Promise<Pane["status"]> => {
    rests.of([{ ...pane, status: now }]);
    await Bun.sleep(0);
    return rests.of([{ ...pane, status: now }])[0]!.status;
  };
  try {
    expect(await status("done")).toBe("done");
    await rests.seen("p", 1_000);
    expect(await status("done")).toBe("done");
    await rests.seen("p", 2_000);
    expect(await status("done")).toBe("idle");
    rests = start();
    expect(await status("done")).toBe("idle");
    expect(await status("working")).toBe("working");
    entries = [...entries, { ...said, id: "3", at: 5_000 }];
    expect(await status("done")).toBe("done");
  } finally { rmSync(folder, { recursive: true }); }
});
