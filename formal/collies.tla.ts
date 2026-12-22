/**
 * Formal TLA-ts model of `CollieBook` (`apps/host/core/collies.ts`).
 *
 * Imports and drives the production `CollieBook` class directly, around two devices that call the Collie of one project,
 * or of two. A read of the roster answers with what was open as it began, in any order, so the other device's call, a
 * start, an agent that quits and another one started in its place land in the middle of a call.
 *
 * Verifies:
 * - `nothingWrongWasSeen`, judged at every start, refusal and snapshot:
 *   - an agent is never started as the Collie of a project where one is starting, or where the Collie still runs;
 *   - a call is refused only where one was starting, or one ran, or the runtime did not say, since the call was made;
 *   - a snapshot never names a terminal whose agent is not the one that was called, unless the runtime does not say;
 *   - a snapshot read once a call was answered names its Collie while that agent runs.
 *   An agent whose process the runtime never said during its call is no Collie.
 * - `everyCallIsAnswered`: once nothing is under way, no call waits.
 *
 * Bounds: 2 calls of 1 project or of 2, and 1 agent that quits or is replaced; or 1 call with 1 time the runtime does not
 * say what runs and such an agent; or 2 calls of 1 project with 1 such time. With `--full` all of it at once. Left out: the file and a restarted server, a tab moved to another project, a failed start, and the
 * further looks of `launchedAgent` for an agent that does not stand in front yet (`apps/host/core/collies.test.ts`); an agent that quits before its call was answered.
 *
 * Traceability: `apps/host/core/collies.ts`, `apps/host/routes/workspace-routes.ts`
 */
import { CollieBook, type Front } from "../apps/host/core/collies.ts";
import type { HerdrPane, SessionSnapshot } from "../packages/protocol/protocol.ts";
import { FULL } from "./bounds.ts";

type Project = "w1" | "w2";
interface Tab { readonly project: Project; readonly id: string; readonly called: number; pid: number; answered: boolean; kept: boolean }

type Wide = "ends" | "silence" | "refusal";
const BOUNDS = {
  ends: { calls: 2, projects: 2, ends: 1, silences: 0 },
  silence: { calls: 1, projects: 1, ends: 1, silences: 1 },
  refusal: { calls: 2, projects: 1, ends: 0, silences: 1 },
} as const satisfies Record<Wide, unknown>;
let bounds: (typeof BOUNDS)[Wide] | { calls: 2; projects: 2; ends: 1; silences: 1 } | null = FULL ? { calls: 2, projects: 2, ends: 1, silences: 1 } : null;
const tabs: Tab[] = [];
const reads: { readonly answer: (roster: SessionSnapshot) => void; readonly saw: number }[] = [];
const starts: { readonly tab: Tab; readonly done: (created: { pane_id: string; agent_started: boolean }) => void }[] = [];
/** the calls not answered yet, each with whether a refusal is due: one was starting or running at some time since */
const waiting: { readonly project: Project; taken: boolean }[] = [];
let calls = 0;
let ended = 0;
let silent = false;
let silences = 0;
let violation: string | null = null;

const runs = (tab: Tab): boolean => tab.pid === tab.called;
const startingIn = (project: Project): boolean => starts.some(({ tab }) => tab.project === project);
const takenIn = (project: Project): boolean => startingIn(project) || tabs.some((tab) => tab.project === project && tab.kept && runs(tab));
/** a call is under way in the project beside this one: it holds the project from its second read on */
const besides = (project: Project): boolean => waiting.filter((call) => call.project === project).length > 1;

/** as it was with its first `count` tabs: a tab keeps its place, and what its agent is by now does not matter to a read */
function roster(count: number): SessionSnapshot {
  return {
    workspaces: [{ workspace_id: "w1" }, { workspace_id: "w2" }],
    panes: tabs.slice(0, count).map((tab) => ({ pane_id: tab.id, terminal_id: tab.id, workspace_id: tab.project, agent: tab.pid === 0 ? null : "claude" })),
  } as unknown as SessionSnapshot;
}

const runtime = {
  roster: () => new Promise<SessionSnapshot>((answer) => { reads.push({ answer, saw: tabs.length }); }),
  front: (pane: HerdrPane): Promise<Front | undefined> => {
    const pid = tabs.find((tab) => tab.id === pane.pane_id)!.pid;
    return Promise.resolve(silent ? undefined : { pids: pid === 0 ? [] : [pid], agent: pid === 0 ? null : pid, job: null });
  },
};
const book = new CollieBook({ rows: [], save: () => {} }, {
  ...runtime,
  launched: async (paneId) => {
    const now = await runtime.roster();
    const pane = now.panes.find(({ pane_id }) => pane_id === paneId)!;
    const pid = (await runtime.front(pane))?.agent ?? null;
    return pid === null ? null : { roster: now, pane, pid };
  },
});

function noteTaken(): void {
  for (const call of waiting) if (silent || takenIn(call.project) || besides(call.project)) call.taken = true;
}

export const explore = (wide: Wide): void => { bounds ??= BOUNDS[wide]; };

export const deviceCalls = (project: Project): void => {
  if (bounds === null || calls >= bounds.calls || (project === "w2" && bounds.projects < 2)) return;
  calls += 1;
  const call = { project, taken: false };
  waiting.push(call);
  noteTaken();
  const over = (): void => { waiting.splice(waiting.indexOf(call), 1); };
  void book.call(project, () => new Promise<{ pane_id: string; agent_started: boolean }>((done) => {
    if (startingIn(project)) violation ??= "two agents started at once as the Collie of one project";
    if (takenIn(project)) violation ??= "an agent started while the Collie of the project runs";
    const id = `t${String(tabs.length + 1)}`;
    const tab: Tab = { project, id, called: 10 * (tabs.length + 1), pid: 0, answered: false, kept: false };
    tabs.push(tab);
    starts.push({ tab, done });
    noteTaken();
  })).then(({ pane_id }) => {
    const tab = tabs.find(({ id }) => id === pane_id)!;
    tab.answered = true;
    // the read of its process answers the call: one that said nothing keeps no Collie
    tab.kept = !silent;
    over();
  }, () => {
    if (!call.taken) violation ??= "a call was refused where no Collie was";
    over();
  });
};

export const rosterRead = (which: "older" | "newer"): void => {
  if (reads.length < (which === "older" ? 1 : 2)) return;
  const { answer, saw } = (which === "older" ? reads.shift() : reads.pop())!;
  answer(roster(saw));
};

export const agentStarted = (): void => {
  const start = starts.shift();
  if (!start) return;
  start.tab.pid = start.tab.called;
  noteTaken();
  start.done({ pane_id: start.tab.id, agent_started: true });
};

/** The agent quits, or another one of its kind is started in its terminal. */
export const agentEnds = (replaced: boolean): void => {
  const tab = tabs.find(({ answered, pid }) => answered && pid !== 0);
  if (bounds === null || ended >= bounds.ends || !tab) return;
  ended += 1;
  tab.pid = replaced ? tab.called + 1 : 0;
};

export const processesUnread = (): void => {
  if (bounds === null || silences >= bounds.silences) return;
  silences += 1;
  silent = true;
  noteTaken();
};
export const processesRead = (): void => { silent = false; };

export const snapshotRead = async (): Promise<void> => {
  const known = tabs.filter(({ kept }) => kept).map(({ id }) => id);
  const { collies = [] } = await book.marked(roster(tabs.length));
  for (const tab of tabs) {
    const named = collies.includes(tab.id);
    if (!silent && named && !(tab.kept && runs(tab))) violation ??= "a snapshot named an agent that was not called";
    if (!silent && !named && runs(tab) && known.includes(tab.id)) violation ??= "a snapshot left out the Collie";
  }
};

export const nothingWrongWasSeen = (): boolean => violation === null;
export const everyCallIsAnswered = (): boolean => reads.length > 0 || starts.length > 0 || waiting.length === 0;
