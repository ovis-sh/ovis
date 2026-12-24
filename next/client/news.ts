import type { Pane, Question } from "../protocol/v1.ts";
import type { Outbox, Sent } from "./outbox.ts";
import type { PcView } from "./pc.ts";
import { type Pcs, paneOf, pcOf, questionIn } from "./pcs.ts";
import { settings } from "./settings.ts";
import { grants } from "./words.ts";

/** Something somebody is told of a pane they do not look at: its question, or else that it finished or stopped on an error. */
export interface Item { key: string; address: string; pane: Pane; question: Question | undefined }

/** Finished work is told of where it took this long, for somebody who wants to hear only of that. */
const LONG_MS = 60_000;
/** A PC that has said nothing for this long when somebody comes back is connected anew. */
const SILENT_MS = 4_000;

const placeOf = ({ address, pane }: Item): string => `${address}|${pane.id}`;
/** What a pane came to rest on, as long as it is there: another turn that ends is another one. */
const restOf = ({ status, failed, since }: Pane): string | null => failed ? `failed ${since}` : status === "done" ? `done ${since}` : null;

/** The last answer given to `question` from this device. */
export const answerTo = (sent: readonly Sent[], address: string, question: Question): Sent | undefined =>
  sent.filter((sent) => sent.address === address && sent.what.kind === "answer" && sent.what.question.id === question.id).pop();

/** What was known of a pane before: since when it works, over the questions asked meanwhile, or worked until its rest; and whether that rest was told. */
interface Known { busy: boolean; working: number | null | undefined; told: boolean }

/**
 * What happened in the panes nobody looks at, since the page is looked at. What was there before is no news, nor what
 * came while the page was hidden: the list shows it, and the device's own alert told of it. An item goes away by
 * itself once its question is answered or gone, or its pane goes on.
 */
export class News {
  #items: readonly Item[] = [];
  #changed = new Set<() => void>();
  /** By the PC's address and the pane. */
  #known = new Map<string, Map<string, Known>>();
  /** Every question that was there, told or not: one that somebody comes back to in the terminal is no other one. */
  #asked = new Set<string>();
  /** The PCs whose connection had ended unseen when somebody came back to the page. What they say first is old. */
  #missed = new Set<string>();
  #back = 0;
  #looked: string | undefined;

  constructor(private readonly pcs: Pcs, private readonly outbox: Outbox) {
    pcs.subscribe(this.#follow);
    outbox.subscribe(this.#follow);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) return;
      this.#back = Date.now();
      for (const { address, connection, seen } of pcs.views()) if (connection !== "live" || this.#back - (seen ?? 0) > SILENT_MS) this.#missed.add(address);
    });
    this.#follow();
  }

  /** The first of them is the one to show. It stays the first until it goes. */
  readonly items = (): readonly Item[] => this.#items;
  readonly subscribe = (changed: () => void): (() => void) => {
    this.#changed.add(changed);
    return () => { this.#changed.delete(changed); };
  };

  /** Somebody looks at this pane now, `address|pane`, or at none. */
  look(place: string | undefined): void { this.#looked = place; this.#set(this.#items.filter((item) => placeOf(item) !== place)); }
  drop(key: string): void { this.#set(this.#items.filter((item) => item.key !== key)); }

  #follow = (): void => {
    const views = this.pcs.views(), now = (item: Item): Item | null => this.#now(item, views.find(({ address }) => address === item.address));
    const items = this.#items.flatMap((item) => now(item) ?? []);
    for (const item of views.flatMap((view) => this.#hear(view))) {
      if (placeOf(item) === this.#looked || !now(item)) continue;
      // who waits for an answer comes before what is done, but never in the place of what somebody reads
      const done = item.question ? items.findIndex(({ question }, i) => i > 0 && !question) : -1;
      items.splice(done < 0 ? items.length : done, 0, item);
    }
    this.#set(items);
  };

  /** What `view` tells that was not known. */
  #hear(view: PcView): Item[] {
    const { address, entities } = view, missed = this.#missed.has(address);
    if (view.connection !== "live" || pcOf(view)?.problem || (missed && (view.seen ?? 0) <= this.#back)) return [];
    this.#missed.delete(address);
    const all = this.#known.get(address), old = document.hidden || missed || !all;
    const questions = new Map([...entities.values()].flatMap((entity) => entity.kind === "question" ? [[entity.pane, entity]] : []));
    const known = new Map<string, Known>(), found: Item[] = [];
    for (const pane of entities.values()) {
      if (pane.kind !== "pane" || !pane.agent) continue;
      const question = questions.get(pane.id), rest = restOf(pane), before = all?.get(pane.id), busy = question !== undefined || pane.status === "working" || pane.status === "blocked";
      // kept while it rests: the PC may learn only later when the turn really ended
      const working = busy ? before?.busy ? before.working : pane.since ?? null : rest === null ? undefined : before?.working;
      const asked = question && `${address}|${question.id}`;
      const news = asked ? !this.#asked.has(asked) && wantsQuestion(question) : rest !== null && before?.told === false && wantsRest(pane, working);
      if (asked) this.#asked.add(asked);
      known.set(pane.id, { busy, working, told: rest !== null && (old || news || before?.told === true) });
      if (news && !old && !pane.quiet) found.push({ key: asked ?? `${address}|${pane.id} ${rest}`, address, pane, question });
    }
    this.#known.set(address, known);
    return found;
  }

  /** `item` as it is now; null once it is over. An answer that did not arrive is told, though its question may be gone. */
  #now(item: Item, view: PcView | undefined): Item | null {
    const sent = item.question && answerTo(this.outbox.items(), item.address, item.question);
    if (!view || sent?.state === "delivered") return null;
    if (view.connection !== "live") return item;
    const pane = paneOf(view, item.pane.id), question = pane && questionIn(view, pane.id);
    if (!pane || (item.question ? question?.id !== item.question.id : restOf(pane) !== restOf(item.pane))) return sent ? item : null;
    return pane === item.pane && question === item.question ? item : { ...item, pane, question: item.question && question };
  }

  #set(items: readonly Item[]): void {
    if (items.length === this.#items.length && items.every((item, i) => item === this.#items[i])) return;
    this.#items = items;
    for (const changed of this.#changed) changed();
  }
}

function wantsQuestion({ options }: Question): boolean {
  return settings.alerts?.[grants(options.map(({ label }) => label)).some((grant) => grant === "deny") ? "permission" : "question"] === true;
}

/** Work whose beginning nobody saw counts as long. */
function wantsRest({ failed, since }: Pane, working: number | null | undefined): boolean {
  if (failed) return settings.alerts?.error === true;
  if (working === undefined || !settings.alerts || settings.alerts.done === "off") return false;
  return settings.alerts.done === "always" || working === null || since === undefined || since - working >= LONG_MS;
}
