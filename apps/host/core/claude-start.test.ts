import { describe, expect, it } from "bun:test";
import { ANOTHER_CLAUDE, createClaudeStart, TYPED_WHILE_CLAUDE_STARTED } from "./claude-start.ts";
import type { PendingItem } from "./pending.ts";

/** A launch's first message in a queue of its own, the conversation `now` in front, and why it was held. */
function first(processPid: number | null, own = false) {
  const item = { paneId: "p", message: { state: "queued" }, identity: { agent: "claude", terminalId: "t", session: null, processPid } } as unknown as PendingItem;
  let now = "A";
  const held: string[] = [];
  const start = createClaudeStart<null>({
    input: () => ({ typed: 0, sent: 0 }), own: async () => own, asks: async () => false, named: async () => true,
    conversation: () => now, launched: () => true, open: () => true, drain: () => {}, hold: (_item, fault) => { held.push(fault.code); },
  });
  start.begin(item, { typed: 0, sent: 0 });
  const identity = (session: string) => ({ agent: "claude", terminalId: "t", session, processPid: 7, claudeSelection: session, claudeSession: session });
  return { item, held, shows: (session: string) => { now = session; }, bind: (session: string) => start.bind(item, identity(session), null) };
}

describe("the conversation of a launch's first message", () => {
  it("is the first one its process names", async () => {
    const message = first(7);
    await message.bind("A");
    expect(message.item.identity).toMatchObject({ claudeSelection: "A", claudeSession: "A" });
    expect(message.held).toEqual([]);
  });

  it("is not one that followed another it was seen in, though nothing went into the pane through Ovis", async () => {
    const message = first(7);
    message.item.identity.claudeSession = "A";
    message.shows("B");
    // a read that another one overtook tells nothing
    await message.bind("A");
    expect(message.held).toEqual([]);
    await message.bind("B");
    expect(message.held).toEqual([TYPED_WHILE_CLAUDE_STARTED.code]);
    expect(message.item.identity).toMatchObject({ claudeRecovery: "B", claudeSession: "B", session: "B" });
    expect(message.item.identity.claudeSelection).toBeUndefined();
  });

  it.each([true, false])("needs the launch's own arguments where its process was not known as the launch answered: %p", async (own) => {
    const message = first(null, own);
    message.item.identity.processPid = 7;
    await message.bind("A");
    expect(message.held).toEqual(own ? [] : [ANOTHER_CLAUDE.code]);
    expect(message.item.identity).toMatchObject(own ? { claudeSelection: "A" } : { claudeRecovery: "A" });
  });
});
