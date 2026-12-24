/** What an agent works through beside its answer, at the message box: the plan it keeps, what it started in the background, and the pages it put on the web. The looks are the old client's. */
import { Popover } from "@base-ui/react/popover";
import { AppWindow, ChevronDown, ChevronRight, Circle, CircleAlert, CircleCheck, CircleDot, CircleSlash, CircleX, ExternalLink, Layers, ListChecks, type LucideIcon } from "lucide-react";
import { type ReactNode, type Ref, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type Page, type Pane, type Step, type Task, Work } from "../../protocol/v1.ts";
import { handy, useBack } from "../back.ts";
import { within } from "../outbox.ts";
import { StatusSign, useNarrow, useNow } from "../parts.tsx";
import { settings } from "../settings.ts";
import { Sheet } from "../sheet.tsx";
import { fetch } from "../way.ts";
import { since, spent } from "../words.ts";
import { more } from "./more-words.ts";
import { t } from "./words.ts";

/** So long at least between two looks, as an agent at work writes all the time; and until the next one where no answer came. */
const PAUSE_MS = 2_000, AGAIN_MS = 10_000, PATIENCE_MS = 20_000;

/** What goes on there, read again when the record has grown or the agent does something else, as long as `asks`; null where nobody knows, as from an Ovis of before. */
function useWork(at: string, { chat, status, background }: Pane, asks: boolean): Work | null {
  const [work, setWork] = useState<Work | null>(null), look = useRef(() => {});
  useEffect(() => () => setWork(null), [at]);
  useEffect(() => {
    if (!asks) return;
    const over = new AbortController();
    let busy = false, wanted = false, timer: ReturnType<typeof setTimeout> | undefined;
    const read = async (): Promise<void> => {
      busy = true;
      wanted = false;
      // a PC that cannot be reached answers too, by whoever stands before it
      const told = await fetch(`${at}/work${settings.artifacts ? "?pages" : ""}`, { signal: within(PATIENCE_MS, over.signal) }).then(async (answer) => answer.ok ? Work.safeParse(await answer.json()).data ?? null : answer.status === 404 ? null : undefined).catch(() => undefined);
      if (over.signal.aborted) return;
      if (told !== undefined) setWork(told);
      // one that does not know what is asked will not learn it on the way
      if (told === null) return;
      if (!told) wanted = true;
      timer = setTimeout(() => { busy = false; if (wanted) void read(); }, told ? PAUSE_MS : AGAIN_MS);
    };
    look.current = () => { if (busy) wanted = true; else void read(); };
    return () => { over.abort(); clearTimeout(timer); look.current = () => {}; };
  }, [at, asks]);
  useEffect(() => { look.current(); }, [at, chat, status, background, asks]);
  return work;
}

const onTurn = (turned: () => void): (() => void) => { document.addEventListener("visibilitychange", turned); return () => document.removeEventListener("visibilitychange", turned); };
/** Whether this page is one that can be seen, and in no tab behind another. */
const useShown = (): boolean => useSyncExternalStore(onTurn, () => !document.hidden);

type State = Task["state"] | Step["state"];
const SIGNS: Readonly<Record<State, [LucideIcon, string]>> = {
  runs: [CircleDot, "text-working"], now: [CircleDot, "text-working"], open: [Circle, "text-dim"], done: [CircleCheck, "text-done"],
  failed: [CircleX, "text-blocked"], lost: [CircleAlert, "text-blocked"], cancelled: [CircleSlash, "text-dim"],
};

/** How far the plan is and how many run in the background, and beside it how many pages were put on the web, for who wants to know. A press shows all of it. `seen`: this chat is on the screen. `live`: its PC is there. */
export function Going({ at, pane, seen, live }: { at: string; pane: Pane; seen: boolean; live: boolean }) {
  const { tasks, plan, pages = [] } = useWork(at, pane, useShown() && seen && live) ?? { tasks: [], plan: [] };
  const listed = settings.artifacts && pages.length > 0;
  return <>
    {tasks.length + plan.length > 0 && <Beside tasks={tasks} plan={plan} pane={pane} seen={seen} tight={listed} />}
    {listed && <Chip label={more.pages} says={more.pagesOf(pages.length)} look="text-dim hover:bg-hover" seen={seen} inside={(ref) => <Pages ref={ref} pages={pages} />}>
      <AppWindow size={14} className="flex-none" /><span><span className="@min-[28rem]:hidden">{pages.length}</span><span className="hidden @min-[28rem]:inline">{more.pagesOf(pages.length)}</span></span></Chip>}
  </>;
}

/** `tight`: another one stands beside it, and the name of the model has its place too. */
function Beside({ tasks, plan, pane, seen, tight }: Pick<Work, "tasks" | "plan"> & { pane: Pane; seen: boolean; tight: boolean }) {
  const run = tasks.filter(({ state }) => state === "runs").length, done = plan.filter(({ state }) => state === "done").length, current = plan.find(({ state }) => state === "now")?.title;
  const works = pane.status === "working" && !pane.background, goesOn = run > 0 || done < plan.length;
  const label = plan.length === 0 ? more.behind : tasks.length === 0 ? more.plan : more.planAndBehind;
  const says = [...plan.length > 0 ? [`${more.plan}: ${more.doneOf(done, plan.length)}`] : [], ...current ? [current] : [], ...run > 0 ? [more.run(run)] : plan.length === 0 ? [more.behind] : []].join(" · ");
  return <Chip label={label} says={says} look={!goesOn ? "text-dim hover:bg-hover" : pane.status === "blocked" ? "bg-blocked-soft text-blocked" : works ? "bg-working-soft text-working" : "bg-pill text-text"} seen={seen} inside={(ref) => <All ref={ref} tasks={tasks} plan={plan} done={done} />}>
    {plan.length > 0 && <><ListChecks size={14} className="hidden flex-none @min-[24rem]:block" /><span className="flex-none"><span className="hidden @min-[28rem]:inline">{more.plan} </span>{done}/{plan.length}</span>{current && <span className={`hidden max-w-56 truncate ${tight ? "@min-[48rem]:block" : "@min-[40rem]:block"}`}>· {current}</span>}</>}
    {plan.length > 0 && run > 0 && <i className="hidden h-4 w-px flex-none bg-current opacity-40 @min-[24rem]:block" />}
    {(run > 0 || plan.length === 0) && <>{run > 0 ? <StatusSign status="working" background={!works} /> : <Layers size={14} className="flex-none" />}
      <span className={`flex-none ${plan.length > 0 ? "hidden @min-[24rem]:block" : ""}`}>{run > 0 && <span className={plan.length > 0 ? "" : "@min-[28rem]:hidden"}>{run}</span>}{plan.length === 0 && <span className="hidden @min-[28rem]:inline">{run > 0 ? more.run(run) : more.behind}</span>}</span></>}
  </Chip>;
}

/** A chip in the row of the box, whose press opens what is `inside`: over the box, or from below in a narrow window. */
function Chip({ label, says, look, seen, inside, children }: { label: string; says: string; look: string; seen: boolean; inside: (list: Ref<HTMLDivElement>) => ReactNode; children: ReactNode }) {
  const narrow = useNarrow(), [open, setOpen] = useState(false), button = useRef<HTMLButtonElement>(null), list = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!seen) setOpen(false); }, [seen]);
  // from below it is a sheet, which has this itself
  useBack(() => setOpen(false), open && !narrow && handy());
  return <>
    <Popover.Root open={open && !narrow} onOpenChange={setOpen}>
      <Popover.Trigger ref={button} aria-label={says} title={says} className={`relative flex h-8.5 flex-none items-center gap-1.5 rounded-full px-2.5 text-xs tabular-nums touch:after:absolute touch:after:inset-x-0 touch:after:-inset-y-1.25 ${look}`}>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner anchor={() => button.current?.closest("form") ?? null} side="top" align="start" sideOffset={8} collisionPadding={8} className="z-10">
          <Popover.Popup initialFocus={list} aria-label={label} className="flex max-h-[min(var(--available-height),26rem)] w-(--anchor-width) flex-col overflow-hidden rounded-lg border border-hair-strong bg-pop text-text shadow-menu outline-none">{inside(list)}</Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
    {open && narrow && <Sheet label={label} open onClose={() => { setOpen(false); button.current?.focus({ preventScroll: true }); }} focus={() => list.current}>{inside(list)}</Sheet>}
  </>;
}

const HEAD = "flex items-baseline gap-2 px-2 pt-2 pb-1 text-xs font-medium text-dim", LIST = "min-h-0 overflow-y-auto overscroll-contain p-1 outline-none max-wide:px-2 max-wide:pb-4 [scrollbar-width:thin]";

function All({ ref, tasks, plan, done }: Pick<Work, "tasks" | "plan"> & { ref: Ref<HTMLDivElement>; done: number }) {
  const run = tasks.filter(({ state }) => state === "runs"), ended = tasks.filter(({ state }) => state !== "runs"), failed = ended.filter(({ state }) => state === "failed" || state === "lost").length;
  const [unfolded, unfold] = useState(run.length + plan.length === 0), Fold = unfolded ? ChevronDown : ChevronRight;
  return (
    // its beginning is what whoever opens it reads first, and not what could be pressed at its end
    <div ref={ref} tabIndex={-1} className={LIST}>
      {plan.length > 0 && <section aria-label={more.plan}>
        <h3 className={HEAD}>{more.plan}<span className="font-normal tabular-nums">{more.doneOf(done, plan.length)}</span></h3>
        <i className="mx-2 mb-1.5 block h-1 overflow-hidden rounded-full bg-key"><i className={`block h-full rounded-full ${done === plan.length ? "bg-done" : "bg-working"}`} style={{ width: `${done / plan.length * 100}%` }} /></i>
        <ol>{plan.map((step, i) => <Row key={i} {...step} />)}</ol>
      </section>}
      {tasks.length > 0 && <section aria-label={more.behind} className={plan.length > 0 ? "mt-1 border-t border-hair" : ""}>
        <h3 className={HEAD}>{more.behind}</h3>
        {run.length > 0 ? <ul>{run.map((task) => <Row key={task.id} {...task} />)}</ul> : <p className="px-2 py-1 text-sm text-dim">{more.noneRuns}</p>}
        {ended.length > 0 && <><button type="button" aria-expanded={unfolded} className="flex min-h-8 w-full items-center gap-1 rounded-md px-2 text-left text-xs text-dim tabular-nums hover:bg-hover hover:text-text touch:min-h-11" onClick={() => unfold(!unfolded)}>
          <Fold size={14} className="flex-none" />{more.ended(ended.length)}{failed > 0 && <span className="text-blocked">· {t.failedOnes(failed)}</span>}</button>
          {unfolded && <ul>{ended.map((task) => <Row key={task.id} {...task} />)}</ul>}</>}
      </section>}
    </div>
  );
}

function Row({ title, state, began, ended }: Pick<Task, "title" | "began" | "ended"> & { state: State }) {
  const [Sign, tint] = SIGNS[state], goesOn = state === "runs" || state === "now";
  return <li className="flex gap-2 px-2 py-1" data-state={state}><Sign size={14} className={`mt-0.75 flex-none ${tint}`} aria-hidden />
    <span className="flex min-w-0 flex-col text-sm"><span className={`wrap-anywhere ${state === "open" ? "text-dim" : ""}`}>{title}</span>
      <span className="text-xs text-dim tabular-nums">{more.states[state]}{began !== null && state !== "lost" && (goesOn ? <Since at={began} /> : ended !== null && <> · {spent(ended - began)}</>)}</span></span></li>;
}

/** Each by its title, with when it was put there last. */
function Pages({ ref, pages }: { ref: Ref<HTMLDivElement>; pages: readonly Page[] }) {
  const now = useNow(60_000);
  return <div ref={ref} tabIndex={-1} className={LIST}>
    <h3 className={HEAD}>{more.pages}</h3>
    <ul>{pages.map(({ url, title, at }) => <li key={url}><a href={url} target="_blank" rel="noreferrer" className="flex gap-2 rounded-md px-2 py-1 hover:bg-hover touch:min-h-11">
      <AppWindow size={14} className="mt-0.75 flex-none text-dim" aria-hidden /><span className="flex min-w-0 flex-1 flex-col text-sm"><span className="wrap-anywhere">{title ?? url}</span>{at !== null && <span className="text-xs text-dim">{since(at, now)}</span>}</span><ExternalLink size={14} className="flex-none self-center text-dim" aria-hidden /></a></li>)}</ul>
  </div>;
}

/** How long it goes on by now. */
const Since = ({ at }: { at: number }) => { const now = useNow(1_000); return <> · {spent(now - at)}</>; };
