import { useSyncExternalStore } from "react";
import type { Step, Task } from "../../protocol/v1.ts";
import { useNow } from "../parts.tsx";
import { spent } from "../words.ts";
import { more } from "./more-words.ts";

const onTurn = (turned: () => void): (() => void) => { document.addEventListener("visibilitychange", turned); return () => document.removeEventListener("visibilitychange", turned); };
/** Whether this page is one that can be seen, and in no tab behind another. */
export const useShown = (): boolean => useSyncExternalStore(onTurn, () => !document.hidden);

/** How it stands with a task or a step of a plan, and how long it took, or goes on by now. */
export function Stands({ of: { state, began, ended } }: { of: Pick<Task, "began" | "ended"> & { state: Task["state"] | Step["state"] } }) {
  const goesOn = state === "runs" || state === "now";
  return <>{more.states[state]}{began !== null && state !== "lost" && (goesOn ? <Since at={began} /> : ended !== null && <> · {spent(ended - began)}</>)}</>;
}
const Since = ({ at }: { at: number }) => { const now = useNow(1_000); return <> · {spent(now - at)}</>; };
