import { agentOf } from "../agents/index.ts";
import type { Change, Cuts, Pane, Pin } from "../protocol/v1.ts";
import { Refusal } from "./ask.ts";
import type { Chats } from "./chats.ts";
import type { List } from "./list.ts";
import type { Runtime } from "./runtime.ts";
import type { Turns } from "./turns.ts";
import { isFoundAgain } from "./work.ts";

const WHY: Readonly<Record<Cuts, string>> = {
  works: "An agent works there", asks: "An agent waits for an answer there", unknown: "Nobody can say what the agent there does",
  goes_on: "Something the agent there started goes on, or it is to go on by itself", not_found_again: "The conversation there is not among the earlier ones",
};
const CUTS = Object.keys(WHY) as Cuts[];
/** The kind of a refusal, as its device is told it. */
export const cutsOf = (kind: string | undefined): Cuts | undefined => CUTS.find((cuts) => kind === `cuts ${cuts}`);

/** Refuses what would cut off or lose something, though nobody was asked: as it is now, which the device that asks for it may not know yet. */
export async function mayClose(wanted: Change, runtime: Pick<Runtime, "elsewhere">, list: Pick<List, "news" | "pane" | "panesOf" | "isStale">, chats: Pick<Chats, "closes">, turns: Pick<Turns, "isTaken">): Promise<void> {
  if (!("resting" in wanted) || !wanted.resting) return;
  const agentsNow = (): Pane[] => (wanted.do === "close" ? [list.pane(wanted.pane)].flatMap((pane) => pane ?? []) : list.panesOf(wanted.tab)).filter(({ agent }) => agent);
  // a message or an answer goes in: until the list was read after it, nothing tells that the agent works on it
  const isWritten = agentsNow().some(({ id }) => turns.isTaken(id));
  await list.news();
  const agents = agentsNow();
  const cuts = await Promise.all(agents.map(async (pane) => list.isStale ? "unknown" : await cutOff(pane, runtime, chats).catch(() => "unknown" as const)));
  // meanwhile somebody may have said something to one of them, or it handed a page over
  if (agents.some(({ id, status, handed }) => { const now = list.pane(id); return now?.status !== status || now.handed?.at !== handed?.at; })) cuts.push("unknown");
  if (isWritten || agents.some(({ id }) => turns.isTaken(id))) cuts.push("works");
  const worst = CUTS.find((one) => cuts.includes(one));
  if (worst) throw new Refusal(`${WHY[worst]}.`, `cuts ${worst}`);
}

/** The PC that a request comes through names in it which panes here it has locked: their ids as in `Pin`, each encoded, with commas between. */
export const LOCKED_THERE = "x-ovis-locked";
/** Refuses what would end an agent that somebody locked, at this PC or at the one that the request came through (`there`): a device that asks for it may not have heard of that yet. herdr itself or a script still can. */
export async function mayEnd(wanted: Change, list: Pick<List, "news" | "pane" | "panesOf" | "all">, pins: { all(): readonly Pin[] } | undefined, there = ""): Promise<void> {
  if ((!there && !pins?.all().some(({ locked }) => locked)) || !/^(?:close|delete_worktree)/.test(wanted.do)) return;
  // another may have been moved there a moment ago
  await list.news();
  const locked = new Set([...there.split(",").map(decodeURIComponent), ...pins?.all().flatMap(({ pc, kind, id, locked }) => pc === undefined && kind === "pane" && locked ? [id] : []) ?? []]);
  const spaces = (id: string): readonly string[] => list.all().entities.flatMap((one) => one.kind === "workspace" && one.id === id ? one.panes : []);
  const ends = wanted.do === "close" ? [wanted.pane] : wanted.do === "close_tab" ? list.panesOf(wanted.tab).map(({ id }) => id) : wanted.do === "close_workspace" || wanted.do === "delete_worktree" ? spaces(wanted.workspace) : [];
  if (ends.some((id) => locked.has(list.pane(id)?.own ?? id))) throw new Refusal(LOCKED);
}
export const LOCKED = "An agent there is locked. Unlock it in its menu first.";

async function cutOff({ id, agent, status, background, handed }: Pane, runtime: Pick<Runtime, "elsewhere">, chats: Pick<Chats, "closes">): Promise<Cuts | null> {
  if (handed) return "asks";
  if (background) return "goes_on";
  if (status !== "idle" && status !== "done") return status === "working" ? "works" : status === "blocked" ? "asks" : "unknown";
  const { goesOn, record, unsaid } = await chats.closes(id);
  if (goesOn) return goesOn === true ? "goes_on" : "unknown";
  // where nobody has said anything there is nothing to go on with
  if (unsaid) return null;
  return !runtime.elsewhere && record !== undefined && await isFoundAgain(agentOf(agent!.id), record) ? null : "not_found_again";
}
