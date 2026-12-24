import { useEffect, useRef, useSyncExternalStore } from "react";
import type { Pane, Question } from "../../protocol/v1.ts";
import { say } from "../spoken.tsx";
import { t } from "../words.ts";
import { plainly } from "./foot.tsx";
import type { ChatReader } from "./reader.ts";
import { isPersons } from "./rows.ts";

/** The record of an agent may get its last words a moment after the agent rests. */
const SETTLES_MS = 1_000;

/** Has a screen reader say what comes in the chat somebody is at (`here`), each thing once: a question at once, and the last words of a turn when it is over. The steps in between and an answer that grows would be read without an end. */
export function Aloud({ reader, pane, question, here }: { reader: ChatReader; pane: Pane; question: Question | undefined; here: boolean }): null {
  useEffect(() => { if (here && question) say(`${t.question}: ${[question.text || t.unreadable, question.about].filter(Boolean).join(" ")}`); }, [here, question?.id]);

  const view = useSyncExternalStore(reader.subscribe, reader.view), conversation = view?.conversation;
  const resting = pane.status !== "blocked" && (pane.status !== "working" || pane.background === true);
  const turn = view?.from === "record" ? view.entries.slice(view.entries.findLastIndex(isPersons) + 1) : [];
  const last = turn.findLast((entry) => (entry.type === "text" && !entry.update) || (entry.type === "note" && entry.failed)), id = last?.id ?? null;
  const words = last && "text" in last ? plainly(last.text).trim() : "";
  const told = useRef<{ of: typeof conversation; id: string | null }>(undefined);
  useEffect(() => {
    if (!here || conversation === undefined) { told.current = undefined; return; }
    // what stood there when somebody came is not said
    if (!told.current || told.current.of !== conversation) told.current = { of: conversation, id: resting ? id : null };
    if (!resting || id === null || id === told.current.id) return;
    const timer = setTimeout(() => { told.current = { of: conversation, id }; say(words); }, SETTLES_MS);
    return () => clearTimeout(timer);
  }, [here, conversation, resting, id, words]);
  return null;
}
