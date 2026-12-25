import type { Pane } from "../protocol/v1.ts";
import type { Chats } from "./chats.ts";

/** So long a name is, of a message that may have many lines. */
const LONG = 80;
/** So often, and at most so many times after each change of its status, one is asked for that has none yet: a record gets its first line some seconds after the agent got the message. */
const AGAIN_MS = 3_000, LOOKS = 6;
/** So many are asked for together: a first list may have a hundred. */
const TOGETHER = 4;

interface Known { terminal: string; mark: string; title: string | null; looks: number; at: number }

/**
 * What agents are called that no person has given a name to, and that give their terminal none either: as the record of their
 * conversation calls it, or by the first words said there. Else all in one folder have the same name.
 */
export class Called {
  #known = new Map<string, Known>();
  #asking = 0;

  constructor(private readonly chats: Pick<Chats, "called">) {}

  /** `panes`, those of them named that `bare` has, by the terminal each is in. It waits for nothing: what is found is there at the next reading. */
  of(panes: readonly Pane[], bare: ReadonlyMap<string, string>, marks: ReadonlyMap<string, string>): Pane[] {
    for (const id of this.#known.keys()) if (!bare.has(id)) this.#known.delete(id);
    return panes.map((pane) => {
      const { id, agent, status } = pane, at = bare.get(id);
      if (at === undefined || !agent) return pane;
      const terminal = `${agent.id} ${at}`, mark = marks.get(id) ?? status, before = this.#known.get(id), same = before?.terminal === terminal;
      // the next conversation in it may begin with any change of its status. Until that is read it is called as before
      const known: Known = same && before.mark === mark ? before : { terminal, mark, title: same ? before.title : null, looks: 0, at: 0 };
      this.#known.set(id, known);
      if (known.looks < (known.title === null ? LOOKS : 1) && Date.now() - known.at >= AGAIN_MS && this.#asking < TOGETHER) void this.#ask(id, known);
      return known.title === null ? pane : { ...pane, title: known.title };
    });
  }

  async #ask(id: string, known: Known): Promise<void> {
    known.looks += 1;
    known.at = Date.now();
    this.#asking += 1;
    let title: string | null = null;
    try { title = await this.chats.called(id); } catch { /* of a pane that ends just now nothing can be read */ } finally { this.#asking -= 1; }
    if (title) known.title = title.length > LONG ? `${title.slice(0, LONG).replace(/\s+\S*$/, "")}…` : title;
  }
}
