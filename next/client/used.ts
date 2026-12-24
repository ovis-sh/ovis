import type { PRESSED, SHOWN } from "../protocol/counted.ts";

type Kind = "chat" | "terminal";
type Shown = typeof SHOWN[number];
export type Use = typeof PRESSED[number] | `view_${Kind}_${string}`;

/** What was pressed and shown here since the PC was last told (count.tsx). The PC counts it, if whoever uses it was told and lets it. */
export const uses: Use[] = [];
export const shown = new Set<string>();
export const used = (...names: Use[]): void => { uses.push(...names); };
export const wasShown = (name: Shown): void => { shown.add(name); };

/** Another face of a pane was asked for: by which control, and for whose pane. */
export const viewed = (to: Kind, by: "header" | "pane" | "shortcut", agent: { id: string } | null): Use[] => [`view_${to}_by_${by}`, `view_${to}_${agent?.id ?? "shell"}`];

/** For an element: a press of it is one of these, unless what it opens is open already. In what is `data-away`, a pane of another PC, nothing is counted. */
export const use = (...names: Use[]): { "data-use": string } => ({ "data-use": names.join(" ") });
/** For an element that does not always stand there: while it does, this is shown. */
export const shows = (name: Shown): { "data-shown": string } => ({ "data-shown": name });
// before the press does anything: a button may be another one after it
window.addEventListener("click", ({ target }) => {
  const pressed = target instanceof Element && target.closest<HTMLElement>("[data-use]:not([aria-expanded=true])");
  if (pressed && !pressed.closest("[data-away]")) uses.push(...pressed.dataset["use"]!.split(" ") as Use[]);
}, true);
