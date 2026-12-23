import { agentOf } from "../agents/index.ts";
import type { Entry, Pane } from "../protocol/v1.ts";
import type { Chats } from "./chats.ts";
import type { Runtime } from "./runtime.ts";

/** What the list tells of a pane besides what its runtime says. */
type More = Pick<Pane, "since" | "said" | "failed" | "suggestion">;

/**
 * So many readings after a change of its status a pane is looked at: a record gets its last line, and a suggestion is
 * there, some seconds after the turn. Then not again, so a list of panes at rest costs nothing.
 */
const LOOKS = 10;
/** So many are looked at together: a first list of a hundred must not hold up the next readings of the runtime. */
const TOGETHER = 8;

interface Known { status: Pane["status"]; agent: string; looks: number; looking: boolean; more: More }

/** Since when each agent is as it is, what it said last, whether an error ended its turn, and what it proposes: from its record and its screen. */
export class Rests {
  #known = new Map<string, Known>();
  #looking = 0;

  constructor(private readonly runtime: Runtime, private readonly chats: Chats) {}

  /** `panes` with what is known by now. Nothing waits for a look: the next reading tells what it saw. */
  of(panes: readonly Pane[]): Pane[] {
    for (const id of this.#known.keys()) if (!panes.some((pane) => pane.id === id)) this.#known.delete(id);
    const due: { pane: Pane; known: Known }[] = [];
    const told = panes.map((pane) => {
      const { id, agent, status } = pane;
      if (!agent) return pane;
      const before = this.#known.get(id);
      const known: Known = before?.status === status && before.agent === agent.id ? before : { status, agent: agent.id, looks: 0, looking: false, more: {} };
      this.#known.set(id, known);
      if (known.looks < LOOKS && !known.looking) due.push({ pane, known });
      return { ...pane, ...known.more };
    });
    // who was looked at least comes first
    for (const { pane, known } of due.sort((a, b) => a.known.looks - b.known.looks).slice(0, TOGETHER - this.#looking)) {
      known.looks += 1;
      known.looking = true;
      this.#looking += 1;
      // of a pane that ends just now nothing can be read
      void this.#look(pane).then((more) => { known.more = more; }, () => {}).finally(() => { known.looking = false; this.#looking -= 1; });
    }
    return told;
  }

  async #look({ id, agent, status }: Pane): Promise<More> {
    const resting = status === "idle" || status === "done", known = agentOf(agent!.id);
    const [state, entries, screen] = await Promise.all([this.runtime.state(id), this.chats.last(id), resting && known?.suggestion ? this.runtime.screen(id) : null]);
    const last = entries.findLast(({ type }) => type !== "files"), failed = resting && last?.type === "note" && last.failed === true;
    // a runtime that does not know since when: an agent works since it was written to, and rests since its last line
    const since = state?.since ?? (status === "working" ? entries.findLast(({ type }) => type === "user") : resting ? last : undefined)?.at;
    const said = resting ? lineOf(failed ? last : entries.findLast(({ type }) => type === "text")) : undefined;
    const suggestion = screen === null ? null : known!.suggestion!(screen);
    return { ...since ? { since } : {}, ...said ? { said } : {}, ...failed ? { failed } : {}, ...suggestion ? { suggestion } : {} };
  }
}

/** The last line of what was said, without its Markdown. */
const lineOf = (entry: Entry | undefined): string | undefined => entry && "text" in entry
  ? entry.text.replace(/^```[^]*?^```/gm, "").split("\n").map((line) => line.replace(/^\s*(?:#+|[-*+>]|\d+\.)\s+/, "").replace(/\*\*|__|`/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").trim()).findLast((line) => /[\p{L}\p{N}]/u.test(line))?.slice(0, 300)
  : undefined;
