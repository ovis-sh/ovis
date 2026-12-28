import { useRef } from "react";
import type { Choice } from "./more.tsx";

/** Each by what it stands for. Of two that nothing tells apart both are there. */
export function keyed(choices: readonly Choice[]): Map<string, Choice> {
  const all = new Map<string, Choice>();
  for (const choice of choices) {
    const own = choice.id ?? choice.label;
    let key = own;
    for (let n = 2; all.has(key); n += 1) key = `${own} ${n}`;
    all.set(key, choice);
  }
  return all;
}

/**
 * The rows as they stood when the menu was opened, each as it is now: none moves under a pointer that is on its way. One that has come since
 * is there the next time, and one that is gone does nothing.
 */
export function useStood(choices: readonly Choice[]): readonly Choice[] {
  const all = keyed(choices), was = useRef<readonly (readonly [string, Choice])[]>([...all]);
  // what one row led to has rows of its own
  if (!was.current.some(([key]) => all.has(key))) was.current = [...all];
  return was.current.map(([key, { icon, label, hint, sign, part }]) => all.get(key) ?? { icon, label, off: true, ...hint !== undefined && { hint }, ...sign !== undefined && { sign }, ...part !== undefined && { part } });
}
