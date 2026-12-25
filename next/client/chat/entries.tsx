import { Brain, Check, ChevronRight, FileDiff, FilePenLine, FileText, Images, LoaderCircle, Search, SquareTerminal, Wrench, X, type LucideIcon } from "lucide-react";
import { memo, type ReactNode, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { asksToAllow } from "../../protocol/plain.ts";
import type { Detail, Entry, Receipt } from "../../protocol/v1.ts";
import { SIGNS } from "../box/files.ts";
import { broken } from "../broken-words.ts";
import { saidOf } from "../card.tsx";
import { copyTold } from "../copy.ts";
import { Held } from "../held.tsx";
import { later } from "../later.ts";
import { type Attached, isTrouble, type Sent } from "../outbox.ts";
import { Counts, useNow } from "../parts.tsx";
import { chatSettings as settings } from "./settings.ts";
import { spent, t } from "./words.ts";
import { attachedIn, PICTURE, sentAs } from "./attached.ts";
import { answerOf } from "./card.tsx";
import { FileName } from "./file-name.tsx";
import { BoxAddress } from "./linked.tsx";
import { Markdown, Own, PictureAddress, Words } from "./markdown.tsx";
import { Folded, NoteRow } from "./notes.tsx";
import { isPath, sharedEnds } from "./paths.ts";
import type { ChatReader } from "./reader.ts";
import { type Kind, kindOf, type Row, type UnreadRow } from "./rows.ts";
import { upTo } from "./scroll.ts";

type Work = Extract<Row, { kind: "work" }>;
type Tool = Extract<Entry, { type: "tool" }>;

/** What the agent does now, for the row that says so: since when it works, or that it waits for an answer. */
export type Live = { status: "working" | "blocked" | "cut"; since: number | undefined; /** Why nobody can say how it goes on. */ says?: string } | null;

const LINE = "flex min-h-8.5 w-full items-center gap-2 rounded-md px-1 text-left text-sm text-dim touch:min-h-11";

/** One row of the chat. It is drawn again only when something in it changed, however long the chat is. */
export const RowView = memo((given: RowProps) => <Held of={given.row} instead={(again) => <RowBroke {...given} again={again} />}><RowIn {...given} /></Held>, (a, b) => a.reader === b.reader && a.act === b.act && a.live?.status === b.live?.status && a.live?.since === b.live?.since && a.live?.says === b.live?.says && a.agent === b.agent && same(a.row, b.row));

/** `agent`: what somebody calls the one that is talked with. */
interface RowProps { row: Row; live?: Live; agent?: string | undefined; reader: Reader; act: Acts }
/** One that cannot be drawn takes no other with it, and its words are there as they were written. */
function RowBroke({ row, act, again }: RowProps & { again: () => void }) {
  const text = row.kind === "entry" && "text" in row.entry ? row.entry.text : row.kind === "sent" && row.sent.what.kind === "message" ? row.sent.what.text : "";
  // of one's own message the same word sends it again
  const own = row.kind === "sent" && row.sent.what.kind === "message";
  return <><p className="text-sm text-dim">{broken.part} {!own && <button type="button" className="min-h-11 px-2 font-medium text-accent" onClick={again}>{t.tryAgain}</button>}</p>{text && <p className="text-chat break-words whitespace-pre-wrap">{text}</p>}{own && <Went sent={row.sent} act={act} said={newsOf(row.sent, row.waits?.n)} />}</>;
}
function RowIn({ row, live = null, agent = "", reader, act }: RowProps) {
  if (row.kind === "work") return <WorkRow work={row} live={live} reader={reader} />;
  if (row.kind === "foot") return <Foot text={row.text} at={row.at} />;
  if (row.kind === "unread") return <Unread row={row} agent={agent} act={act} />;
  if (row.kind === "sent") return row.sent.what.kind === "answer" ? <AnswerRow sent={row.sent} act={act} /> : <MessageRow {...row} act={act} />;
  const { entry } = row;
  switch (entry.type) {
    case "user": return <Mine entry={entry} reader={reader} unread={row.unread} />;
    case "text": return <>{entry.text !== "" && <div className="says"><Markdown text={entry.text} /></div>}<Pictures of={entry} reader={reader} /></>;
    case "note": return <NoteRow note={entry} />;
    // where they do not fit beside it, the files stand below what is said of all of them
    case "files": return <div className={`${LINE} flex-wrap gap-y-0 text-xs`}><FileDiff size={13} className="flex-none" /><b className="flex-none font-semibold text-strong">{t.filesChanged(entry.changed.length)}</b>{entry.changed.length > 1 && <Sum of={entry.lines} />}<Files names={entry.changed} of={entry} open /></div>;
  }
}

/** A message of a person, with its time and a copy of it: the same on its way and once the record has it. One that is `unread` is quieter. */
const Bubble = ({ text, files, sent = [], at, look = "", unread = false }: { text: string; files: readonly string[]; /** Paths of files they sent along. */ sent?: readonly string[]; at: number | null; look?: string; unread?: boolean | undefined }): ReactNode => <div className="flex flex-col items-end gap-1 wide:flex-row-reverse wide:gap-2 touch:flex-col">
  <div className={`me m-0 ml-auto w-fit max-w-[92%] min-w-0 rounded-xl rounded-br-sm border border-bubble-line text-chat/[1.65] wide:max-w-[80%] ${unread ? "px-3.5 py-1.5" : "bg-bubble px-4 py-3 text-strong"} ${look}`}><Said text={text} /><Files names={files} /><Files names={sent} called={sentAs} open /></div><Foot text={text} at={at} own />
</div>;

type Reader = Pick<ChatReader, "detail" | "picture">;

/** What somebody said. The pictures they sent along stand over it as they did on their way, the other files under it. */
function Mine({ entry, reader, unread }: { entry: Extract<Entry, { type: "user" }>; reader: Reader; unread: boolean | undefined }) {
  const { words, files } = attachedIn(entry.text), address = useContext(PictureAddress), pictures = files.filter((file) => address(file)), others = files.filter((file) => !address(file)), shots = useShots(pictures.length > 0);
  return <>
    <Pictures of={entry} reader={reader} look="justify-end" />
    {pictures.length > 0 && <div className={`${SHOTS} justify-end`}>{shots ? <shots.Shots urls={pictures.map((file) => address(file)!)} names={pictures.map(sentAs)} paths={pictures} /> : pictures.length > 1 && pictures.map((file) => <i key={file} className="size-36" />)}</div>}
    {(words !== "" || others.length > 0 || !(entry.pictures || pictures.length > 0)) && <Bubble text={words} files={entry.files} sent={others} at={entry.at} unread={unread} />}
  </>;
}

const useFoot = later(() => import("./foot.tsx")), useShots = later(() => import("./shots.tsx")), useStep = later(() => import("./step.tsx"));
const SHOTS = "mb-2 flex min-h-36 flex-wrap gap-2", NO_FILES: readonly Attached[] = [];
/** The pictures in what somebody said or a tool answered, and those that the agent drew. Their room is there before them. */
function Pictures({ of: { id, pictures = 0 }, reader, look = "" }: { of: Tool | Extract<Entry, { type: "user" | "text" }>; reader: Reader; look?: string }) {
  const part = useShots(pictures > 0);
  return pictures > 0 && <div className={`${SHOTS} ${look}`}>{part && <part.Shots urls={Array.from({ length: pictures }, (_, n) => reader.picture(id, n))} />}</div>;
}
/** When it was said, and copies of it. With a mouse its room is there before it. */
function Foot(what: { text: string; at: number | null; own?: boolean }) {
  const part = useFoot();
  return <div className={`foot flex flex-none items-center text-xs text-dim ${what.own ? "min-h-5 gap-1" : "mt-2 min-h-6 gap-2 touch:gap-0"}`}>{part && <part.Foot {...what} />}</div>;
}

/** So long a message of one's own is shown by its beginning. */
const LONG_LINES = 12, LONG_SIGNS = 900;
/** A person's words, read as an agent's are. */
function Said({ text }: { text: string }) {
  const long = useMemo(() => {
    const plain = text.replace(/!?\[([^[\]\n]*)\]\([^\s()]*\)/g, "$1").trim();
    return plain.length > LONG_SIGNS || plain.split("\n").length > LONG_LINES;
  }, [text]);
  const [open, setOpen] = useState(false), [cut, setCut] = useState(false), words = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = words.current;
    if (!long || open || !box) return;
    const measure = (): void => setCut(box.scrollHeight > box.clientHeight + 1), sizes = new ResizeObserver(measure);
    measure();
    sizes.observe(box);
    return () => sizes.disconnect();
  }, [long, open, text]);
  const fold = (): void => { setOpen(!open); if (open) upTo(words.current!); };
  return <>
    <div ref={words} className={`says ${long && !open ? `-ml-4 max-h-[calc(12*1.65*var(--chat-size))] overflow-hidden pl-4 ${cut ? "[-webkit-mask-image:linear-gradient(#000_calc(100%-1.65*var(--chat-size)),transparent)] [mask-image:linear-gradient(#000_calc(100%-1.65*var(--chat-size)),transparent)]" : ""}` : ""}`}><Own.Provider value><Markdown text={text} /></Own.Provider></div>
    {(open || (long && cut)) && <button type="button" className="-mr-1 mt-1 ml-auto block min-h-5 rounded-sm px-1 text-xs text-dim hover:bg-hover hover:text-strong touch:min-h-11" aria-expanded={open} onClick={fold}>{open ? t.showLess : t.wholeMessage}</button>}
  </>;
}

/** Rows are made anew at each reading, from entries that stay the same objects. */
function same(a: Row, b: Row): boolean {
  if (a.kind === "entry" && b.kind === "entry") return a.entry === b.entry;
  if (a.kind === "unread" && b.kind === "unread") return a.n === b.n && a.since === b.since && a.now === b.now;
  if (a.kind === "sent" && b.kind === "sent") return a.sent === b.sent && a.unread === b.unread && a.waits?.n === b.waits?.n && a.waits?.since === b.waits?.since;
  if (a.kind === "foot" && b.kind === "foot") return a.text === b.text && a.at === b.at;
  return a.kind === "work" && b.kind === "work" && a.took === b.took && a.entries.length === b.entries.length && a.entries.every((entry, i) => entry === b.entries[i]);
}

/** So many files stand on their line; a press shows the others. */
const FEW = 3;
/** The lines of several files together; nothing where one of them is not known, as less than all of them would be wrong. */
function Sum({ of = [] }: { of: Extract<Entry, { type: "files" }>["lines"] }) {
  const all = of.filter((lines) => lines !== null), sum = (which: "added" | "removed"): number => all.reduce((n, lines) => n + lines[which], 0);
  return all.length > 0 && all.length === of.length && <Counts added={sum("added")} removed={sum("removed")} />;
}
/** Files by their names, or their whole paths; with `open` a press on one shows it, and `called` tells another name of it. What each is, new or gone, stands before it, and behind it how many lines came and went. */
function Files({ names, of = {}, open = false, called }: { names: readonly string[]; of?: Partial<Pick<Extract<Entry, { type: "files" }>, "added" | "deleted" | "lines">>; open?: boolean; called?: (path: string) => string }) {
  const [all, setAll] = useState(false), more = open && !called && !all ? names.length - FEW : 0;
  const address = useContext(BoxAddress), shared = useMemo(() => sharedEnds(names, true), [names]), look = "max-w-64 truncate text-xs/4.5 touch:py-3";
  return names.length === 0 ? null : <span className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 touch:gap-y-0">{(more > 0 ? names.slice(0, FEW) : names).map((name, i) => {
    const what = of.added?.includes(name) ? "added" : of.deleted?.includes(name) ? "deleted" : null, lines = of.lines?.[i], file = open && what !== "deleted" ? address(name, true) : null, [letter, tint] = what && SIGNS[what] || [], said = <span className="file"><FileName path={name} shared={shared} sure words={called?.(name)} /></span>;
    return <span key={i} className="flex min-w-0 items-center gap-1">{letter && <b className={`text-xs font-semibold ${tint}`} title={t.what[what!]}>{letter}</b>}
      {file !== null ? <a className={`text-file hover:underline ${look}`} href={file} title={name} aria-label={called?.(name) ?? name}>{said}</a> : <span className={look} title={open ? name : undefined}>{said}</span>}{lines && <Counts {...lines} />}</span>;
  })}{more > 0 && <button type="button" className={`rounded-sm px-1 text-dim hover:bg-hover hover:text-strong ${look}`} aria-label={`${t.showMore} +${more}`} aria-expanded={false} onClick={() => setAll(true)}>+{more}</button>}</span>;
}

/** A tool in the words of a person: what it did or, while the agent is at it, does, where that is plain from its name. One that waits for a yes did nothing yet: it has only its name. */
function told({ name, ok }: Tool, working: boolean): { icon: LucideIcon; tint: string; words: string } {
  const kind = kindOf(name), called = { edit: name, write: name, read: name, command: name }, said = ok !== null ? t.did : working ? t.does : called;
  if (kind === "edit") return { icon: FilePenLine, tint: "text-accent", words: /write|create/i.test(name) ? said.write : said.edit };
  if (kind === "command") return { icon: SquareTerminal, tint: "text-accent", words: said.command };
  if (kind === "read") return /read|view/i.test(name) ? { icon: FileText, tint: "", words: said.read } : { icon: Search, tint: "", words: name };
  return { icon: Wrench, tint: "", words: name };
}

/** The file that a tool works on, or the folder that it lists; null where it looks for something, for what begins there as a path may be a piece of a program. */
function fileOf({ name, summary }: Tool): string | null {
  if (!["edit", "read"].includes(kindOf(name)) || /grep|glob|search|find|fetch|url|web/i.test(name) || summary === name) return null;
  // an agent's own tools are given a path, whatever its letters; what a tool that somebody brought along is given has to look like one
  return isPath(summary) || (!name.startsWith("mcp__") && /[\\/.]/.test(summary) && !summary.includes("://")) ? summary : null;
}
/** What a tool did and what it was given: a file or a folder by its name, where `shared` has the ends of those beside it. */
function Given({ words, tool, shared = "" }: { words: string; tool: Tool; shared?: string }) {
  const file = fileOf(tool), { name, summary } = tool;
  // the folder that it looks through: where there is no room for all of it, the first ones go
  if (file === null && kindOf(name) === "read" && /^[^\s:]*[\\/][^\s:]*$/.test(summary)) return <span className="flex min-w-0 flex-1 items-baseline gap-1"><span className="max-w-full flex-none truncate">{words}</span> <span className="truncate font-mono text-xs [direction:rtl]"><bdi dir="ltr">{summary}</bdi></span></span>;
  return <span className="min-w-0 flex-1 truncate">{words} {file === null ? <span className="font-mono text-xs">{summary}</span> : <span className="file text-xs" title={file}><FileName path={file} shared={shared} sure folder={/^ls$|list/i.test(name)} /></span>}</span>;
}

/** How long the agent has been at it, by the second. */
const Elapsed = ({ since }: { since: number }) => <span className="flex-none tabular-nums">· {spent(useNow(1000) - since)}</span>;

const Drawn = ({ children }: { children: ReactNode }) => <svg viewBox="0 0 24 24" fill="currentColor" className="absolute inset-0 size-full">{children}</svg>;
const PUFFS = [[6.4, 14.6, 3.9], [9.6, 10.2, 4.3], [14.8, 10.5, 4.2], [17.8, 14.5, 3.7]] as const;
const LEVELS = ["translateY(2.08%) scale(.86)", "translateY(-1.88%) scale(1.01)", "translateY(-5.83%) scale(1.16)", "translateY(-1.88%) scale(1.01)"];
/** Each puff is a quarter of the way ahead of the one before it, and they end together: the page is told of every end. */
const from = (level: number): Record<string, string> => Object.fromEntries(LEVELS.map((_, i) => [`--at-${i}`, LEVELS[(level + i) % LEVELS.length]!]));
/** A cloud whose puffs rise and fall one after another. Each is a box with its own drawing: a browser moves a box without the page's work, and no part of a drawing. */
const Billowing = () => (
  <span className="relative size-4 flex-none text-accent" aria-hidden>
    <Drawn><circle cx="12" cy="14.2" r="4.4" /><rect x="6.4" y="13.8" width="11.4" height="4.8" rx="2.4" /></Drawn>
    {PUFFS.map(([x, y, r], i) => <i key={i} className="absolute inset-0 animate-billow" style={{ transformOrigin: `${x / .24}% ${y / .24}%`, ...from(i) }}><Drawn><circle cx={x} cy={y} r={r} /></Drawn></i>)}
  </span>
);
/** In the place of its sign while a tool runs, which may be for minutes: a turn in eight steps. */
const Turning = () => <i className="flex-none animate-[spin_1.6s_steps(8)_infinite] text-working" aria-hidden><LoaderCircle size={13} /></i>;

/** The one line that says that the agent works, and at what. */
export function Working({ since, tool, counts }: { since: number | undefined; tool?: Tool | undefined; counts?: string }) {
  const step = tool && told(tool, true);
  return <>
    <Billowing /><b className="shines flex-none font-medium text-text">{t.workingNow}</b>
    {step && <span className="flex min-w-0 items-center gap-1.5 text-xs text-text">· {tool.ok === null ? <Turning /> : <step.icon size={13} className={`flex-none ${step.tint}`} />}<Given words={step.words} tool={tool} /></span>}
    {since !== undefined && <Elapsed since={since} />}
    {counts && <span className="truncate max-wide:hidden">· {counts}</span>}
  </>;
}

function WorkRow({ work, live, reader }: { work: Work; live: Live; reader: Reader }) {
  const [open, setOpen] = useState(false);
  const tools = work.entries.filter((entry): entry is Tool => entry.type === "tool");
  const count = (kind: Kind): number => tools.filter(({ name }) => kindOf(name) === kind).length;
  const shared = useMemo(() => open ? sharedEnds(tools.flatMap((tool) => fileOf(tool) ?? []), true) : "", [open, work.entries]);
  const failed = tools.filter(({ ok }) => ok === false).length, time = work.took === null ? t.worked : t.workedFor(spent(work.took));
  const counts = ([["edit", t.edits], ["read", t.reads], ["command", t.commands], ["other", t.tools]] as const).flatMap(([kind, say]) => count(kind) > 0 ? [say(count(kind))] : []);
  return (
    <div className="work">
      <button type="button" className={`${LINE} hover:bg-row-hover`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={13} className={`flex-none opacity-50 ${open ? "rotate-90" : ""}`} />
        {live?.status === "working" ? <Working since={live.since} tool={tools.findLast(({ ok }) => ok === null) ?? tools.at(-1)} counts={counts.join(" · ")} /> : <>
          {live && !live.says && <i className="size-1.75 flex-none rounded-full bg-blocked" />}
          <span className="truncate">{[live ? live.says ?? t.needsYou : tools.length > 0 ? time : t.thought, ...counts].join(" · ")}</span>
        </>}
        {/* never cut, as the counts before it may be */}
        {failed > 0 && <span className="flex-none">· {t.failedOnes(failed)}</span>}
      </button>
      {open && <ul className="mt-1 ml-2.5 border-l border-line pl-3">{work.entries.map((entry) => <li key={entry.id}>{entry.type === "tool" ? <ToolRow tool={entry} shared={shared} working={live?.status === "working"} reader={reader} /> : <Thought text={entry.text} />}</li>)}</ul>}
    </div>
  );
}

const Thought = ({ text }: { text: string }) => <Folded look="" words={text} open={settings.thoughtsOpen} line={<summary className={`${LINE} cursor-pointer list-none hover:bg-row-hover`}><Brain size={13} className="flex-none" /><span className="flex-1">{t.thinking}</span><ChevronRight size={13} className="flex-none opacity-50 group-open:rotate-90" /></summary>}>
  <div className="says py-1 text-dim [--chat-size:calc(.8125rem*var(--chat))]"><Markdown text={text} /></div>
</Folded>;

function ToolRow({ tool, shared, working, reader }: { tool: Tool; shared: string; working: boolean; reader: Reader }) {
  const [more, setMore] = useState<Detail | string | null>(null), part = useStep(more !== null && typeof more !== "string");
  const [open, setOpen] = useState(false);
  // a call that goes on has more to tell once it has ended
  useEffect(() => {
    if (!open) return;
    let over = false;
    const show = (more: Detail | string): void => { if (!over) setMore(more); };
    reader.detail(tool.id).then((all) => show(all.answer?.trim() || Object.keys(all.given).length > 0 ? all : t.nothingMore), () => show(t.chatFailed));
    return () => { over = true; };
  }, [open, reader, tool.id, tool.summary, tool.ok]);
  const { icon: Icon, tint, words } = told(tool, working);
  const line = <>{working && tool.ok === null ? <Turning /> : <Icon size={13} className={`flex-none ${tint}`} />}<Given words={words} tool={tool} shared={shared} />{tool.ok === false && <b className="flex-none text-xs font-medium text-blocked">{t.failedTool}</b>}{tool.pictures && <Images size={13} className="flex-none" />}</>;
  return tool.detail
    ? <><button type="button" className={`${LINE} hover:bg-row-hover`} aria-expanded={open} onClick={() => setOpen(!open)}>{line}<ChevronRight size={13} className={`flex-none opacity-50 ${open ? "rotate-90" : ""}`} /></button>
      {open && (part && more !== null && typeof more !== "string" ? <part.Step detail={more} ok={tool.ok} summary={tool.summary} command={kindOf(tool.name) === "command"} /> : <p className="px-3 pb-2 text-xs text-dim">{typeof more === "string" ? more : "…"}</p>)}
      {open && <Pictures of={tool} reader={reader} />}</>
    : <div className={LINE}>{line}</div>;
}

/** What can be done with something sent from here. */
/** `again`: null where this device may only watch. */
export interface Acts { forget(sent: Sent): void; /** The record has it as this entry, or never had it. */ recorded(sent: Sent, entry?: string): void; again: ((sent: Sent) => void) | null; edit(sent: Sent): void; /** Has the agent read now what waits, and is over once the chat shows what came of it; null where this device may only watch. */ now: (() => Promise<Receipt | null>) | null; /** The way there. */ terminal: ReactNode }

/** Where it was only asked whether it may, or whether to go on, the last that was said about it tells more. */
function AnswerRow({ sent, act }: { sent: Sent; act: Acts }) {
  if (sent.what.kind !== "answer") return null;
  const { about, command, plan, text, prose, screen } = sent.what.question;
  // a yes to something that is over allows nothing any more, and must not be taken for one to something else
  const bad = isTrouble(sent), Sign = bad ? X : Check, answer = answerOf(sent.what), late = bad && !screen && (prose || sent.what.text), asks = prose ? text.split("\n")[0]! : plan ? about!.trim().split("\n")[0]!.replace(/^#+ /, "") : command ?? ((text.includes("?") || asksToAllow(sent.what.question)) && about?.trim().split("\n").at(-1) || text);
  return (
    <div className="answered px-1 text-sm text-dim">
      <p className="flex min-h-8.5 items-center gap-2"><Sign size={13} className={`flex-none ${bad ? "text-blocked" : "text-done"}`} /><span className="line-clamp-2">{answer}{answer && asks && " · "}{prose || plan ? <Words text={asks} /> : asks}</span></p>
      {sent.state !== "delivered" && <p className={bad ? "text-blocked" : ""} role="status">{saidOf(sent)}{late && act.again && sent.state !== "unclear" && !(sent.state === "expired" && sent.unsure) && <button type="button" className={DO} onClick={() => act.again!(sent)}>{t.asMessage}</button>}{late && <button type="button" className={DO} onClick={() => void copyTold(answer, "text")}>{t.copy}</button>}{bad && <button type="button" className={DO} onClick={() => act.forget(sent)}>{t.dismiss}</button>}</p>}
    </div>
  );
}

const DO = "min-h-8.5 px-2 font-medium text-accent touch:min-h-11";

/** So long nothing is said of a message on its way: by then most have gone, and an agent at work has read them. */
const WHILE_MS = 2_000;
/** Whether it is a while since then. Once it is, it stays so: what is told by it does not go for a moment because the first of several was read. */
function useWhile(since: number): boolean {
  const [over, setOver] = useState(() => Date.now() - since >= WHILE_MS);
  useEffect(() => { const timer = setTimeout(() => setOver(true), since + WHILE_MS - Date.now()); return () => clearTimeout(timer); }, [since]);
  return over;
}
/** What is to be told of a message, but for one that simply goes or went: only where that takes a while, and at the last of so many (`n`). */
function newsOf(sent: Sent, n = 0): string | null {
  if (sent.state === "refused") return t.why[sent.why ?? "failed"];
  if (sent.opened) return t.opensThere;
  if (sent.state !== "sending" && sent.state !== "delivered") return saidOf(sent);
  return n === 0 ? null : sent.state === "sending" ? t.sendingMany(n) : t.waitsTurn(n);
}
/** What became of it, and what can still be done with it. It is there before there is anything to say, or nobody hears it. `far`: so much of its files has gone. */
function Went({ sent, act, said, far }: { sent: Sent; act: Acts; said: string | null; far?: number | undefined }) {
  const missing = sent.state === "missing";
  return <p className={`text-right text-xs not-empty:mt-1 ${isTrouble(sent) ? "text-blocked" : "text-dim"}`} role="status">{said}{far !== undefined && <span aria-hidden="true"> {far} %</span>}{sent.draft?.trim() && <q className="block max-h-24 overflow-y-auto break-words text-text">{sent.draft}</q>}
    {sent.state === "refused" && act.again && <><button type="button" className={DO} onClick={() => act.again!(sent)}>{sent.draft === undefined ? t.tryAgain : t.clearAndSend}</button><button type="button" className={DO} onClick={() => act.edit(sent)}>{t.edit}</button></>}
    {missing && act.again && <button type="button" className={DO} onClick={() => act.edit(sent)}>{t.edit}</button>}
    {(sent.opened || missing || (sent.state === "refused" && (sent.why === "draft" || sent.why === "no_input"))) && <span className="[&>a]:inline-flex [&>a]:min-h-8.5 [&>a]:items-center [&>a]:px-2 [&>a]:font-medium touch:[&>a]:min-h-11">{act.terminal}</span>}
    {(sent.state === "waiting" || far !== undefined) && <button type="button" className={DO} onClick={() => act.edit(sent)}>{t.cancel}</button>}
    {(missing || sent.state === "unclear" || (sent.state === "refused" && !act.again)) && <button type="button" className={DO} onClick={() => act.forget(sent)}>{t.dismiss}</button>}
  </p>;
}
const useReadNow = later(() => import("./read-now.tsx"));
/** Of what waits by the agent's record: that it was not read yet, and how it can be. Its line is as high without the button, which comes and goes with each command. */
function Unread({ row: { n, since, now }, agent, act }: { row: UnreadRow; agent: string; act: Acts }) {
  const late = useWhile(since), part = useReadNow(act.now !== null);
  return <div className={late ? "flex min-h-8.5 flex-wrap items-center justify-end text-xs text-dim touch:min-h-11" : ""}><p role="status">{late && t.notRead(agent, n)}</p>{late && act.now && part && <part.ReadNow can={now} act={act.now} terminal={act.terminal} />}</div>;
}
function MessageRow({ sent, waits, unread, act }: Omit<Extract<Row, { kind: "sent" }>, "kind" | "id"> & { act: Acts }) {
  const late = useWhile(waits?.since ?? sent.made), slow = useWhile(sent.made), look = sent.state === "waiting" || (slow && sent.state === "sending") ? "opacity-65" : "";
  // the one whose files are on their way says so itself, whichever goes last
  const far = slow && sent.state === "sending" ? sent.far : undefined, said = newsOf(sent, (late && waits?.n) || (far === undefined ? 0 : 1));
  const files = sent.what.kind === "message" ? sent.what.files : NO_FILES, others = files.filter(({ name }) => !PICTURE.test(name)), pictures = useMemo(() => files.filter(({ name }) => PICTURE.test(name)), [files]), shots = useShots(pictures.length > 0);
  if (sent.what.kind !== "message") return null;
  return (
    <div className="mine">
      {pictures.length > 0 && <div className={`${SHOTS} justify-end ${look}`}>{shots && <shots.Leaving files={pictures} />}</div>}
      {(sent.what.text !== "" || others.length > 0) && <Bubble text={sent.what.text} files={others.map(({ name }) => name)} at={sent.made} look={look} unread={unread && slow} />}
      {!unread && <Went sent={sent} act={act} said={said} far={far} />}
    </div>
  );
}
