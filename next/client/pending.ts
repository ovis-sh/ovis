import type { Pane, Question, Workspace } from "../protocol/v1.ts";
import type { PcView } from "./pc.ts";
import { needs, panesOf, pcOf, shownOf, workspacesOf } from "./pcs.ts";
import { isRead, standOf } from "./read.ts";
import { runOf } from "./run.ts";

/** An agent that waits for somebody: with a question, with a turn that failed, or with a finish nobody has read. `turn`: another number each time one waits anew, which no other ever has. */
export interface Pending { key: string; turn: number; pc: PcView; workspace: Workspace; pane: Pane; kind: "question" | "failed" | "done"; question: Question | undefined }

/** What was known of one when it was last heard of. `at`: which one came how late, 0 for all that was there before; `since`: when it began then, which its PC may mend later. */
interface Known extends Asked { kind: Pending["kind"]; turn: number; at: number; since: number }

/**
 * What it asked. An id is made of what can be read (next/server/questions.ts `#question`): one question has always the same
 * while it can be read, `read`. While it cannot, its id changes with the height of its window, and says no more than that it was
 * answered, which counts behind it: so all are kept in `seen`. An id counts only as long as its PC was heard without a break;
 * over one its `words` tell, the last that were read.
 */
interface Asked { read: string | undefined; seen: readonly string[]; words: string | undefined; asks: number }

/** By what it asks: its id is another one after each start of Ovis (next/server/alerts.ts `markOf`). */
const wordsIn = ({ text, about, options }: Question): string => JSON.stringify([text, about, options.map(({ label, detail }) => [label, detail])]);

/**
 * Who waits, whoever came last first. A PC can only say since when a pane stands as it does, by its own clock, and mends that
 * later: so what counts is when this page heard of it. What was there when a PC was first heard of stands below all of that.
 */
export class Arrivals {
  /** By the PC's address and the pane, with the run of its runtime: a new one gives the ids out again. */
  #known = new Map<string, { run: string | undefined; cut: boolean; panes: Map<string, Known> }>();
  #last = 0;
  #turns = 0;

  /** The ones that wait now. It has to hear of every change, or one that worked on for a moment seems never to have. */
  follow(pcs: readonly PcView[], marks: ReadonlyMap<string, number | null>): readonly Pending[] {
    const at = ++this.#last, shown = shownOf(pcs), all: { one: Pending; known: Known }[] = [];
    for (const address of this.#known.keys()) if (!shown.some((pc) => pc.address === address)) this.#known.delete(address);
    for (const pc of shown) {
      const { address } = pc, run = runOf(pc), heard = this.#known.get(address);
      // what it said last says nothing of now
      if (pc.connection !== "live" || !pcOf(pc) || pcOf(pc)!.problem) { if (heard) heard.cut = true; continue; }
      const before = heard?.run === run ? heard : undefined, panes = new Map<string, Known>();
      const questions = new Map([...pc.entities.values()].flatMap((entity) => entity.kind === "question" ? [[entity.pane, entity]] : []));
      // the same PC by another address of this device, where it may have been read
      const twins = pcs.filter(({ twin, server }) => twin && server !== undefined && server === pc.server);
      for (const workspace of workspacesOf(pc)) for (const pane of panesOf(pc, workspace)) {
        if (!pane.agent || pane.quiet) continue;
        const key = `${address}|${pane.id}`, question = questions.get(pane.id);
        const kind = needs(pane) ? "question" : pane.failed ? "failed" : standOf(marks, key, pane) === "done" && !twins.some((twin) => isRead(marks, `${twin.address}|${pane.id}`, pane)) ? "done" : null;
        if (!kind) continue;
        const last = before?.panes.get(pane.id), was = last?.kind === kind ? last : undefined, { now, other } = askedNow(was, before?.cut ?? false, question, pane.asks ?? 0), stays = was && !other;
        const known: Known = { ...now, kind, turn: stays ? was.turn : ++this.#turns, at: stays ? was.at : before ? at : 0, since: stays ? was.since : pane.since ?? 0 };
        panes.set(pane.id, known);
        all.push({ one: { key, turn: known.turn, pc, workspace, pane, kind, question }, known });
      }
      this.#known.set(address, { run, cut: false, panes });
    }
    return all.sort((a, b) => b.known.at - a.known.at || b.known.since - a.known.since).map(({ one }) => one);
  }
}

/** The key of the row in which a finish of `pane` stands, or would once its PC is heard again; undefined where it never has one. */
export function rowOf(pcs: readonly PcView[], address: string, pane: Pane): string | undefined {
  const at = pcs.find((pc) => pc.address === address);
  // the list has the same PC by its other address
  const pc = shownOf(pcs).find((pc) => at?.twin ? pc.server === at.server : pc === at);
  return pc && pane.agent && !pane.quiet && !pane.failed ? `${pc.address}|${pane.id}` : undefined;
}

/** What it asks now, and whether that is another question than before. Where nobody can say it is the same one, and its row stays where it is. */
function askedNow(was: Asked | undefined, cut: boolean, question: Question | undefined, asks: number): { now: Asked; other: boolean } {
  const { read, seen }: Pick<Asked, "read" | "seen"> = was && !cut ? was : { read: undefined, seen: [] }, id = question?.id, isRead = question !== undefined && isReadable(question), words = isRead ? wordsIn(question) : undefined;
  // the same words once more, after an answer to them
  const isNew = id !== undefined && !seen.includes(id), again = isNew && seen.some((before) => likeOf(before) === likeOf(id) && timesOf(id) > timesOf(before));
  const other = was !== undefined && (asks > was.asks || again || (isRead && (read !== undefined ? read !== id : was.words !== undefined && words !== was.words)));
  const last = other ? undefined : was, all = other ? [] : seen;
  return { other, now: { read: isRead ? id : other ? undefined : read, seen: isNew || other ? [...all, ...id === undefined ? [] : [id]] : all, words: words ?? last?.words, asks } };
}
/** An id without the count of its answers, and that count. The PC forgets it after a thousand others: it says something only where it grows. */
const likeOf = (id: string): string => id.split("~")[0]!, timesOf = (id: string): number => Number(id.split("~")[1] ?? 0);

/** One that Ovis could not read for a moment says nothing of what it asks. */
const isReadable = ({ text, about, options }: Question): boolean => text !== "" || about !== null || options.length > 0;
