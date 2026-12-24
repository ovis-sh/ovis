import { ArrowDown } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Entry, Pane } from "../../protocol/v1.ts";
import type { Drafts } from "../drafts.ts";
import type { Sent } from "../outbox.ts";
import { Mark } from "../parts.tsx";
import { t } from "../words.ts";
import { Drawing } from "./drawing.tsx";
import { type Acts, type Live, RowView, Working } from "./entries.tsx";
import type { ChatReader } from "./reader.ts";
import { type Row, rowsOf, shown } from "./rows.ts";
import { usePassage } from "./comments.ts";
import { useReading } from "./scroll.ts";


const NONE: readonly Entry[] = [];
/** Whether a person said it, or ran it. */
const isMine = (row: Row | undefined): boolean => row?.kind === "sent" ? row.sent.what.kind === "message" : row?.kind === "entry" && (row.entry.type === "user" || (row.entry.type === "note" && row.entry.of === "output"));

/** The conversation of a pane. `carded` is the question that stands below on its card, whose answer the card shows. */
export function ChatBox({ reader, pane, connected, known, sent, carded, act, drafts, draftKey }: { reader: ChatReader; pane: Pane; connected: boolean; /** What the PC said of the pane still holds. */ known: boolean; sent: readonly Sent[]; carded: string | undefined; act: Acts; /** null where nobody can write. */ drafts: Drafts | null; draftKey: string }) {
  const view = useSyncExternalStore(reader.subscribe, reader.view);
  const failed = useSyncExternalStore(reader.subscribe, reader.failed);
  const [older, setOlder] = useState(false);
  const scroller = useRef<HTMLDivElement>(null), content = useRef<HTMLDivElement>(null);
  const { atEnd, onScroll, toEnd } = useReading(scroller, content), passage = usePassage();

  // at first, with each connection, and whenever the PC says that there is more
  useEffect(() => { if (connected) void reader.read(); }, [reader, connected, pane.chat, pane.status]);

  // another conversation begins at its end, whatever was read in the one before
  const conversation = view?.conversation;
  useLayoutEffect(toEnd, [conversation, toEnd]);

  const writing = view?.writing, record = view?.entries ?? NONE, entries = useMemo(() => writing ? [...record, writing] : record, [record, writing]);
  // what goes on in the background is no turn any more
  const status = pane.agent && (pane.status === "blocked" || (pane.status === "working" && !pane.background)) ? pane.status : null, resting = !status;
  const rows = useMemo(() => rowsOf(entries, shown(sent, entries, resting).filter(({ what }) => what.kind !== "answer" || what.question.id !== carded)), [entries, sent, resting, carded]);
  const nameOf = ({ id }: Row): string => reader.names.get(id) ?? id, newest = rows.length > 0 ? nameOf(rows.at(-1)!) : undefined;
  const seen = useRef(newest);
  if (atEnd) seen.current = newest;

  const readOlder = (): void => { setOlder(true); void reader.older().finally(() => setOlder(false)); };
  const live: Live = known && status ? { status, since: pane.since } : null;
  // the line that says so: the work it does now, or what led to its question
  const liveAt = live?.status === "blocked" ? rows.findLastIndex((row) => row.kind === "work" || isMine(row)) : rows.length - 1;
  const note = "py-2 text-center text-sm text-dim", news = newest !== seen.current;
  return (
    <div className="chat relative min-h-0 flex-1">
      <div className="scroller flex h-full flex-col-reverse overflow-y-auto overscroll-contain scroll-pb-8 -outline-offset-2" ref={scroller} onScroll={onScroll} tabIndex={0} role="log" aria-label={t.chat}>
        <div className="mx-auto mb-auto w-full max-w-213 px-safe-4 pt-4 pb-[calc(1.25rem+var(--over,0px))] select-text">
          {view?.before != null && <button type="button" className="mx-auto mb-2 block min-h-11 px-4 text-sm text-accent" disabled={older} onClick={readOlder}>{older ? t.loading : t.older}</button>}
          {view?.from === "screen" && <p className={note}>{t.fromScreen}</p>}
          {!view && !failed && <p className={note}>{connected ? t.loading : t.connection.lost}</p>}
          {failed && <p className={`${note} text-blocked`} role="alert">{t.chatFailed} <button type="button" className="min-h-11 px-2 font-medium text-accent" onClick={() => void reader.read()}>{t.tryAgain}</button></p>}
          {view && rows.length === 0 && <p className={note}>{t.empty}</p>}
          <div ref={content}>
            {rows.map((row, i) => {
              // whether the oldest one here begins its part is not known while there are older ones
              const mine = isMine(row), first = i === 0 ? view?.before == null : isMine(rows[i - 1]) !== mine;
              return <div key={`${conversation}|${nameOf(row)}`} className={`row ${i === 0 ? "" : mine && first ? "mt-8" : "mt-3"}`}>
                {!mine && first && pane.agent && <p className="mb-2 flex h-4.5 items-center gap-2 pl-1 text-xs font-medium tracking-tight text-dim"><Mark agent={pane.agent} size={13} tint="text-text" />{pane.agent.name}</p>}
                {view?.from === "screen" && row.kind === "entry" && row.entry.type === "text" ? <pre className="overflow-x-auto overscroll-x-contain text-xs/normal"><Drawing text={row.entry.text} /></pre>
                  : <RowView row={row} live={i === liveAt ? live : null} detail={reader.detail} act={act} />}
              </div>;
            })}
            {live?.status === "working" && rows.length > 0 && rows.at(-1)!.kind !== "work" && <p className="mt-3 flex min-h-8.5 items-center gap-2 px-1 text-sm text-dim touch:min-h-11"><Working since={live.since} /></p>}
          </div>
        </div>
      </div>
      {!atEnd && <button type="button" className={`absolute bottom-[calc(.75rem+var(--over,0px))] left-1/2 flex h-11 min-w-11 -translate-x-1/2 items-center justify-center gap-2 border border-hair-strong bg-pop px-3 text-sm shadow-card ${news ? "rounded-md font-medium text-strong" : "rounded-full"}`} aria-label={news ? t.newBelow : t.toEnd} onClick={toEnd}>{news && t.newBelow}<ArrowDown size={18} /></button>}
      {passage && drafts && <passage.Passage chat={draftKey} scroller={scroller} drafts={drafts} />}
    </div>
  );
}
