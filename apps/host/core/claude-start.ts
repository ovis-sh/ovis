/**
 * A first message whose Claude is still starting (pending-launch.ts). Claude names its conversation in its own record as its
 * input box appears, after a folder-trust question, and nothing tells the queue of it: Herdr 1 can call the pane idle
 * before Claude is there at all. So the pane is looked at until Claude has named one, and what a person put into it
 * meanwhile is told apart from their answers to a question Claude asks as it starts.
 */
import { AGENT_NOT_STARTED_MESSAGE } from "../../../packages/protocol/submit-outcome.ts";
import type { PendingIdentity } from "../panes/pending-input.ts";
import type { PendingItem } from "./pending.ts";

/** What had gone into a pane when it was looked at: the person's typing, counted, and the ledger's number of its last write. */
export interface PaneInput { typed: number; write: number }

export const CLAUDE_START_POLL_MS = 250;
/** As long as a launch may take to bring its agent up (herdr's agent.start). A question Claude asks meanwhile does not count. */
export const CLAUDE_START_MS = 60_000;
/** Something went into the terminal before the message did: it may stand in Claude's box, or have started a turn. */
export const TYPED_WHILE_CLAUDE_STARTED = { code: "typed_while_waiting", message: "Something was typed in this terminal while Claude was starting. Check it there, then send this message" };
export const CLAUDE_NOT_STARTED = { code: "agent_not_ready", message: AGENT_NOT_STARTED_MESSAGE };

interface Start { from: PaneInput; asks: boolean; looks: Promise<unknown> }

/** Neither bound to a conversation nor shown one that a Send now could take: its Claude has named none so far. */
const unnamed = ({ identity }: PendingItem): boolean => identity.claudeSelection === undefined && identity.claudeRecovery === undefined;
const watched = new WeakSet<PendingItem>();
/** It goes by itself as soon as its Claude is there: a Send now has nothing to add. */
export const goesOnceStarted = (item: PendingItem): boolean => item.message.state === "queued" && watched.has(item) && unnamed(item);

export function createClaudeStart({ input, since, asks, named, conversation, launched, open, drain, hold, pollMs = CLAUDE_START_POLL_MS, startMs = CLAUDE_START_MS }: {
  input: (paneId: string) => PaneInput;
  /** the person's typing or a message of the composer went into the pane after `from` */
  since: (paneId: string, from: PaneInput) => boolean;
  /** the pane's screen shows a question of Claude's own */
  asks: (paneId: string) => Promise<boolean>;
  /** the Claude in front has named a conversation */
  named: (paneId: string) => Promise<boolean>;
  /** the conversation Claude had when it was last looked at, which other reads look at too */
  conversation: (paneId: string) => string | undefined;
  /** the message is for a Claude its own launch started */
  launched: (item: PendingItem) => boolean;
  /** the message still waits, or is held for a reason that does not end its launch */
  open: (item: PendingItem) => boolean;
  drain: (paneId: string) => void;
  hold: (item: PendingItem, fault: { code: string; message: string }) => void;
  pollMs?: number | undefined;
  startMs?: number | undefined;
}) {
  const starts = new WeakMap<PendingItem, Start>();

  /**
   * What went in while a question was up answered it: it was there at the last look, or is now. One look after another, so
   * none tells of a question that the next one saw answered.
   */
  function look(item: PendingItem, start: Start): Promise<boolean> {
    const looked = start.looks.then(async () => {
      const up = await asks(item.paneId);
      if (up || start.asks) start.from = input(item.paneId);
      start.asks = up;
      return up;
    });
    start.looks = looked.catch(() => {});
    return looked;
  }

  /** Nothing but answers to Claude's own questions went into the pane since its launch began. A screen that cannot be read tells no answer. */
  async function alone(item: PendingItem): Promise<boolean> {
    const start = starts.get(item);
    if (!start) return false;
    await look(item, start).catch(() => {});
    return !since(item.paneId, start.from);
  }

  /** The message is bound to no conversation of its launched Claude yet. */
  const unbound = (item: PendingItem): boolean => launched(item) && item.identity.claudeSelection === undefined;
  const starting = (item: PendingItem): boolean => launched(item) && open(item) && unnamed(item);

  return {
    unbound,

    /** There is no conversation yet to compare the message by, and none to type it into. */
    unnamed: (item: PendingItem): boolean => launched(item) && unnamed(item),

    /** `from`: the pane's input as its launch began. */
    begin(item: PendingItem, from: PaneInput): void { starts.set(item, { from, asks: false, looks: Promise.resolve() }); },

    /**
     * The first conversation the launched process itself names is the one the message was written for. Where something went
     * into the terminal before the message did (a `/clear`, a `/resume`, words of the person's own), that one is not proven
     * to be the first, or not empty any more: the message is held, and a Send now takes the conversation seen now.
     */
    async bind(item: PendingItem, identity: PendingIdentity): Promise<void> {
      if (!launched(item)) return;
      // asked also once it is bound: a question that is up now is known when its answer has gone in
      const untouched = await alone(item), selection = identity.claudeSelection;
      if (unbound(item)) {
        if (selection === undefined || item.identity.processPid == null || identity.processPid !== item.identity.processPid) return;
        // another look saw another conversation meanwhile: the next read says which
        if (conversation(item.paneId) !== selection) return;
        if (untouched && unnamed(item)) item.identity.claudeSelection = selection;
        else item.identity.claudeRecovery = selection;
      } else if (item.message.state !== "queued") return;
      if (!untouched) hold(item, TYPED_WHILE_CLAUDE_STARTED);
    },

    /** Looks at the pane until its Claude has named a conversation, then lets the queue go on. Once for each message. */
    watch(item: PendingItem): void {
      const start = starts.get(item);
      if (!start || watched.has(item) || !starting(item)) return;
      watched.add(item);
      const { paneId } = item;
      void (async () => {
        let until = Date.now() + startMs;
        while (Date.now() < until) {
          // a question waits for a person: it is looked at less often, and as long as it is up
          await Bun.sleep(start.asks ? pollMs * 4 : pollMs);
          if (!starting(item)) return;
          if (await look(item, start).catch(() => start.asks)) until = Date.now() + startMs;
          else if (await named(paneId).catch(() => false)) drain(paneId);
        }
        if (starting(item) && item.message.state === "queued") hold(item, CLAUDE_NOT_STARTED);
      })();
    },
  };
}

export type ClaudeStart = ReturnType<typeof createClaudeStart>;
