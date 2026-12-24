import type { Agent, Asked, Screen } from "../agents/agent.ts";
import { agentOf, sameQuestion } from "../agents/index.ts";
import type { Question, Status } from "../protocol/v1.ts";
import type { Chats } from "./chats.ts";
import type { Runtime, State } from "./runtime.ts";

/** One look at a pane with an agent: all of it from one moment. */
export interface Look {
  state: State;
  agent: Agent | undefined;
  screen: Screen;
  /** What it asks; without options and `write` where only its terminal shows that. */
  question: Question | null;
}

/** For a dialog that only the terminal can show: the person is told that there is one. */
const UNREADABLE: Asked = { text: "", about: null, options: [], many: false, write: false };

/** What a runtime says of an agent when it sees neither work nor a question. */
const OVERLOOKED: ReadonlySet<Status> = new Set(["idle", "done", "unknown"]);

/** Whether two questions read the same: one asked again, or still the same one. */
export const alike = (one: Question, other: Question): boolean =>
  JSON.stringify([one.text, one.about, one.options]) === JSON.stringify([other.text, other.about, other.options]);

/** For so many questions it is remembered what became of them. */
const KEPT = 1_000;
function keep<T>(map: Map<string, T>, id: string, value: T): void {
  map.set(id, value);
  if (map.size > KEPT) map.delete(map.keys().next().value!);
}

/**
 * The questions on the screens of the agents. A question's id says which time it was asked: it is made of the runtime's
 * mark, which moves on with every change of the status, and of what the dialog says. So the same dialog asked again is
 * another question, and a question keeps its id when Ovis starts again.
 */
export class Questions {
  /** How often an answer was handed in to a dialog that looks like this one and has this mark: what stands there then is another question. */
  #answered = new Map<string, number>();
  /** When each was seen here first. */
  #seen = new Map<string, number>();
  /** By pane, the dialog of the last look, and the mark it was first seen with. */
  #last = new Map<string, { mark: string; first: string; asked: Asked; overlooked: boolean }>();

  constructor(private readonly runtime: Runtime, private readonly chats: Chats) {}

  /** null for a pane without an agent. Fails where the status never rests long enough to read a screen. */
  async look(pane: string): Promise<Look | null> {
    for (let tries = 0; tries < 10; tries++) {
      const state = await this.runtime.state(pane);
      if (!state) return null;
      let screen = await this.runtime.screen(pane);
      const agent = agentOf(state.agent), shown = agent?.question?.(screen), last = this.#last.get(pane), overlooked = OVERLOOKED.has(state.status);
      // herdr does not know every dialog, and then calls the agent now this and now that while the same question stands there
      const stands = last && (last.mark === state.mark || (last.overlooked && overlooked));
      // what its pointer has left a program may cut short: that is still the question of the last look, whole as it was
      const same = shown && stands && (shown.cut || !last.asked.cut) && sameQuestion(last.asked, shown), told = same ? last.asked : shown;
      let whole: string | null = null;
      if (told && told.cut) {
        whole = await this.chats.whole(pane, told.about ?? "").catch(() => null);
        // that takes long enough for another question to come up, or for somebody to move in this one
        screen = await this.runtime.screen(pane);
        if (JSON.stringify(agent?.question?.(screen)) !== JSON.stringify(shown)) continue;
      }
      // the status changed meanwhile: this screen may show the question before or after
      if ((await this.runtime.state(pane))?.mark !== state.mark) continue;
      const first = same ? last.first : state.mark;
      if (told) keep(this.#last, pane, { mark: state.mark, first, asked: told, overlooked });
      // what comes after a moment without one may be asked anew
      else if (last) last.overlooked = false;
      const read = told ?? (state.status === "blocked" ? UNREADABLE : null);
      // herdr calls it blocked for a question that it goes on without
      if (!read) return { state: told === false && state.status === "blocked" ? { ...state, status: "working" } : state, agent, screen, question: null };
      // nobody may answer the whole who saw only a part of it, or another whole
      const { cut, ...asked } = read, question = this.#question(pane, { ...state, mark: first }, cut && whole !== null ? { ...asked, about: whole } : asked);
      return { state, agent, screen, question: cut && whole === null ? { ...question, ...UNREADABLE } : question };
    }
    throw new Error(`The status of ${pane} does not rest`);
  }

  /** The same, but given a moment while the screen and the status do not agree: programs tell and draw one a little after the other. */
  async settled(pane: string): Promise<Look | null> {
    for (let looks = 1; ; looks++) {
      const look = await this.look(pane);
      if (!look?.agent?.question || looks === 5) return look;
      const { question, state: { status } } = look;
      // no question is believed at the second look: a program that draws itself anew shows none for a moment
      if (question ? (status === "blocked" || status === "unknown") && question.options.length > 0 : looks > 1) return look;
      await Bun.sleep(100);
    }
  }

  /** For how long it has been on the screen, as far as anybody looked. */
  shownFor(id: string): number {
    return Date.now() - (this.#seen.get(id) ?? Infinity);
  }

  /** An answer to `id` was handed in: from now on what stands there is another question, whose id this answers. */
  hand(id: string): string {
    const [like] = id.split("~") as [string];
    const times = (this.#answered.get(like) ?? 0) + 1;
    keep(this.#answered, like, times);
    return `${like}~${times}`;
  }

  #question(pane: string, { mark, since }: State, asked: Asked): Question {
    const like = Bun.hash(JSON.stringify([pane, mark, asked])).toString(36);
    const times = this.#answered.get(like);
    const id = times ? `${like}~${times}` : like;
    if (!this.#seen.has(id)) keep(this.#seen, id, Date.now());
    return { kind: "question", id, pane, asked: since ?? this.#seen.get(id)!, ...asked };
  }
}
