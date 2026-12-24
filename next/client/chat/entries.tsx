import { Check, ChevronRight, Cloud, FileDiff, FileText, FilePenLine, type LucideIcon, Search, SquareTerminal, Wrench, X } from "lucide-react";
import { memo, useContext, useEffect, useState } from "react";
import type { Entry } from "../../protocol/v1.ts";
import { nameOf, SIGNS } from "../box/files.ts";
import { answerOf, saidOf } from "../card.tsx";
import { isOpen, isTrouble, type Sent } from "../outbox.ts";
import { useNow } from "../parts.tsx";
import { spent, t } from "../words.ts";
import { Drawing, isDrawing } from "./drawing.tsx";
import { BoxAddress, Markdown } from "./markdown.tsx";
import { NoteRow } from "./notes.tsx";
import { type Kind, kindOf, type Row } from "./rows.ts";

type Work = Extract<Row, { kind: "work" }>;
type Tool = Extract<Entry, { type: "tool" }>;

/** What the agent does now, for the row that says so: since when it works, or that it waits for an answer. */
export type Live = { status: "working" | "blocked"; since: number | undefined } | null;

const BUBBLE = "me ml-auto w-fit max-w-[92%] rounded-xl rounded-br-sm border border-bubble-line bg-bubble px-4 py-3 text-chat/[1.65] whitespace-pre-wrap text-strong wide:max-w-[80%]";
const LINE = "flex min-h-8.5 w-full items-center gap-2 rounded-md px-1 text-left text-sm text-dim touch:min-h-11";

/** One row of the chat. It is drawn again only when something in it changed, however long the chat is. */
export const RowView = memo(function RowView({ row, live = null, detail, act }: { row: Row; live?: Live; detail: (entry: string) => Promise<string>; act: Acts }) {
  if (row.kind === "work") return <WorkRow work={row} live={live} detail={detail} />;
  if (row.kind === "sent") return row.sent.what.kind === "answer" ? <AnswerRow sent={row.sent} act={act} /> : <MessageRow sent={row.sent} act={act} />;
  const { entry } = row;
  switch (entry.type) {
    case "user": return <div className={BUBBLE}><Said text={entry.text} /><Files names={entry.files} /></div>;
    case "text": return <div className="says"><Markdown text={entry.text} /></div>;
    case "note": return <NoteRow note={entry} />;
    case "files": return <div className={`${LINE} text-xs`}><FileDiff size={13} className="flex-none" /><b className="flex-none font-semibold text-strong">{t.filesChanged(entry.changed.length)}</b><Files names={entry.changed} of={entry} open /></div>;
  }
}, (a, b) => a.detail === b.detail && a.act === b.act && a.live?.status === b.live?.status && a.live?.since === b.live?.since && same(a.row, b.row));

/** A person's words as they were written; only what stands between backticks is set as code. */
const Said = ({ text }: { text: string }) => isDrawing(text) ? <pre className="overflow-x-auto text-sm/normal"><Drawing text={text} /></pre>
  : <>{text.split(/`([^`\n]+)`/).map((part, i) => i % 2 ? <code key={i}>{part}</code> : part)}</>;

/** Rows are made anew at each reading, from entries that stay the same objects. */
function same(a: Row, b: Row): boolean {
  if (a.kind === "entry" && b.kind === "entry") return a.entry === b.entry;
  if (a.kind === "sent" && b.kind === "sent") return a.sent === b.sent;
  return a.kind === "work" && b.kind === "work" && a.until === b.until && a.since === b.since && a.entries.length === b.entries.length && a.entries.every((entry, i) => entry === b.entries[i]);
}

/** Files by their names, or their whole paths; with `open` a press on one shows it. */
function Files({ names, of = {}, open = false }: { names: readonly string[]; of?: { added?: string[] | undefined; deleted?: string[] | undefined }; open?: boolean }) {
  const address = useContext(BoxAddress), look = "max-w-52 truncate rounded-sm bg-raised px-2 py-px font-mono text-xs/4.5 text-text";
  return names.length === 0 ? null : <span className="flex min-w-0 flex-wrap gap-1 whitespace-nowrap">{names.map((name, i) => {
    const what = of.added?.includes(name) ? "added" : of.deleted?.includes(name) ? "deleted" : null, file = open && what !== "deleted" ? address(name, true) : null, [letter, tint] = what && SIGNS[what] || [];
    const said = <>{letter && <b className={`mr-1 font-semibold ${tint}`} title={t.what[what!]}>{letter}</b>}{nameOf(name)}</>;
    return file !== null ? <a key={i} className={`${look} hover:bg-hover hover:text-strong touch:py-2`} href={file} title={name}>{said}</a> : <span key={i} className={look} title={open ? name : undefined}>{said}</span>;
  })}</span>;
}

/** A tool in the words of a person: what it did or, while the agent is at it, does, where that is plain from its name. One that waits for a yes did nothing yet: it has only its name. */
function told({ name, ok }: Tool, working: boolean): { icon: LucideIcon; tint: string; words: string } {
  const kind = kindOf(name), called = { edit: name, write: name, read: name, command: name }, said = ok !== null ? t.did : working ? t.does : called;
  if (kind === "edit") return { icon: FilePenLine, tint: "text-accent", words: /write|create/i.test(name) ? said.write : said.edit };
  if (kind === "command") return { icon: SquareTerminal, tint: "text-accent", words: said.command };
  if (kind === "read") return /read|view/i.test(name) ? { icon: FileText, tint: "", words: said.read } : { icon: Search, tint: "", words: name };
  return { icon: Wrench, tint: "", words: name };
}

/** What a tool was given, the name of a file brighter than its folders. */
function Given({ tool }: { tool: Tool }) {
  const kind = kindOf(tool.name), cut = (kind === "edit" || kind === "read") && !/\s/.test(tool.summary) ? tool.summary.lastIndexOf("/") + 1 : 0;
  return <span className="font-mono text-xs">{tool.summary.slice(0, cut)}<span className={cut ? "text-text" : ""}>{tool.summary.slice(cut)}</span></span>;
}

/** How long the agent has been at it, by the second. */
const Elapsed = ({ since }: { since: number }) => <span className="flex-none tabular-nums">· {spent(useNow(1000) - since)}</span>;

/** The one line that says that the agent works, and at what. */
export function Working({ since, tool, counts }: { since: number | undefined; tool?: Tool | undefined; counts?: string }) {
  const step = tool && told(tool, true);
  return <>
    <Cloud size={16} fill="currentColor" className="flex-none animate-pulse text-accent" /><b className="flex-none font-medium text-text">{t.workingNow}</b>
    {step && <span className="flex min-w-0 items-center gap-1.5 text-xs text-text">· <step.icon size={13} className={`flex-none ${step.tint}`} /><span className="truncate">{step.words} <Given tool={tool} /></span></span>}
    {since !== undefined && <Elapsed since={since} />}
    {counts && <span className="truncate max-wide:hidden">· {counts}</span>}
  </>;
}

function WorkRow({ work, live, detail }: { work: Work; live: Live; detail: (entry: string) => Promise<string> }) {
  const [open, setOpen] = useState(false);
  const tools = work.entries.filter((entry): entry is Tool => entry.type === "tool");
  const count = (kind: Kind): number => tools.filter(({ name }) => kindOf(name) === kind).length;
  const time = work.since !== null && work.until !== null && work.until > work.since ? t.workedFor(spent(work.until - work.since)) : null;
  const counts = ([["edit", t.edits], ["read", t.reads], ["command", t.commands], ["other", t.tools]] as const).flatMap(([kind, say]) => count(kind) > 0 ? [say(count(kind))] : []);
  return (
    <div className="work">
      <button type="button" className={`${LINE} hover:bg-row-hover`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={13} className={`flex-none opacity-50 ${open ? "rotate-90" : ""}`} />
        {live?.status === "working" ? <Working since={live.since} tool={tools.findLast(({ ok }) => ok === null) ?? tools.at(-1)} counts={counts.join(" · ")} /> : <>
          {live && <i className="size-1.75 flex-none rounded-full bg-blocked" />}
          <span className="truncate">{[live ? t.needsYou : time, ...counts].filter(Boolean).join(" · ") || t.thought}</span>
        </>}
      </button>
      {open && <ul className="mt-1 ml-2.5 border-l border-line pl-3">{work.entries.map((entry) => <li key={entry.id}>{entry.type === "tool" ? <ToolRow tool={entry} working={live?.status === "working"} detail={detail} /> : <div className="says py-1 text-dim [--chat-size:.8125rem]"><Markdown text={entry.text} /></div>}</li>)}</ul>}
    </div>
  );
}

function ToolRow({ tool, working, detail }: { tool: Tool; working: boolean; detail: (entry: string) => Promise<string> }) {
  const [more, setMore] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  // a call that goes on has more to tell once it has ended
  useEffect(() => {
    if (!open) return;
    let over = false;
    const show = (text: string): void => { if (!over) setMore(text); };
    detail(tool.id).then((text) => show(text || t.nothingMore), () => show(t.chatFailed));
    return () => { over = true; };
  }, [open, detail, tool.id, tool.summary, tool.ok]);
  const { icon: Icon, tint, words } = told(tool, working);
  const line = <><Icon size={13} className={`flex-none ${tint}`} /><span className="min-w-0 flex-1 truncate">{words} <Given tool={tool} /></span>{tool.ok === false && <b className="flex-none text-xs font-medium text-blocked">{t.failedTool}</b>}</>;
  return tool.detail
    ? <><button type="button" className={`${LINE} hover:bg-row-hover`} aria-expanded={open} onClick={() => setOpen(!open)}>{line}<ChevronRight size={13} className={`flex-none opacity-50 ${open ? "rotate-90" : ""}`} /></button>
      {open && <pre className="mb-2 max-h-[50vh] overflow-auto overscroll-x-contain rounded-md border border-hair bg-code px-3 py-2 text-xs/normal">{more === null ? "…" : <Drawing text={more} />}</pre>}</>
    : <div className={LINE}>{line}</div>;
}

/** What can be done with something sent from here. */
/** `again`: null where this device may only watch. */
export interface Acts { forget(sent: Sent): void; again: ((sent: Sent) => void) | null; edit(sent: Sent): void }

function AnswerRow({ sent, act }: { sent: Sent; act: Acts }) {
  if (sent.what.kind !== "answer") return null;
  const { about, text } = sent.what.question;
  const bad = isTrouble(sent), Sign = bad ? X : Check;
  return (
    <div className="answered px-1 text-sm text-dim">
      <p className="flex min-h-8.5 items-center gap-2"><Sign size={13} className={`flex-none ${bad ? "text-blocked" : "text-done"}`} /><span className="line-clamp-2">{answerOf(sent.what)} · {about?.trim().split("\n").at(-1) || text}</span></p>
      {sent.state !== "delivered" && <p className={bad ? "text-blocked" : ""} role="status">{saidOf(sent)}{bad && <button type="button" className={DO} onClick={() => act.forget(sent)}>{t.dismiss}</button>}</p>}
    </div>
  );
}

const DO = "min-h-8.5 px-2 font-medium text-accent touch:min-h-11";

function MessageRow({ sent, act }: { sent: Sent; act: Acts }) {
  if (sent.what.kind !== "message") return null;
  const said = sent.state === "refused" ? t.why[sent.why ?? "failed"] : saidOf(sent) ?? t.delivered;
  return (
    <div className="mine">
      <div className={`${BUBBLE} ${isOpen(sent) ? "opacity-65" : ""}`}><Said text={sent.what.text} /><Files names={sent.what.files.map(({ name }) => name)} /></div>
      <p className={`mt-1 text-right text-xs ${isTrouble(sent) ? "text-blocked" : "text-dim"}`} role="status">{said}
        {sent.state === "refused" && act.again && <><button type="button" className={DO} onClick={() => act.again!(sent)}>{t.tryAgain}</button><button type="button" className={DO} onClick={() => act.edit(sent)}>{t.edit}</button></>}
        {sent.state === "waiting" && <button type="button" className={DO} onClick={() => act.edit(sent)}>{t.cancel}</button>}
        {(sent.state === "unclear" || (sent.state === "refused" && !act.again)) && <button type="button" className={DO} onClick={() => act.forget(sent)}>{t.dismiss}</button>}
      </p>
    </div>
  );
}
