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
  /** The runtime calls it blocked, and its dialog may be drawn at any moment, or has just gone: nothing is typed now. */
  early?: boolean;
  /** What it asks; without options and `write` where only its terminal shows that. */
  question: Question | null;
}

/** For a dialog that only the terminal can show: the person is told that there is one. */
const UNREADABLE: Asked = { text: "", about: null, options: [], many: false, write: false };

/** herdr does not know every dialog, and calls an agent now one and now the other of these while it waits in one. */
const OVERLOOKED: ReadonlySet<Status> = new Set(["idle", "unknown"]);
/** After longer without a look the agent may have worked and asked the like of it again. The list looks each second at one that asks. */
const UNSEEN_MS = 3_000;
/** So long an agent may be called blocked though no dialog is drawn yet, or none any more. */
const EARLY_MS = 3_000;
/** All of a mark but the time of the last change: another terminal, or another turn where the runtime counts them, asks anew. */
const placeOf = (mark: string): string => mark.slice(0, mark.lastIndexOf("."));
/**
 * Whether the same question may stand there still when the runtime says something else of its agent. It calls that blocked
 * a moment after the dialog came up, by which herdr-core counts the turn as over.
 */
const goesOn = (was: Pick<State, "status" | "mark">, now: State): boolean => now.status === "blocked"
  ? (was.status === "working" || was.status === "unknown") && was.mark.split(".")[0] === now.mark.split(".")[0]
  : OVERLOOKED.has(was.status) && OVERLOOKED.has(now.status) && placeOf(was.mark) === placeOf(now.mark);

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
 * another question, and a question keeps its id when Ovis starts again. One seen before the runtime told of it, or that it
 * overlooks, keeps the mark it was first seen with, as long as this Ovis runs and somebody looks.
 */
export class Questions {
  /** How often an answer was handed in to a dialog that looks like this one and has this mark: what stands there then is another question. */
  #answered = new Map<string, number>();
  /** When each was seen here first. */
  #seen = new Map<string, number>();
  /** By pane, the dialog of the last look, how it was first seen, what the runtime said, and until when it is the same one under another mark. */
  #last = new Map<string, { mark: string; first: Pick<State, "mark" | "since">; asked: Asked; status: Status; until: number }>();

  /** By pane, the mark with which it is called blocked while its line for messages is there, and since when. */
  #bare = new Map<string, { mark: string; at: number }>();

  constructor(private readonly runtime: Runtime, private readonly chats: Chats) {}

  /** null for a pane without an agent. Fails where the status never rests long enough to read a screen. */
  async look(pane: string): Promise<Look | null> {
    for (let tries = 0; tries < 10; tries++) {
      const state = await this.runtime.state(pane);
      if (!state) return null;
      let screen = await this.runtime.screen(pane);
      const agent = agentOf(state.agent), shown = agent?.question?.(screen), last = this.#last.get(pane);
      const stands = last && (last.mark === state.mark || (Date.now() < last.until && goesOn(last, state)));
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
      const first = same ? last.first : { mark: state.mark, since: state.status === "blocked" && !state.otherwise ? state.since : null }, kept = this.#last.get(pane);
      if (told) keep(this.#last, pane, { mark: state.mark, first, asked: told, status: state.status, until: Date.now() + UNSEEN_MS });
      // what comes after a moment without one may be asked anew
      else if (kept) kept.until = 0;
      // no dialog that is drawn leaves the line for messages there
      const blocked = state.status === "blocked", line = blocked && told !== false && !told && Boolean(agent?.input?.(screen)), early = this.#isEarly(pane, line && !state.otherwise ? state.mark : null);
      const read = told ?? (blocked && !early && !(line && state.otherwise) ? UNREADABLE : null);
      // it is called blocked also for a question that it goes on without
      if (!read) return { state: blocked ? { ...state, status: state.otherwise ?? "working" } : state, agent, screen, early, question: null };
      // nobody may answer the whole who saw only a part of it, or another whole
      const { cut, ...asked } = read, question = this.#question(pane, { ...state, ...first }, cut && whole !== null ? { ...asked, about: whole } : asked);
      return { state, agent, screen, question: cut && whole === null ? { ...question, ...UNREADABLE } : question };
    }
    throw new Error(`The status of ${pane} does not rest`);
  }

  /**
   * The same, but given a moment while the screen and the status do not agree: programs tell and draw one a little after
   * the other. `known`: nothing asked there at the last look either, though the runtime called it blocked.
   */
  async settled(pane: string, known = false): Promise<Look | null> {
    for (let looks = 1; ; looks++) {
      const look = await this.look(pane);
      if (!look?.agent?.question || looks === 5) return look;
      const { question, state: { status } } = look;
      // no question is believed at the second look: a program that draws itself anew shows none for a moment
      if (question ? (status === "blocked" || status === "unknown") && question.options.length > 0 : looks > 1 && (known || !look.early)) return look;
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

  /** `mark`: that of an agent called blocked while its line for messages is there. */
  #isEarly(pane: string, mark: string | null): boolean {
    if (mark === null) return this.#bare.delete(pane), false;
    if (this.#bare.get(pane)?.mark !== mark) keep(this.#bare, pane, { mark, at: Date.now() });
    return Date.now() - this.#bare.get(pane)!.at < EARLY_MS;
  }

  #question(pane: string, { mark, since }: State, asked: Asked): Question {
    const like = Bun.hash(JSON.stringify([pane, mark, asked])).toString(36);
    const times = this.#answered.get(like);
    const id = times ? `${like}~${times}` : like;
    if (!this.#seen.has(id)) keep(this.#seen, id, Date.now());
    return { kind: "question", id, pane, asked: since ?? this.#seen.get(id)!, ...asked };
  }
}
