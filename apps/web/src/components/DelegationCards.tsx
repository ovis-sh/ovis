import { useCallback, useContext, useId, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowUpRight, ChevronDown, Ellipsis, FileText, Forward, X } from "lucide-react";

import { isAgentAtRest } from "../../../../packages/protocol/agent-status.ts";
import { DELEGATION_ENDED, type Delegation } from "../../../../packages/protocol/delegation.ts";
import { LOCAL_MACHINE, machinePath } from "../../../../packages/protocol/machines.ts";
import { withWindowName } from "../../../../packages/protocol/notify-policy.ts";
import type { ConversationTurn, HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { getJson, postJson } from "../lib/api.ts";
import { TASK_PATH, type NativeTask, type TaskReport } from "../../../../packages/protocol/native-task.ts";
import { agentDisplayLabel } from "../lib/compose.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { useMachineSessions } from "../lib/machineSessionContext.tsx";
import { paneTabPanelLabel } from "../lib/paneRegion.ts";
import { PaneOpenContext } from "../lib/paneSubmitContext.ts";
import { useRosterStore } from "../lib/rosterStore.ts";
import { paneStatus } from "../lib/status.ts";
import { agentPaneName } from "../lib/tabName.ts";
import { AgentMark } from "./AgentMark.tsx";
import { CHAT_OUTCOME_ACTION_CLS } from "./chatClasses.ts";
import { UiBadge, type BadgeTone } from "./ui/Badge.tsx";
import { UiFrame, UiFramePanel } from "./ui/Frame.tsx";
import { UiMenu, UiMenuContent, UiMenuItem, UiMenuTrigger } from "./ui/Menu.tsx";

const NONE: readonly Delegation[] = [];
const NOOP_SUBSCRIBE = () => () => {};
const ZERO = () => 0;

/** Every task the PC last told: none, and nothing is asked of it. */
function useDelegations(machineId: string | null): readonly Delegation[] {
  const sessions = useMachineSessions();
  const session = machineId && sessions ? sessions.peek(machineId) ?? null : null;
  const subscribe = useCallback((changed: () => void) => session
    ? session.on((message) => { if (message.type === "delegations" || message.type === "features") changed(); })
    : () => {}, [session]);
  return useSyncExternalStore(subscribe, () => session?.delegations ?? NONE);
}

/** The PC's roster as it is now, followed only while `wanted`. A terminal title alone draws nothing here anew. */
function useRoster(machineId: string | null, wanted: boolean): SessionSnapshot | undefined {
  const store = useRosterStore();
  const version = wanted ? store.attentionVersion : ZERO;
  useSyncExternalStore(wanted ? store.subscribeAttention : NOOP_SUBSCRIBE, version, version);
  return wanted && machineId ? store.snapshot(machineId) : undefined;
}

/**
 * When the last turn of a conversation that is over began, on its PC's clock: a task that ended before it was there to
 * be read in it. Null when no turn is over, or none says when it began. A message the agent has not taken up yet is no
 * turn.
 */
export function lastEndedTurn(turns: readonly ConversationTurn[], resting: boolean): number | null {
  let over = false;
  for (let at = turns.length - 1; at >= 0; at -= 1) {
    const turn = turns[at]!;
    if (turn.role === "assistant") over ||= resting;
    else {
      const began = over && turn.ts !== null ? Date.parse(turn.ts) : NaN;
      if (!Number.isNaN(began)) return began;
      // whatever came before this message is over
      over = true;
    }
  }
  return null;
}

/** A task as it stands now. */
interface Shown {
  readonly task: Delegation;
  /** its state for the person: the task's own, or its worker's (`standing`) */
  readonly now: Pick<Delegation, "state" | "waiting">;
  readonly rank: Rank;
  /** what the person calls the other pane */
  readonly name: string;
}

/** The order of the rows: what needs the person, what works, what failed, what finished. */
type Rank = 0 | 1 | 2 | 3;
const [NEEDS, WORKS, FAILED, FINISHED] = [0, 1, 2, 3] as const;

function rankOf({ state, waiting }: Shown["now"]): Rank {
  if (waiting) return NEEDS;
  if (state === "failed") return FAILED;
  return DELEGATION_ENDED.has(state) ? FINISHED : WORKS;
}

/**
 * The PC ends a task `unknown` when it could not follow it, and never takes that back. What the worker's own pane does
 * is known all the same: `pane`, or none when it no longer speaks for this task.
 */
function standing(task: Delegation, pane: HerdrPane | undefined): Shown["now"] {
  const status = task.state === "unknown" && pane ? paneStatus(pane) : undefined;
  if (status === "blocked") return { state: "working", waiting: true };
  return status === "working" || status === "waiting" ? { state: "working" } : task;
}

/** A pane by its workspace, with its tab when that has several; beside the pane that asks (`from`), by its own tab. */
function paneName(roster: SessionSnapshot | undefined, paneId: string, from: string, t: Translate): string | null {
  const pane = roster?.panes.find((row) => row.pane_id === paneId);
  if (!roster || !pane) return null;
  const asks = roster.panes.find((row) => row.pane_id === from);
  if (asks?.tab_id === pane.tab_id) return agentPaneName(pane);
  const tab = paneTabPanelLabel(roster, pane, t);
  const workspace = roster.workspaces.find((row) => row.workspace_id === pane.workspace_id)?.label.trim();
  if (!workspace || asks?.workspace_id === pane.workspace_id) return tab;
  return withWindowName(workspace, roster.tabs.filter((row) => row.workspace_id === pane.workspace_id).length > 1 ? tab : null);
}

function stateLabel(task: Shown["now"], t: Translate): string {
  if (task.waiting) return t("Waiting for approval");
  switch (task.state) {
    case "sent": return t("Sending");
    case "accepted": return t("Accepted");
    case "working": return t("Working");
    case "done": return t("Done");
    case "failed": return t("Failed");
    case "cancelled": return t("Cancelled");
    case "released": return t("Released · no longer waiting");
    case "unknown": return t("Ended · check its reply");
  }
}

function stateTone(task: Shown["now"]): BadgeTone {
  if (task.waiting) return "warning";
  switch (task.state) {
    case "sent":
    case "accepted":
    case "working":
      return "info";
    case "done":
      return "success";
    case "failed":
      return "danger";
    case "cancelled":
    case "released":
    case "unknown":
      return "neutral";
  }
}

/** Read on demand, only for a driver. A worker's text and paths are untrusted display data. */
function useWorkerReport(task: Delegation) {
  const [report, setReport] = useState<TaskReport | "loading" | "missing" | "error" | null>(null);
  const load = async () => {
    setReport("loading");
    try {
      const result = await getJson<NativeTask>(`${TASK_PATH}?id=${encodeURIComponent(task.task_id!)}`);
      if (result.id !== task.task_id || result.delegationId !== task.id) return setReport("error");
      setReport(result.report ?? "missing");
    } catch { setReport("error"); }
  };
  const visible = report !== null && typeof report === "object";
  return { report, visible, toggle: () => visible ? setReport(null) : void load() };
}

function ReportText({ report }: { report: ReturnType<typeof useWorkerReport>["report"] }) {
  const t = useT();
  if (report === "missing") return <span role="status" className="ml-2 text-text-dim">{t("No worker report yet")}</span>;
  if (report === "error") return <span role="alert" className="ml-2 text-status-blocked">{t("Could not read the worker report")}</span>;
  if (report === null || report === "loading") return null;
  return <div className="mt-[var(--space-2)] max-h-48 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] bg-surface-well rounded-md p-[var(--space-2)]">
    <strong className="text-text-strong">{report.outcome === "completed" ? t("Reported complete") : report.outcome === "blocked" ? t("Reported blocked") : t("Reported failure")}</strong>
    <p className="my-1">{report.summary}</p>
    {report.artifacts.map((path, index) => <code className="block text-meta text-text-dim" key={index}>{path}</code>)}
  </div>;
}

interface TaskProps {
  readonly shown: Shown;
  /** whether this pane handed the task over, or was given it */
  readonly outgoing: boolean;
  readonly reportable: boolean;
  /** opens the other pane; absent where nothing can */
  readonly onOpen: (() => void) | undefined;
  /** absent when the PC would cancel nothing */
  readonly onCancel: (() => void) | undefined;
}

/** The only task: one line with everything on it. */
function LoneTask({ shown: { task, now }, outgoing, reportable, onOpen, onCancel }: TaskProps) {
  const t = useT();
  const { report, visible, toggle } = useWorkerReport(task);
  const agent = agentDisplayLabel(outgoing ? task.to_agent : task.from_agent);
  return <div className="chat-delegation flex flex-wrap items-center gap-[var(--space-2)] min-w-0 px-[var(--space-3)] py-[var(--space-2)] text-sm"
    data-state={now.waiting ? "waiting" : now.state}>
    <Forward aria-hidden="true" className={`shrink-0 size-4 text-text-dim ${outgoing ? "" : "-scale-x-100"}`} />
    <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap" title={task.summary}>
      <span className="font-medium text-text-strong">{outgoing ? t("Delegated to {agent}", { agent }) : t("Task from {agent}", { agent })}</span>
      <span className="text-text-dim"> · {task.summary}</span>
    </span>
    <UiBadge tone={stateTone(now)}>{stateLabel(now, t)}</UiBadge>
    {onOpen && <button type="button" className={LONE_ACTION_CLS} title={t("Opens the other pane")} onClick={onOpen}>
      {t("Open pane")}<ArrowUpRight aria-hidden="true" className="size-3" />
    </button>}
    {onCancel && <button type="button" className={LONE_ACTION_CLS} onClick={onCancel}>{t("Cancel")}</button>}
    {reportable && <div className="basis-full min-w-0 text-sm">
      <button type="button" className={CHAT_OUTCOME_ACTION_CLS} disabled={report === "loading"} aria-expanded={visible} onClick={toggle}>
        {visible ? t("Hide worker report") : t("View worker report")}
      </button>
      <ReportText report={report} />
    </div>}
  </div>;
}

const LONE_ACTION_CLS = `${CHAT_OUTCOME_ACTION_CLS} [@media(pointer:coarse)]:min-w-[var(--touch-target)]`;
const ROW_FOCUS_CLS = "focus-visible:outline-offset-[var(--ring-inset-offset)]";
const MENU_ITEM_CLS = "[@media(pointer:coarse)]:min-h-[var(--touch-target)]";

/** One of several: the row opens its pane, and what else can be done is in its menu. On a narrow pane it takes two lines. */
function TaskRow({ shown: { task, now, rank, name }, outgoing, reportable, onOpen, onCancel }: TaskProps) {
  const t = useT();
  const { report, visible, toggle } = useWorkerReport(task);
  const [menu, setMenu] = useState(false);
  const agent = outgoing ? task.to_agent : task.from_agent;
  const state = stateLabel(now, t);
  return <li className="chat-delegation min-w-0 text-sm" data-state={now.waiting ? "waiting" : now.state}>
    <div className="flex items-center min-w-0 hover-fine:hover:bg-hover">
      <button type="button" disabled={!onOpen} title={task.summary} onClick={onOpen}
        className={`chat-delegation-open flex flex-1 min-w-0 items-center gap-x-[var(--space-2)] min-h-[var(--control-h)] [@media(pointer:coarse)]:min-h-[var(--touch-target)] pl-[var(--space-3)] pr-[var(--space-1)] py-[var(--space-1)] border-0 bg-transparent text-left text-text-dim cursor-pointer disabled:cursor-default [@container_(max-width:32rem)]:flex-wrap ${ROW_FOCUS_CLS}`}>
        <span className="flex items-center gap-[var(--space-1-5)] min-w-0 max-w-[60%] [@container_(max-width:32rem)]:max-w-none [@container_(max-width:32rem)]:basis-full">
          <span className="chat-delegation-name truncate font-medium text-text-strong">{name}</span>
          <AgentMark agent={agent ?? "agent"} size={14} className="flex-none" />
        </span>
        <span className="flex flex-none items-center order-last [@container_(max-width:32rem)]:order-none">
          {rank === NEEDS || rank === FAILED ? <UiBadge tone={stateTone(now)}>{state}</UiBadge>
            : <span className={`text-meta ${rank === WORKS ? "text-status-working" : ""}`}>{state}</span>}
        </span>
        <span className="chat-delegation-summary flex-1 min-w-0 truncate text-meta">{task.summary}</span>
      </button>
      <UiMenu open={menu} onOpenChange={setMenu}>
        <UiMenuTrigger aria-label={t("Actions for {name}", { name })} title={t("Actions for {name}", { name })}
          className={`icon-button flex-none text-text-dim [@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)] ${ROW_FOCUS_CLS}`}>
          <Ellipsis aria-hidden="true" />
        </UiMenuTrigger>
        <UiMenuContent aria-label={t("Actions for {name}", { name })} onBack={() => setMenu(false)}>
          <UiMenuItem className={MENU_ITEM_CLS} disabled={!onOpen} onClick={onOpen}><ArrowUpRight aria-hidden="true" />{t("Open pane")}</UiMenuItem>
          {reportable && <UiMenuItem className={MENU_ITEM_CLS} disabled={report === "loading"} onClick={toggle}>
            <FileText aria-hidden="true" />{visible ? t("Hide worker report") : t("View worker report")}
          </UiMenuItem>}
          {onCancel && <UiMenuItem className={MENU_ITEM_CLS} onClick={onCancel}><X aria-hidden="true" />{t("Cancel task")}</UiMenuItem>}
        </UiMenuContent>
      </UiMenu>
    </div>
    {report !== null && report !== "loading" && <div className="px-[var(--space-3)] pb-[var(--space-2)]"><ReportText report={report} /></div>}
  </li>;
}

/** Two tasks or more: one line that counts them and names who needs the person, and the rows once it is opened. */
function TaskList({ tasks, outgoing, children }: { tasks: readonly Shown[]; outgoing: boolean; children: ReactNode }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const listId = useId();
  const count = (rank: Rank): number => tasks.filter((shown) => shown.rank === rank).length;
  const needing = tasks.filter((shown) => shown.rank === NEEDS);
  const names = [...needing.slice(0, 2).map(({ name }) => name), ...(needing.length > 2 ? ["…"] : [])].join(", ");
  const counts = [
    count(WORKS) > 0 && t("{n} working", { n: count(WORKS) }),
    count(FAILED) > 0 && t("{n} failed", { n: count(FAILED) }),
    count(FINISHED) > 0 && t("{n} finished", { n: count(FINISHED) }),
  ].filter(Boolean).join(" · ");
  return <>
    <button type="button" aria-expanded={open} aria-controls={open ? listId : undefined} onClick={() => setOpen(!open)}
      className={`chat-delegations-line flex w-full min-w-0 items-center gap-[var(--space-2)] min-h-[var(--control-h)] [@media(pointer:coarse)]:min-h-[var(--touch-target)] px-[var(--space-3)] py-[var(--space-1)] border-0 bg-transparent text-left text-sm text-text-dim cursor-pointer hover-fine:hover:bg-hover ${ROW_FOCUS_CLS}`}>
      <Forward aria-hidden="true" className={`flex-none size-4 ${outgoing ? "" : "-scale-x-100"}`} />
      <span className="flex flex-1 min-w-0 flex-wrap items-center gap-x-[var(--space-2)] gap-y-[var(--space-half)]">
        <span className="font-medium text-text-strong [@container_(max-width:32rem)]:sr-only">{outgoing ? t("Delegated tasks") : t("Received tasks")}</span>
        {needing.length > 0 && <UiBadge tone="warning" className="chat-delegations-needs [&.chat-delegations-needs]:shrink min-w-0 max-w-full">
          {/* a task this pane was given waits here, on this pane's own card */}
          <span className="truncate leading-[var(--lh-tight)]">{!outgoing ? t("Needs you") : needing.length === 1 ? t("Needs you: {names}", { names }) : t("{n} need you: {names}", { n: needing.length, names })}</span>
        </UiBadge>}
        {counts && <span className="whitespace-nowrap">{counts}</span>}
      </span>
      <ChevronDown aria-hidden="true" className={`flex-none size-4 ${open ? "rotate-180" : ""}`} />
    </button>
    {/* its height cuts a row through, so a longer list is seen to go on */}
    {open && <ul id={listId} className="chat-delegations-list m-0 p-0 list-none max-h-[min(40dvh,calc(var(--row-h)*5.3))] overflow-x-hidden overflow-y-auto divide-y divide-border-hairline border-t [border-top-width:var(--hairline)] border-border-hairline">{children}</ul>}
  </>;
}

/**
 * The tasks between this pane and others, those it handed over apart from those it was given: which pane, how it goes,
 * and Cancel while it is not over, in a pane the page drives, on this PC's own tasks (a PC reached through this one
 * refuses a cancel). What the target asks its person stays on the target's own cards. A task that is over leaves once
 * the pane had its next turn (`endedTurn`, lastEndedTurn) to read it in; the PC forgets it by itself after a while.
 */
export function DelegationCards({ paneId, interactive, endedTurn = null }: { paneId: string; interactive: boolean; endedTurn?: number | null }) {
  const t = useT();
  const machineId = useMachineId();
  const all = useDelegations(machineId);
  const own = useMemo(() => all.filter((task) => (task.from === paneId || task.to === paneId) && !task.taken_back), [all, paneId]);
  const roster = useRoster(machineId, own.length > 0);
  const openPane = useContext(PaneOpenContext);
  const [failed, setFailed] = useState<string | null>(null);
  if (own.length === 0 || !machineId) return null;
  const cancel = (task: Delegation) => {
    setFailed(null);
    postJson(machinePath(machineId, "delegations/cancel"), { id: task.id }).catch((error: unknown) => {
      setFailed(error instanceof Error && error.message ? error.message : t("Could not cancel the task"));
    });
  };
  const show = (task: Delegation): Shown[] => {
    const other = task.from === paneId ? task.to : task.from;
    // the pane speaks for its last task alone, and only while the agent that took it is there
    const last = !all.some((later) => later.to === task.to && later.created_at > task.created_at);
    const worker = last ? roster?.panes.find((pane) => pane.pane_id === task.to && (!task.to_agent || pane.agent === task.to_agent)) : undefined;
    const now = standing(task, worker);
    const rank = rankOf(now);
    const ended = task.state === "unknown" && worker && isAgentAtRest(worker.agent_status) ? Math.max(task.updated_at, worker.changed_at ?? 0) : task.updated_at;
    if (rank >= FAILED && endedTurn !== null && ended < endedTurn) return [];
    const name = paneName(roster, other, paneId, t) ?? agentDisplayLabel(task.from === paneId ? task.to_agent : task.from_agent);
    return [{ task, now, rank, name }];
  };
  const shown = own.flatMap(show).sort((a, b) => a.rank - b.rank);
  const local = interactive && machineId === LOCAL_MACHINE;
  const groups = [true, false].map((outgoing) => ({ outgoing, tasks: shown.filter(({ task }) => (task.from === paneId) === outgoing) })).filter(({ tasks }) => tasks.length > 0);
  if (groups.length === 0) return null;
  return <UiFrame className="chat-delegations @container w-full my-[var(--space-1)]" role="group" aria-label={t("Delegated tasks")}>
    {groups.map(({ outgoing, tasks }) => {
      const Task = tasks.length === 1 ? LoneTask : TaskRow;
      const items = tasks.map((one) => <Task key={one.task.id} shown={one} outgoing={outgoing} reportable={local && !!one.task.task_id}
        onOpen={openPane ? () => openPane(machineId, outgoing ? one.task.to : one.task.from) : undefined}
        onCancel={local && !DELEGATION_ENDED.has(one.task.state) ? () => cancel(one.task) : undefined} />);
      return <UiFramePanel key={outgoing ? "handed" : "given"} className="overflow-hidden">
        {tasks.length === 1 ? items : <TaskList tasks={tasks} outgoing={outgoing}>{items}</TaskList>}
      </UiFramePanel>;
    })}
    {failed && <p className="m-0 px-[var(--space-2)] py-[var(--space-1)] text-sm text-status-blocked" role="alert">{failed}</p>}
  </UiFrame>;
}
