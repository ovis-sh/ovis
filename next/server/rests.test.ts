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
async function told(entries: Entry[], status: Pane["status"], since?: number): Promise<Pane> {
  const rests = new Rests({ screen: async () => suggesting } as unknown as Runtime, { last: async () => entries } as unknown as Chats);
  return (await rests.of([{ ...pane, status, ...since ? { since } : {} }], new Map([["p", "1"]])))[0]!;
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

it("tells the new last words of an agent that worked while nobody was there, and keeps those of one that was read", async () => {
  let words = "", looks = 0;
  const rests = new Rests({ screen: async () => "" } as unknown as Runtime, { last: async () => { looks++; return words ? [asked, { ...said, text: words }] : [asked]; } } as unknown as Chats);
  const now = async (status: Pane["status"], mark: string): Promise<string | undefined> => (await rests.of([{ ...pane, status }], new Map([["p", mark]])))[0]!.said;
  // its record does not have them yet
  expect(await now("done", "1")).toBeUndefined();
  words = "One";
  await now("done", "1");
  // only a first look is waited for
  await Bun.sleep(0);
  expect(await now("done", "1")).toBe("One");
  words = "Two";
  // it rested before anybody asked, so it is not looked at again
  expect([await now("idle", "1"), looks]).toEqual(["One", 2]);
  expect(await now("idle", "2")).toBe("Two");
});

it("tells the last words of all with the first list, and waits not long for one that does not answer", async () => {
  const panes = Array.from({ length: 30 }, (_, at): Pane => ({ ...pane, id: `p${at}`, status: "idle" }));
  const rests = new Rests({ screen: async () => "" } as unknown as Runtime, { last: async (id: string) => { await (id === "p3" ? new Promise(() => {}) : Bun.sleep(5)); return [said]; } } as unknown as Chats);
  const list = await rests.of(panes, new Map(panes.map(({ id }) => [id, "1"])));
  expect(list.filter(({ said: words }) => !words).map(({ id }) => id)).toEqual(["p3"]);
});

it("keeps what somebody looked at, also after a restart, until the agent worked again", async () => {
  const folder = mkdtempSync(join(tmpdir(), "seen-"));
  const runtime = { screen: async () => "", seen: async () => false } as unknown as Runtime;
  let entries = [asked, said], mark = 0, was: Pane["status"] | undefined;
  const start = (): Rests => new Rests(runtime, { last: async () => entries } as unknown as Chats, join(folder, "seen.json"));
  let rests = start();
  const status = async (now: Pane["status"]): Promise<Pane["status"]> => {
    if (now !== was) mark++;
    was = now;
    return (await rests.of([{ ...pane, status: now }], new Map([["p", `${mark}`]])))[0]!.status;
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
