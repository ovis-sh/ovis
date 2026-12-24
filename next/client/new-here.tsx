import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { TOOL } from "./parts.tsx";
import { recall, remember } from "./remember.ts";
import { leaveFor } from "./go.ts";
import { today } from "./way.ts";
import { language } from "./words.ts";

/** One line for whoever knows the earlier screens: that these are new, and where the way back is. Once it has stood there for a moment it does not come again. */
const WORDS = {
  en: { before: "New screens. ", back: "The earlier ones", after: " are in the ⋯ menu of a pane, too.", dismiss: "Dismiss" },
  ko: { before: "새 화면이에요. ", back: "이전 화면", after: "은 패널 위 ⋯ 메뉴에도 있어요.", dismiss: "닫기" },
}[language];
const SEEN_MS = 2_000;

export function NewHere() {
  const [closed, setClosed] = useState(() => recall("ovis:next-told") !== null);
  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) { remember("ovis:next-told", "1"); clearInterval(timer); } }, SEEN_MS);
    return () => clearInterval(timer);
  }, []);
  return !closed && <p className="flex flex-none items-center gap-2 border-t border-hair px-safe-3 py-1 text-xs/normal text-dim">
    <span className="flex-1">{WORDS.before}<a className="relative text-accent touch:before:absolute touch:before:-inset-x-1 touch:before:-inset-y-3.5" href={today()} onClick={(event) => { event.preventDefault(); leaveFor(event.currentTarget.href); }}>{WORDS.back}</a>{WORDS.after}</span>
    <button type="button" className={`${TOOL} text-dim`} aria-label={WORDS.dismiss} onClick={() => { remember("ovis:next-told", "1"); setClosed(true); }}><X size={14} /></button>
  </p>;
}
