import { ListTodo, X } from "lucide-react";
import { type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useBack } from "../back.ts";
import { Edge, useSize } from "../edge.tsx";
import { type Choice, useSheet } from "../more.tsx";
import { type News, waits } from "../news.ts";
import { answerTo, type Outbox } from "../outbox.ts";
import { Mark, SMALL as SMALL_TOOL, StatusSign, TOOL, useNarrow, useNow } from "../parts.tsx";
import { linkTo, paneOf, pcOf, type Pcs } from "../pcs.ts";
import type { Pane } from "../../../../packages/wire/v1.ts";
import { Arrivals, type Pending } from "../pending.ts";
import { isOpen, keep, keeps, onOpen, show } from "../pending-open.ts";
import type { ReadMarks } from "../read.ts";
import { runOf } from "../run.ts";
import { awayAt, shows, use } from "../used.ts";
import { age, language } from "../words.ts";
import { nameOf } from "../workspaces.ts";
import { Behind, ROW, SMALL } from "./rows.tsx";

const WORDS = {
  en: { pending: "Pending", now: (n: number) => `Pending, ${n} waiting`, none: "Nobody waits for you.", close: "Close pending", keep: "Keep until I close it", done: (name: string) => `Done with ${name}`, width: "Width of pending", from: (name: string) => `from ${name}` },
  ko: { pending: "대기 중", now: (n: number) => `대기 중, ${n}개`, none: "기다리는 에이전트가 없어요.", close: "대기 중 닫기", keep: "닫을 때까지 남겨 두기", done: (name: string) => `${name} 완료`, width: "대기 중 너비", from: (name: string) => `${name}에서 시작` },
  ja: { pending: "確認待ち", now: (n: number) => `確認待ち、${n} 件`, none: "確認を待っているエージェントはありません。", close: "確認待ちを閉じる", keep: "自分で閉じるまで残す", done: (name: string) => `${name} を確認済みにする`, width: "確認待ちの幅", from: (name: string) => `${name} が起動` },
  zh: { pending: "待处理", now: (n: number) => `待处理，${n} 个`, none: "没有等待你处理的 Agent。", close: "关闭待处理", keep: "保留到我关闭为止", done: (name: string) => `将 ${name} 标为已处理`, width: "待处理列表的宽度", from: (name: string) => `由 ${name} 启动` },
}[language];

/** So much of its width a terminal keeps; where that is not left the panel lies over the page. */
const ROOM = 480;
const LEAST = 240, USUAL = 300;
const WIDTH = "ovis:next-pending-width";

const changed = new Set<() => void>(), onRows = (tell: () => void): (() => void) => { changed.add(tell); return () => { changed.delete(tell); }; }, arrivals = new Arrivals();
let heard: Pcs | undefined, all: readonly Pending[] = [];
/** Which finish of a pane it is: also where nobody knows when that was, or the PC says of the next one no more than of this. */
const finishOf = ({ turn, pane }: Pending): string => `${turn}|${pane.since}`;
/** The finish of each pane that somebody looked at. */
const looked = new Map<string, string>();
/** Somebody looked at a finish which `keeps` leaves in the row `key` until they close it. */
export function saw(key: string, pane: Pane): void {
  // the same PC by another address may say something older
  const row = all.find((one) => one.key === key && one.pane.since === pane.since);
  if (row && looked.get(key) !== finishOf(row)) {
    looked.set(key, finishOf(row));
    all = [...all];
    for (const tell of changed) tell();
  }
}
/** Hears of every change from here on, also while nobody sees the page. */
function begin(pcs: Pcs, read: ReadMarks): void {
  if (heard) return;
  heard = pcs;
  let next = all;
  const hear = (): void => { next = arrivals.follow(pcs.latest(), read.panes()); }, tell = (): void => { all = next; for (const tell of changed) tell(); };
  pcs.each(hear);
  // shown as the rest of the page is, which is told of many changes at once
  pcs.subscribe(tell);
  read.subscribe(() => { hear(); tell(); });
  hear();
  all = next;
}
const useRows = (): readonly Pending[] => useSyncExternalStore(onRows, () => all);

const useOpen = (): boolean => useSyncExternalStore(onOpen, isOpen);

/** The button that opens and closes it, with how many wait: on a PC in the head of the pane, where that has room, or of a file on the whole page, and on a phone in that of the list (`phone`). */
export function Toggle({ phone = false }: { phone?: boolean }): ReactNode {
  const open = useOpen(), { length } = useRows();
  if (useNarrow() !== phone) return null;
  return <button type="button" data-pending data-own="" {...open ? shows("pending_open") : use("pending_open")} className={`${TOOL} aria-pressed:bg-hover`} aria-label={WORDS.now(length)} title={WORDS.pending} aria-pressed={open} onClick={({ currentTarget }) => { if (open) return close(); show(true); requestAnimationFrame(() => { if (!currentTarget.isConnected) toButton(); }); }}><ListTodo size={16} />
    {length > 0 && <b aria-hidden className="absolute top-0.5 right-0.5 min-w-4 rounded-full bg-accent px-1 text-center text-xs/4 font-semibold text-bg">{length}</b>}</button>;
}
/** The same in the menu of the pane, where its head has no room for the button. */
export const choice = (): Choice => ({ icon: ListTodo, label: WORDS.pending, uses: isOpen() ? null : "pending_open", hint: String(all.length || ""), act: () => show(!isOpen()) });

/** Beside the page, or over it. `bare`: no pane, box or file is on the screen, whose head has the button. `covers` is told when it hides what is under it. */
export function Side({ pcs, bare, covers, ...told }: Given & { pcs: Pcs; bare: boolean; covers: (all: boolean) => void }): ReactNode {
  useState(() => begin(pcs, told.read));
  const open = useOpen(), narrow = useNarrow(), sheet = useSheet(narrow), drawer = open && narrow && sheet !== null;
  useEffect(() => { covers(drawer); }, [drawer]);
  useBack(() => show(false), drawer);
  if (narrow) return sheet && <sheet.FromRight label={WORDS.pending} open={open} onClose={() => show(false)}><Rows {...told} chose={() => show(false)} /></sheet.FromRight>;
  return open ? <Column {...told} bare={bare} /> : bare && <div className="fixed top-1 right-2 z-10"><Toggle /></div>;
}

/** The keyboard goes to the button, which stands elsewhere now, or to the menu that has it. */
const toButton = (): void => (document.querySelector<HTMLElement>("button[data-pending]") ?? [...document.querySelectorAll<HTMLElement>("main.pane > header button[aria-haspopup=menu]")].at(-1))?.focus();
function close(): void {
  show(false);
  requestAnimationFrame(toButton);
}

function Column({ bare, ...told }: Given & { bare: boolean }): ReactNode {
  const box = useRef<HTMLElement>(null), [size, resize] = useSize(WIDTH), [over, setOver] = useState(false);
  useLayoutEffect(() => {
    const own = box.current!, root = own.parentElement!, whole = own.parentElement!.querySelector<HTMLElement>("[data-page]")!, page = whole.querySelector<HTMLElement>("main.pane");
    const chosen = page?.querySelector<HTMLElement>("section:has(> [data-on])") ?? page?.querySelector<HTMLElement>("section.absolute") ?? whole;
    const measure = (): void => {
      // not under a finger that draws an edge aside: once it lets go
      if (document.querySelector("[role=separator]:active")) return;
      // as it would be beside the page, whichever way it is now: so one never leads to the other and back
      own.style.position = "static";
      const left = chosen.getBoundingClientRect().width;
      own.style.position = "";
      setOver(left < ROOM);
    };
    measure();
    const sizes = new ResizeObserver(measure), later = (): void => { requestAnimationFrame(measure); };
    for (const one of [root, chosen]) sizes.observe(one);
    for (const end of ["pointerup", "pointercancel"]) window.addEventListener(end, later);
    return () => { sizes.disconnect(); for (const end of ["pointerup", "pointercancel"]) window.removeEventListener(end, later); };
  });
  const room = (): number => box.current!.offsetWidth + box.current!.parentElement!.querySelector<HTMLElement>("[data-page]")!.offsetWidth;
  return <>
    {!over && <Edge uses="pending_resize" way="across" label={WORDS.width} size={null} least={ROOM} most={(room) => room - LEAST} resize={(page) => resize(page === null ? null : room() - page)}
      className="relative z-10 w-0 flex-none cursor-col-resize outline-none before:absolute before:inset-y-0 before:-left-1 before:w-2 after:absolute after:inset-y-0 after:-left-px after:w-px hover:after:bg-line-strong focus-visible:after:bg-accent active:after:bg-accent" />}
    <aside ref={box} aria-label={WORDS.pending} style={{ width: size ?? USUAL }} className={`flex max-w-full flex-none flex-col border-l border-hair bg-chrome pt-safe text-sm ${over ? "fixed inset-y-0 right-0 z-20 shadow-drawer" : /* over the end of the status bar, which goes on past a narrow page */ "relative"}`}>
      <header className="flex flex-none items-center gap-2 pr-1.5 pl-4 wide:h-10.25"><h2 className="min-w-0 flex-1 truncate font-semibold text-strong">{WORDS.pending} <Count /></h2>
        {bare ? <Toggle /> : <button type="button" className={`${TOOL} text-dim`} aria-label={WORDS.close} title={WORDS.close} onClick={close}><X size={16} /></button>}</header>
      <Rows {...told} chose={over ? close : undefined} />
    </aside>
  </>;
}

const Count = (): ReactNode => { const { length } = useRows(); return length > 0 && <span className="font-normal text-faint tabular-nums">{length}</span>; };

/** So long the rows stay after a finger has gone, which often comes back at once. */
const STAYS_MS = 1_000;

/** `news` is what a note tells on top of the page, and not here yet at first. */
interface Given { read: ReadMarks; news: News | null; outbox: Outbox }
const NEVER = () => () => {};

/** What it asks, also of whoever takes the page that it handed over, or said last. */
const saidOf = ({ question, pane }: Pending): string | null | undefined => question?.text || question?.about || (pane.handed ? `“${pane.handed.reason}”` : pane.said);

/** Everyone who waits. No row moves or goes under a pointer or a finger: they settle once it has left. */
function Rows({ read, news, outbox, chose }: Given & { chose: (() => void) | undefined }): ReactNode {
  const now = useNow(), waiting = useRows(), [held, setHeld] = useState<readonly Pending[] | null>(null), letting = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hold = (): void => { clearTimeout(letting.current); setHeld((held) => held ?? waiting); };
  const letGo = (ms: number): void => { clearTimeout(letting.current); letting.current = setTimeout(() => setHeld(null), ms); };
  useEffect(() => () => clearTimeout(letting.current), []);
  const keeping = useSyncExternalStore(onOpen, keeps), kept = useRef<HTMLInputElement>(null);
  const those = held ?? waiting, live = new Map(waiting.map((one) => [one.key, one])), onTop = useSyncExternalStore(news?.subscribe ?? NEVER, () => news?.items());
  // no note tells on top what a row here says too, before anybody sees it; but for one through which somebody gave an answer, which says what became of that
  useLayoutEffect(() => {
    for (const { key, address, pane, question, ends } of onTop ?? []) if (!ends && those.some(({ key: row }) => row === `${address}|${pane.id}` && (live.get(row)?.kind === "question") === waits({ question, pane }) && live.has(row)) && !(question && answerTo(outbox.items(), address, question))) news!.drop(key);
  });
  /** The row goes under the button that somebody pressed by a key: the keyboard goes on from the next one. */
  const end = ({ currentTarget, detail }: MouseEvent, { key, pane }: Pending): void => {
    const row = currentTarget.closest("li")!, next = (row.nextElementSibling ?? row.previousElementSibling)?.querySelector("a");
    read.add(key, pane);
    if (detail === 0) requestAnimationFrame(() => { if (!currentTarget.isConnected) (next?.isConnected ? next : kept.current)?.focus(); });
  };
  return <>{those.length === 0 ? <p className="min-h-0 flex-1 px-4 py-2 text-dim">{WORDS.none}</p> : <ul className="scrolls min-h-0 flex-1 pb-safe pl-2 touch:text-base" onPointerEnter={hold} onPointerDown={hold} onPointerLeave={({ pointerType }) => { if (pointerType !== "touch") letGo(0); }} onTouchEnd={() => letGo(STAYS_MS)} onTouchCancel={() => letGo(STAYS_MS)}>
    {those.map((stood) => {
      const one = live.get(stood.key) ?? stood, { key, pc, workspace, pane, kind } = one, isOver = !live.has(key);
      const starter = pane.parent === undefined ? undefined : paneOf(pc, pane.parent);
      // as high as it was when the rows were held, or those below would move
      const said = saidOf(one), hasLine = held ? saidOf(stood) : said;
      // one that waits no more may have ended, and its id be that of another terminal by now: it leads nowhere then
      const href = isOver && !isStill(stood) ? undefined : linkTo(pc, pane.id);
      const press = (event: MouseEvent): void => {
        if (!href) return;
        if (!event.metaKey && !event.ctrlKey && !event.shiftKey) chose?.();
      };
      const isLooked = keeping && kind === "done" && looked.get(key) === finishOf(one);
      return <li key={key} {...awayAt(pc.address)} className="flex items-center"><a {...use("pending_agent")} href={href} onClick={press} data-over={isOver || undefined} data-looked={isLooked || undefined} className={`${ROW} min-w-0 flex-1 py-1.5 hover:bg-row-hover touch:min-h-11 ${isOver ? "opacity-60" : ""}`}>
        <Mark agent={pane.agent} size={16} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2"><b className={`title min-w-0 truncate leading-5 ${isLooked ? "text-dim" : "font-medium text-text"}`}>{pane.title}</b><Behind lit={false}>{[starter && WORDS.from(starter.title), nameOf(workspace), pc.id !== null && pc.name].filter(Boolean).join(" · ")}</Behind>
            {pane.since !== undefined && <small className={`flex-none text-faint tabular-nums ${SMALL}`}>{age(now - pane.since)}</small>}
            <span className="grid w-3.5 flex-none place-items-center"><StatusSign status={kind === "question" ? "blocked" : "done"} failed={kind === "failed"} /></span></span>
          {hasLine && <span className={`block truncate text-dim ${SMALL}`}>{said || "\u00a0"}</span>}
        </span>
      </a>
        {/* a question is done with by its answer, and a failure once its agent goes on: nothing here can say that of them. Nor of one that finished again under the pointer */}
        {kind === "done" && !isOver && finishOf(stood) === finishOf(one) && <button type="button" {...use("pending_done")} className={`${SMALL_TOOL} text-dim`} aria-label={WORDS.done(pane.title)} title={WORDS.done(pane.title)} onClick={(event) => end(event, one)}><X size={14} /></button>}</li>;
    })}
  </ul>}
    <label className="flex flex-none items-center gap-2 border-t border-hair px-4 py-2 text-dim touch:min-h-11"><input ref={kept} type="checkbox" {...use("pending_keep")} className="accent-accent" checked={keeping} onChange={({ target }) => keep(target.checked)} />{WORDS.keep}</label>
  </>;
}

/** Whether the pane that stood there is there now: only the run of its runtime can say that. */
function isStill({ pc, pane }: Pending): boolean {
  const now = heard!.views().find(({ address }) => address === pc.address), run = runOf(pc);
  return now?.connection === "live" && !pcOf(now)?.problem && run !== undefined && runOf(now) === run && paneOf(now, pane.id) !== undefined;
}
