import { expect, it } from "bun:test";
import { Chats } from "./chats.ts";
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
  const chats = new Chats(runtime);
  expect(await new Talk(runtime, new Questions(runtime, chats), chats, new Receipts(null)).stop("p", { request: "a" })).toEqual({ request: "a", result: "unclear" });
  expect(typed).toEqual([{ key: "esc" }]);
}, 10_000);
