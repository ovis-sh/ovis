import { readFileSync } from "node:fs";
import type { Alert, AlertWishes, Entity, Event, Pane, Question } from "../protocol/v1.ts";
import { keyOf } from "../protocol/v1.ts";
import { plain } from "../protocol/plain.ts";
import type { Counts } from "./counts.ts";
import type { List } from "./list.ts";
import { writePrivate } from "./private.ts";
import type { Push } from "./push.ts";

/** So long a question waits before it calls: who sits at the PC has answered it by then. */
const SHORT_MS = 10_000;
/** A finished turn calls when it had worked so long, and nobody has looked at it for as long again. */
const LONG_MS = 60_000;
/** While somebody uses Ovis nothing calls, but no longer than this: they may be busy with something else in it. */
const HELD_MS = 5 * 60_000;
/** An alert has room for so much. What does not fit gets no buttons: nobody may allow what they have not seen. */
const MOST_LINES = 4, MOST_TEXT = 300;

/** What a pane calls for: `mark` stays the same as long as it is the same thing, also when Ovis was started anew meanwhile. */
interface Call { mark: string; kind: "question" | "finished" | "failed"; pane: Pane; question?: Question; due: number; to: string[]; /** It worked long enough that somebody has gone away. */ long: boolean }

/** Tells the devices that asked for it what waits for a person, and takes it back from those that can when it waits no more. */
export class Alerts {
  #panes = new Map<string, Pane>();
  #questions = new Map<string, Question>();
  /** By pane, what it calls for now. */
  #calls = new Map<string, Call>();
  /** By pane, since when it works, and which end of work nobody needs to hear of: it was there before. */
  #working = new Map<string, number>();
  /** Ends to hear what the list tells. */
  #end: (() => void) | undefined;
  #following: Promise<void> = Promise.resolve();
  /** Until the first list is here nothing is new. */
  #begun = false;

  /**
   * `file` keeps which device was told of which question. `busy`: somebody uses Ovis now. `counts` hears of each call that a device was sent.
   */
  constructor(private readonly push: Push, private readonly file: string, private readonly list: Pick<List, "listen">, private readonly busy: () => boolean, private readonly counts?: Pick<Counts, "alert" | "now">) {}

  /** The list is listened to while a device wants alerts, and never otherwise. To be called when that may have changed. */
  follow(): Promise<void> {
    return this.#following = this.#following.then(async () => {
      const wanted = this.push.devices().length > 0;
      if (wanted && !this.#end) {
        const timer = setInterval(() => this.#tell(), 1_000), leave = await this.list.listen((event) => this.#hear(event));
        this.#end = () => { clearInterval(timer); leave(); };
      } else if (!wanted && this.#end) {
        this.#end();
        this.#end = undefined;
        this.#begun = false;
        this.#calls.clear();
        this.#working.clear();
      }
      // nobody says when one that is kept out now is let in again
      if (!wanted && this.push.known()) setTimeout(() => void this.follow(), 60_000).unref();
    }).catch((error: unknown) => console.warn("alerts:", error));
  }

  #hear(event: Event): void {
    if (event.type === "away") return;
    const now = Date.now();
    if (event.type === "all") { this.#panes.clear(); this.#questions.clear(); }
    for (const entity of event.type === "all" ? event.entities : event.put) this.#take(entity);
    if (event.type === "change") for (const key of event.gone) { this.#panes.delete(key.slice("pane:".length)); this.#questions.delete(key); }
    const asking = new Map([...this.#questions.values()].map((question) => [question.pane, question]));
    for (const [id, pane] of this.#panes) this.#look(pane, asking.get(id), now);
    for (const [id, call] of this.#calls) if (!this.#panes.has(id)) this.#over(call);
    for (const id of this.#working.keys()) if (!this.#panes.has(id)) this.#working.delete(id);
    if (!this.#begun) { this.#begun = true; this.#remember(); }
  }

  #take(entity: Entity): void {
    if (entity.kind === "pane") {
      if (entity.agent) this.#panes.set(entity.id, entity);
      // its agent ended: a terminal calls for nothing
      else this.#panes.delete(entity.id);
    }
    else if (entity.kind === "question") this.#questions.set(keyOf(entity), entity);
  }

  #look(pane: Pane, question: Question | undefined, now: number): void {
    const { id, status } = pane, before = this.#calls.get(id), began = this.#working.get(id);
    if (status === "working") { if (began === undefined) this.#working.set(id, pane.since ?? now); }
    else this.#working.delete(id);
    // while the screen is read the question may be missing for a moment: the pane says that it still waits
    if (status === "blocked" && !question && before?.kind === "question") return;
    const ended = status === "done" ? pane.failed ? "failed" : "finished" : null;
    const kind = question ? "question" : ended, mark = question ? markOf(question) : ended && `${ended} ${pane.since ?? ""}`;
    if (before && before.mark === mark) { Object.assign(before, { pane, question }); return; }
    if (before) this.#over(before);
    // a finish that stood there already when Ovis was started is old news; a question is not
    if (!kind || !mark || (kind !== "question" && !this.#begun)) return;
    const worked = kind === "finished" && began !== undefined ? now - began : 0;
    this.#calls.set(id, { mark, kind, pane, ...question ? { question } : {}, due: now + (kind === "finished" ? LONG_MS : SHORT_MS), to: [], long: worked >= LONG_MS });
  }

  /** Sends what is due. Each device hears of a thing once. */
  #tell(): void {
    const now = Date.now(), busy = this.busy(), devices = this.push.devices();
    // the last one is gone, or not let in any more
    if (devices.length === 0) return void this.follow();
    for (const call of this.#calls.values()) {
      if (call.pane.quiet || (busy && now < call.due + HELD_MS)) continue;
      const wants = ({ finished, questions, failed }: AlertWishes): boolean => call.kind === "question" ? questions : call.kind === "failed" ? failed : finished === "always" || (finished === "long" && call.long);
      for (const device of devices) {
        const early = call.kind === "finished" && device.wishes.finished === "always" ? LONG_MS - SHORT_MS : 0;
        if (call.to.includes(device.endpoint) || !wants(device.wishes) || now < call.due - early) continue;
        call.to.push(device.endpoint);
        this.#keep();
        const since = this.counts?.now().since ?? undefined;
        void this.push.send(device.endpoint, alertOf(call, device, since), { lasting: call.kind !== "finished", still: () => this.#calls.get(call.pane.id) === call }).then((taken) => { if (taken && since !== undefined) this.counts!.alert("delivered", since); });
      }
    }
  }

  /** It waits no more: whoever was told of the question and can take that back is told so. */
  #over(call: Call): void {
    this.#calls.delete(call.pane.id);
    if (call.kind !== "question" || call.to.length === 0) return;
    this.#keep();
    this.#takeBack(call.pane.id, call.mark, call.to);
  }

  #takeBack(tag: string, mark: string, to: readonly string[]): void {
    for (const { endpoint, over, language } of this.push.devices()) if (over && to.includes(endpoint)) void this.push.send(endpoint, { kind: "over", language, tag, mark }, { lasting: true });
  }

  /** The questions that were told before Ovis was started anew: what still waits is not told again, what does not is taken back. */
  #remember(): void {
    let kept: { pane: string; mark: string; to: string[] }[] = [];
    try { kept = JSON.parse(readFileSync(this.file, "utf8")) as typeof kept; } catch { /* the first start, or what waits is told once more */ }
    for (const { pane, mark, to } of kept) {
      const call = this.#calls.get(pane);
      if (call?.mark === mark) call.to.push(...to);
      else this.#takeBack(pane, mark, to);
    }
  }

  #keep(): void {
    writePrivate(this.file, JSON.stringify([...this.#calls.values()].filter(({ kind, to }) => kind === "question" && to.length > 0).map(({ pane, mark, to }) => ({ pane: pane.id, mark, to }))));
  }
}

/** By what it asks, for its id is another one after each start of Ovis. */
const markOf = ({ text, about, options }: Question): string => new Bun.CryptoHasher("sha256").update(JSON.stringify([text, about, options.map(({ label }) => label)])).digest("base64url").slice(0, 16);

const WORDS = {
  en: { finished: "Finished.", failed: "Stopped on an error", question: "Waits for an answer", yes: "Yes", no: "No" },
  ko: { finished: "다 끝났어요.", failed: "오류로 멈췄어요", question: "답을 기다려요", yes: "예", no: "아니요" },
};

function alertOf({ kind, mark, pane, question }: Call, { language, answers }: { language: "en" | "ko"; answers: boolean }, since: number | undefined): Alert {
  const words = WORDS[language], base = { language, tag: pane.id, mark, pane: pane.id, title: short(pane.title || pane.agent?.name || "Ovis", 200), since };
  if (!question) return { kind: "call", ...base, text: short(pane.said ?? (words[kind]), MOST_TEXT) };
  const whole = [question.text, question.about ?? ""].map((text) => text.trim()).filter(Boolean).join("\n");
  const fits = whole.length <= MOST_TEXT && whole.split("\n").length <= MOST_LINES && !/[\p{Cc}\p{Cf}]/u.test(whole.replaceAll("\n", ""));
  // to be answered here it must have a plain yes and a plain no, and what it is about must be read whole
  const answer = fits && answers ? plain(question) : null, buttons = answer ? [{ option: answer.yes, label: words.yes }, { option: answer.no, label: words.no }] : [];
  return { kind: "call", ...base, text: short(whole || words.question, MOST_TEXT), question: question.id, buttons };
}

const short = (text: string, most: number): string => { const signs = Array.from(text); return signs.length > most ? `${signs.slice(0, most - 1).join("")}…` : text; };
