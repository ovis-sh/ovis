import { ArrowDown } from "lucide-react";
import { type MouseEvent, type PointerEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Entry, Pane } from "../../protocol/v1.ts";
import { nameOf as lastOf } from "../box/files.ts";
import type { Drafts } from "../drafts.ts";
import { isOpen, type Sent } from "../outbox.ts";
import { Mark, shortOf } from "../parts.tsx";
import { settings } from "../settings.ts";
import { t } from "./words.ts";
import { Unfinished } from "./code.tsx";
import { Drawing } from "./drawing.tsx";
import { type Acts, type Live, RowView, Working } from "./entries.tsx";
import type { ChatReader } from "./reader.ts";
import { found, GONE_MS, isAbove, isPersons, type Row, rowsOf, shown, spent } from "./rows.ts";
import { usePassage } from "./comments.ts";
import { useReading } from "./scroll.ts";

/** So near its beginning, the chat reads on by itself. */
const EARLY = 400;
/** So many entries back the record is read for what became of a message. */
const BACK = 500;
const NONE: readonly Entry[] = [];
/** Whether a person said it, or ran it. */
const isMine = (row: Row | undefined): boolean => row?.kind === "sent" ? row.sent.what.kind === "message" : row?.kind === "entry" && isPersons(row.entry);
/** What nobody of this chat said: after it the agent's name stands anew. */
const isOutside = (row: Row | undefined): boolean => row?.kind === "entry" && row.begins === true;
/** By chat, the newest that was seen of it: what came while somebody was elsewhere is new too. */
const seen = new Map<string, string>();
const touch = matchMedia("(pointer: coarse)");
/** What has a press of its own. */
const PRESSED = "a, button, summary, input, textarea, [tabindex], [role=button]";

/** The conversation of a pane. `carded` is the question that stands below on its card, whose answer the card shows. */
export function ChatBox({ reader, pane, where, connected, known, sent, carded, act, drafts, draftKey }: { reader: ChatReader; pane: Pane; /** The name of its PC. */ where: string; connected: boolean; /** What the PC said of the pane still holds. */ known: boolean; sent: readonly Sent[]; carded: string | undefined; act: Acts; /** null where nobody can write. */ drafts: Drafts | null; draftKey: string }) {
  const failed = useSyncExternalStore(reader.subscribe, reader.failed);
  const [older, setOlder] = useState(false);
  const scroller = useRef<HTMLDivElement>(null), content = useRef<HTMLDivElement>(null);
  // what the browser did to the place is only to be told from a finger before other rows come in
  const settled = useRef((): unknown => null), subscribe = useCallback((changed: () => void) => reader.subscribe(() => { settled.current(); changed(); }), [reader]);
  const view = useSyncExternalStore(subscribe, reader.view);
  const conversation = view?.conversation, key = view && `${draftKey}|${conversation}`, { atEnd, onScroll, toEnd, settle } = useReading(scroller, content, key), passage = usePassage();
  useLayoutEffect(() => { settled.current = settle; }, [settle]);

  // what goes on in the background is no turn any more
  const status = pane.agent && (pane.status === "blocked" || (pane.status === "working" && !pane.background)) ? pane.status : null, resting = !status;
  useLayoutEffect(() => { if (resting) reader.rest(); }, [reader, resting, view?.unsure, view?.writing]);
  const writing = view?.writing, record = view?.entries ?? NONE, entries = useMemo(() => writing ? [...record, writing] : record, [record, writing]);
  // between two messages that wait for it an agent rests for a moment too
  const [rested, setRested] = useState(false);
  useEffect(() => {
    if (!resting || !known) return;
    const timer = setTimeout(() => setRested(true), GONE_MS);
    return () => { clearTimeout(timer); setRested(false); };
  }, [resting, known]);
  // what was seen in the record once, or is over without it, is never shown as sent again: not when the agent goes on, nor when it stands further up than what is here
  useEffect(() => {
    if (!view) return;
    const has = found(sent, view), done = spent(sent, view, rested);
    for (const item of sent) {
      const entry = has.get(item.request);
      if (entry !== undefined && !isOpen(item)) act.recorded(item, entry); else if (done.has(item.request)) act.forget(item);
    }
  }, [sent, view, act, rested]);
  // of what was written further up the record tells there whether it has it, or it still waits
  const back = view && !resting && view.entries.length < BACK && sent.some((item) => isAbove(item, view)) ? view.before : null;
  useEffect(() => { if (back !== null && connected && !failed) void reader.older(); }, [reader, back, connected, failed]);
  // what is written now is no answer yet that somebody copies
  const rows = useMemo(() => rowsOf(entries, shown(sent, view, resting).filter(({ what }) => what.kind !== "answer" || what.question.id !== carded), { resting: resting && !writing && view?.from === "record", thinking: settings.thinking }), [entries, sent, view, resting, writing, carded]);
  const nameOf = ({ id }: Row): string => reader.names.get(id) ?? id, newest = rows.findLast(({ kind }) => kind !== "foot");
  if (key !== null && newest && (atEnd || !seen.has(key))) seen.set(key, newest.id);

  const readOlder = useCallback((): void => { setOlder(true); void reader.older().finally(() => setOlder(false)); }, [reader]);
  // told by the browser: to measure it at each scroll moves what is read in WebKit
  const before = view?.before, more = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (before == null || !connected || failed) return;
    const near = new IntersectionObserver((seen) => { if (seen.some(({ isIntersecting }) => isIntersecting)) readOlder(); }, { root: scroller.current, rootMargin: `${EARLY}px 0px 0px` });
    near.observe(more.current!);
    return () => near.disconnect();
  }, [before, connected, failed, readOlder]);
  /** The part of the chat whose time and copies are in sight: the one under the mouse, or the one that was tapped. */
  const [over, setOver] = useState<string | null>(null), selecting = useRef(false);
  const partAt = ({ target, currentTarget }: MouseEvent): string | null => target instanceof Element && currentTarget.contains(target) ? target.closest<HTMLElement>(".row")?.dataset["part"] ?? null : null;
  // where they take room, as with a finger, none comes for a mouse: it would move what is under it
  const point = (event: PointerEvent): void => { if (!touch.matches) setOver(partAt(event)); };
  const tap = (event: MouseEvent): void => {
    const part = partAt(event), pressed = (event.target as Element).closest(PRESSED);
    // a tap that puts a selection away is no more than that
    if (!touch.matches || !part || selecting.current || getSelection()?.isCollapsed === false || (pressed && event.currentTarget.contains(pressed))) return;
    setOver(part === over ? null : part);
  };
  let part = "";
  const live: Live = known && status ? { status, since: pane.since } : null;
  // the line that says so: the work it does now, or what led to its question
  const liveAt = live?.status === "blocked" ? rows.findLastIndex((row) => row.kind === "work" || isMine(row)) : rows.length - 1;
  // it waits for the first word of who may say it. A question of its own comes first
  const empty = view && rows.length === 0, begins = empty && status !== "blocked" && drafts ? pane.agent : null;
  const note = "py-2 text-center text-sm text-dim", last = key === null ? undefined : seen.get(key), news = newest !== undefined && newest.id !== last && nameOf(newest) !== last;
  return (
    <div className="chat relative min-h-0 flex-1">
      <div className="scroller flex h-full flex-col-reverse overflow-y-auto overscroll-contain scroll-pb-8 -outline-offset-2" ref={scroller} onScroll={onScroll} tabIndex={0} role="log" aria-label={t.chat}>
        <div className={`mx-auto w-full ${begins ? "my-auto" : "mb-auto"} max-w-[calc(var(--chat-width)+2rem)] px-safe-4 pt-4 pb-[calc(1.25rem+var(--over,0px))] select-text`}>
          {before != null && <button ref={more} type="button" className="mx-auto mb-2 block min-h-11 px-4 text-sm text-accent" disabled={older} onClick={readOlder}>{older ? t.loading : t.older}</button>}
          {view?.from === "screen" && pane.agent && <p className={note}>{t.fromScreen}</p>}
          {!view && !failed && <p className={note}>{connected ? t.loading : t.connection.lost}</p>}
          {failed && <p className={`${note} text-blocked`} role="alert">{t.chatFailed} <button type="button" className="min-h-11 px-2 font-medium text-accent" onClick={() => void reader.read()}>{t.tryAgain}</button></p>}
          {empty && !begins && <p className={note}>{t.empty}</p>}
          {begins && <div className="py-6 text-center text-balance"><p className="text-[calc(1.375rem*var(--ui))]/tight font-semibold tracking-tight text-strong">{t.begins(shortOf(begins), lastOf(pane.folder))}</p><p className="mt-2 text-sm wrap-anywhere text-dim">{where} · {pane.folder}</p></div>}
          <div ref={content} onPointerOver={point} onPointerLeave={() => { if (!touch.matches) setOver(null); }} onPointerDown={() => { selecting.current = getSelection()?.isCollapsed === false; }} onClick={tap}>
            {rows.map((row, i) => {
              // whether the oldest one here begins its part is not known while there are older ones
              const mine = isMine(row), first = i === 0 ? view?.before == null : isMine(rows[i - 1]) !== mine;
              if (mine || first || (isOutside(rows[i - 1]) && !isOutside(row))) part = nameOf(row);
              return <div key={`${conversation}|${nameOf(row)}`} data-id={row.id} data-part={part} data-over={over === part || undefined} aria-busy={row.id === writing?.id || undefined} className={`row ${i === 0 || row.kind === "foot" ? "" : mine && first ? "mt-8" : "mt-3"}`}>
                {!mine && (first || isOutside(rows[i - 1])) && !isOutside(row) && pane.agent && <p className="mb-2 flex h-4.5 items-center gap-2 pl-1 text-xs font-medium tracking-tight text-dim"><Mark agent={pane.agent} size={13} tint="text-text" />{shortOf(pane.agent)}</p>}
                {view?.from === "screen" && row.kind === "entry" && row.entry.type === "text" ? <pre className="overflow-x-auto overscroll-x-contain text-xs/normal"><Drawing text={row.entry.text} /></pre>
                  : <Unfinished.Provider value={row.id === writing?.id}><RowView row={row} live={i === liveAt ? live : null} reader={reader} act={act} /></Unfinished.Provider>}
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
