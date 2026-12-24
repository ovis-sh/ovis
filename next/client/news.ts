import type { Pane, Question } from "../protocol/v1.ts";
import { isOpen, isTrouble, type Outbox, type Sent } from "./outbox.ts";
import type { PcView } from "./pc.ts";
import { type Pcs, paneOf, questionIn } from "./pcs.ts";
import { settings } from "./settings.ts";
import { grants } from "./words.ts";

/** Something somebody is told of a pane they do not look at: its question, or else that it finished or stopped on an error. */
export interface Item { key: string; address: string; pane: Pane; question: Question | undefined }

/** Finished work is told of where it took this long, for somebody who wants to hear only of that. */
const LONG_MS = 60_000;

const placeOf = ({ address, pane }: Item): string => `${address}|${pane.id}`;
/** What a pane came to rest on, as long as it is there: another turn that ends is another one. */
const restOf = ({ status, failed, since }: Pane): string | null => failed ? `failed ${since}` : status === "done" ? `done ${since}` : null;

/** The last answer given to `question` from this device. */
export const answerTo = (sent: readonly Sent[], address: string, question: Question): Sent | undefined =>
  sent.findLast((sent) => sent.address === address && sent.what.kind === "answer" && sent.what.question.id === question.id);

/** What was known of a pane before: its question, what it rested on, and since when it worked, over the questions asked meanwhile. */
interface Known { question: string | undefined; rest: string | null; working: number | null | undefined }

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
  /** When a PC that is away was heard last. */
  #heard = new Map<string, number>();
  #back = Date.now();
  #looked: string | undefined;

  constructor(private readonly pcs: Pcs, private readonly outbox: Outbox) {
    pcs.subscribe(this.#follow);
    outbox.subscribe(this.#follow);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) this.#back = Date.now(); });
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
    const views = this.pcs.views(), items = this.#items.flatMap((item) => this.#now(item, views.find(({ address }) => address === item.address)) ?? []);
    for (const view of views) for (const item of this.#hear(view)) {
      if (placeOf(item) === this.#looked) continue;
      const before = items.findIndex((other) => placeOf(other) === placeOf(item));
      if (before >= 0) items.splice(before, 1);
      // who waits for an answer comes before what is done, but never in the place of what somebody reads
      const done = item.question ? items.findIndex(({ question }, i) => i > 0 && !question) : -1;
      items.splice(done < 0 ? items.length : done, 0, item);
    }
    this.#set(items);
  };

  /** What `view` tells that was not known. */
  #hear({ address, connection, seen, entities }: PcView): Item[] {
    if (connection !== "live") { if (!this.#heard.has(address)) this.#heard.set(address, seen ?? 0); return []; }
    const all = this.#known.get(address), heard = this.#heard.get(address) ?? Infinity;
    this.#heard.delete(address);
    const old = document.hidden || !all || heard < this.#back;
    const questions = new Map([...entities.values()].flatMap((entity) => entity.kind === "question" ? [[entity.pane, entity]] : []));
    const panes = [...entities.values()].filter((entity): entity is Pane => entity.kind === "pane" && entity.agent !== null);
    const now = new Map(panes.map((pane): [string, Known] => {
      const before = all?.get(pane.id), busy = pane.status === "working" || pane.status === "blocked";
      return [pane.id, { question: questions.get(pane.id)?.id, rest: restOf(pane), working: busy ? before?.working !== undefined ? before.working : pane.since ?? null : undefined }];
    }));
    this.#known.set(address, now);
    return old ? [] : panes.flatMap((pane) => {
      if (pane.quiet) return [];
      const before = all.get(pane.id), { question: asked, rest } = now.get(pane.id)!, question = questions.get(pane.id);
      if (question ? asked === before?.question || !wantsQuestion(question) : rest === null || !before || rest === before.rest || !wantsRest(pane, before)) return [];
      return [{ key: `${address}|${asked ?? `${pane.id} ${rest}`}`, address, pane, question }];
    });
  }

  /** `item` as it is now; null once it is over. An answer that did not arrive is told, though its question may be gone. */
  #now(item: Item, view: PcView | undefined): Item | null {
    const sent = item.question && answerTo(this.outbox.items(), item.address, item.question);
    if (!view || sent?.state === "delivered") return null;
    if (view.connection !== "live") return item;
    const pane = paneOf(view, item.pane.id), question = pane && questionIn(view, pane.id);
    if (!pane || (item.question ? question?.id !== item.question.id : restOf(pane) !== restOf(item.pane))) return sent && (isOpen(sent) || isTrouble(sent)) ? item : null;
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
function wantsRest({ failed, since }: Pane, { working }: Known): boolean {
  if (failed) return settings.alerts?.error === true;
  if (working === undefined || !settings.alerts || settings.alerts.done === "off") return false;
  return settings.alerts.done === "always" || working === null || since === undefined || since - working >= LONG_MS;
}
