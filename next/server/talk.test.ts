import { expect, it } from "bun:test";
import { join } from "node:path";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import type { Input, Runtime } from "./runtime.ts";
import { Talk } from "./talk.ts";

it("stops an agent also where the runtime does not know what it does, and does not call it stopped", async () => {
  const typed: Input[] = [];
  const none = (): never => { throw new Error("Nobody asks for this"); };
  const runtime: Runtime = {
    kind: "herdr", read: none, history: none, running: none, screen: async () => "",
    state: async () => ({ agent: "claude", status: "unknown", mark: "1", since: null }), type: async (_, input) => { typed.push(input); },
  };
  expect(await new Talk(runtime, new Questions(runtime), new Receipts(null)).stop("p", { request: "a" })).toEqual({ request: "a", result: "unclear" });
  expect(typed).toEqual([{ key: "esc" }]);
}, 10_000);

it("gives an agent at work the keys that queue a message, and those that stop it, one after the other", async () => {
  const screens = await Promise.all(["start", "draft"].map((name) => Bun.file(join(import.meta.dir, `../agents/opencode/recordings/2.2.2-${name}.ansi`)).text()));
  const typed: Input[] = [];
  const none = (): never => { throw new Error("Nobody asks for this"); };
  const runtime: Runtime = {
    kind: "herdr", read: none, history: none, running: none, screen: async () => screens[typed.length === 0 || typed.length > 2 ? 0 : 1]!,
    state: async () => ({ agent: "opencode", status: "working", mark: typed.length > 2 ? "2" : "1", since: null }), type: async (_, input) => { typed.push(input); },
  };
  const given = { request: "a", text: "and the tests", files: [], conversation: null };
  expect(await new Talk(runtime, new Questions(runtime), new Receipts(null)).message("p", given)).toEqual({ request: "a", result: "delivered" });
  expect(typed).toEqual([{ text: "and the tests" }, { key: "ctrl+x" }, { key: "enter" }]);
  typed.length = 0;
  await new Talk(runtime, new Questions(runtime), new Receipts(null)).stop("p", { request: "b" });
  expect(typed).toEqual([{ key: "esc" }, { key: "esc" }]);
}, 10_000);
