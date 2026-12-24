import { Dialog } from "@base-ui/react/dialog";
import { LoaderCircle, User, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Finds, type Pane } from "../../protocol/v1.ts";
import { handy, useBack } from "../back.ts";
import { Mark, TOOL } from "../parts.tsx";
import { fetch } from "../way.ts";
import { timeOf } from "./foot.tsx";
import { more } from "./more-words.ts";

export type Revealed = "shown" | "missing" | "failed";
/** Where an entry stands: `end` and `newer` as the reader takes them (reader.ts), null for the newest page. */
export interface Place { entry: string; end: string | null; newer: string[] }
type State = "looks" | "all" | "many" | "gone" | "failed";

const LEAST = 2, MOST = 200, TYPING_MS = 250;

/** Finds words in the whole conversation, also in what is not on the page yet, and brings the chat there. */
export function Search({ at, conversation, agent, reveal, onClose }: { /** Where the PC tells of the chat. */ at: string; /** null for a terminal that no record belongs to, nothing before the PC has told. */ conversation: string | null | undefined; agent: Pane["agent"]; reveal: (find: Place, over: AbortSignal) => Promise<Revealed>; /** `there`: the chat has gone to what was found. */ onClose: (there: boolean) => void }) {
  const [words, setWords] = useState(""), [again, setAgain] = useState(0), [active, setActive] = useState(0);
  const [found, setFound] = useState<{ finds: Finds["finds"]; state: State } | null>(null), [going, setGoing] = useState<Revealed | "goes" | null>(null);
  const field = useRef<HTMLInputElement>(null), goes = useRef<AbortController>(undefined), ends = useRef<string[]>([]);

  const wanted = words.trim();
  useEffect(() => {
    setActive(0);
    setGoing(null);
    setFound(null);
    ends.current = [];
    if (wanted.length < LEAST || conversation == null) return;
    const over = new AbortController();
    const look = async (): Promise<void> => {
      let finds: Finds["finds"] = [];
      try {
        for (let before: string | null = ""; before !== null;) {
          setFound({ finds, state: "looks" });
          const answer = await fetch(`${at}/search?${new URLSearchParams({ words: wanted, conversation, ...before && { before } })}`, { signal: over.signal });
          if (over.signal.aborted) return;
          if (!answer.ok) return setFound({ finds, state: answer.status === 409 ? "gone" : "failed" });
          const next = Finds.parse(await answer.json());
          finds = [...finds, ...next.finds];
          ends.current = [...ends.current, ...next.ends];
          if (finds.length > MOST || (finds.length === MOST && next.before !== null)) return setFound({ finds: finds.slice(0, MOST), state: "many" });
          before = next.before;
        }
        setFound({ finds, state: "all" });
      } catch { if (!over.signal.aborted) setFound({ finds, state: "failed" }); }
    };
    const timer = setTimeout(() => void look(), TYPING_MS);
    return () => { clearTimeout(timer); over.abort(); };
  }, [at, conversation, wanted, again]);

  // with other words, or without this window, nobody waits for the chat to go there any more
  useEffect(() => () => goes.current?.abort(), [wanted]);

  const finds = found?.finds ?? [], state = found?.state;
  const pick = async (index: number): Promise<void> => {
    const find = finds[index];
    if (!find || going === "goes") return;
    setActive(index);
    setGoing("goes");
    const { signal } = goes.current = new AbortController(), how = await reveal({ entry: find.entry, end: find.end, newer: find.end === null ? [] : ends.current.slice(0, ends.current.indexOf(find.end)) }, signal);
    if (signal.aborted) return;
    if (how === "shown") onClose(true); else setGoing(how);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    // the arrows and Enter of a word that is being composed choose a sign
    if (event.nativeEvent.isComposing || event.keyCode === 229 || finds.length === 0) return;
    if (event.key === "Enter") void pick(active);
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") setActive((active + (event.key === "ArrowDown" ? 1 : finds.length - 1)) % finds.length);
    else return;
    event.preventDefault();
  };
  useEffect(() => { document.getElementById(`find-${active}`)?.scrollIntoView({ block: "nearest" }); }, [active]);

  const says = going === "goes" ? more.loadsEarlier : going === "missing" ? more.notThere : going === "failed" ? more.earlierFailed
    : conversation === null ? more.noRecord : !wanted ? more.findsWhat : wanted.length < LEAST ? more.atLeast(LEAST) : !state || state === "looks" ? more.searching
    : state === "gone" ? more.conversationGone : state === "failed" ? more.searchFailed : state === "many" ? more.newestFinds(MOST) : finds.length === 0 ? more.noFinds : more.searchedAll;
  useBack(() => onClose(false), handy());
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(false); }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-20 bg-scrim" />
        <Dialog.Popup initialFocus={field} className="fixed inset-x-0 bottom-0 z-20 mx-auto flex h-[calc(100%-3rem)] flex-col overflow-hidden rounded-t-xl border border-hair-strong bg-panel pb-safe text-sm text-text shadow-menu outline-none wide:top-[12vh] wide:bottom-auto wide:h-auto wide:max-h-[76vh] wide:w-150 wide:max-w-[calc(100%-2rem)] wide:rounded-lg wide:pb-0">
          <Dialog.Title className="sr-only">{more.findInChat}</Dialog.Title>
          <div className="flex flex-none items-center gap-2 border-b border-hair p-3">
            <input ref={field} type="search" value={words} maxLength={MOST} placeholder={more.findPlaceholder} aria-label={more.findInChat} role="combobox" aria-expanded={finds.length > 0} aria-controls="finds" aria-activedescendant={finds.length > 0 ? `find-${active}` : undefined} autoComplete="off" spellCheck={false}
              onChange={(event) => setWords(event.target.value)} onKeyDown={onKeyDown} className="h-8.5 min-w-0 flex-1 rounded-md border border-line-strong bg-input px-3 text-text outline-none focus:border-accent touch:h-11 touch:text-field" />
            <Dialog.Close className={`${TOOL} text-dim`} aria-label={more.close}><X size={18} /></Dialog.Close>
          </div>
          <ul id="finds" role="listbox" aria-label={more.findInChat} className={`min-h-0 overflow-y-auto overscroll-contain p-1 empty:hidden max-wide:flex-1`}>
            {finds.map((find, i) => <li key={find.entry} id={`find-${i}`} role="option" aria-selected={i === active} onPointerMove={() => setActive(i)} onClick={() => void pick(i)}
              className="grid min-h-11 cursor-default grid-cols-[auto_1fr] items-start gap-x-2.5 rounded-md px-3 py-2 aria-selected:bg-hover">
              <span className="grid h-5 place-items-center text-dim">{find.mine ? <User size={14} aria-label={more.you} /> : <Mark agent={agent} size={14} />}</span>
              <span className="line-clamp-2 leading-5 [overflow-wrap:anywhere]">{find.lead}<b className="font-semibold text-strong underline decoration-accent decoration-2 underline-offset-2">{find.words}</b>{find.rest}</span>
              {find.at !== null && <time className="col-start-2 text-xs text-dim">{timeOf(find.at)}</time>}
            </li>)}
          </ul>
          <p role="status" className="flex min-h-10 flex-none items-center gap-2 border-t border-hair px-4 py-2 text-xs text-dim first:border-0">
            {(going === "goes" || (wanted.length >= LEAST && conversation !== null && (!state || state === "looks"))) && <LoaderCircle size={14} className="flex-none animate-spin motion-reduce:animate-none" />}<span>{says}</span>
            {(state === "failed" || state === "gone") && going === null && <button type="button" className="ml-auto min-h-8 px-2 font-medium text-accent touch:min-h-11" onClick={() => setAgain(again + 1)}>{more.tryAgain}</button>}
          </p>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
