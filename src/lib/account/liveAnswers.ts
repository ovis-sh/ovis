import { useEffect, useRef, useState } from "react";
import type { AccountPcState } from "../api.ts";
import { OFFLINE_AFTER_MS } from "./myPcs.ts";

/**
 * The account check's answers, each for as long as this page's own answered finding of a PC would be (pcSweep lets it
 * lapse after OFFLINE_AFTER_MS): an answer is live evidence only while its source would still stand. A new answer of a
 * PC starts its own time.
 */
export function useLiveAnswers(answers: ReadonlyMap<string, AccountPcState>): ReadonlyMap<string, AccountPcState> {
  const [lapsed, setLapsed] = useState<ReadonlyMap<string, AccountPcState>>(new Map());
  const timers = useRef(new Map<string, { readonly state: AccountPcState; readonly timer: ReturnType<typeof setTimeout> }>());
  const current = useRef(answers);
  current.current = answers;
  const key = [...answers].map(([id, state]) => `${id}:${state}`).join(" ");
  useEffect(() => {
    const answered = current.current;
    for (const [id, kept] of timers.current) {
      if (answered.get(id) === kept.state) continue;
      clearTimeout(kept.timer);
      timers.current.delete(id);
    }
    for (const [id, state] of answered) {
      if (timers.current.has(id)) continue;
      setLapsed((gone) => gone.has(id) ? new Map([...gone].filter(([other]) => other !== id)) : gone);
      timers.current.set(id, { state, timer: setTimeout(() => setLapsed((gone) => new Map(gone).set(id, state)), OFFLINE_AFTER_MS) });
    }
  }, [key]);
  useEffect(() => () => {
    for (const { timer } of timers.current.values()) clearTimeout(timer);
    timers.current.clear();
  }, []);
  return new Map([...answers].filter(([id, state]) => lapsed.get(id) !== state));
}
