import { recall, remember } from "./remember.ts";

/** Whether the panel of who waits is open, and what somebody chose there. Apart from the panel itself, so that a note and a pane do without that. */

const OPEN = "ovis:next-pending";
/** As `useNarrow` has it (parts.tsx). */
export const isPhone = (): boolean => matchMedia("(max-width: 768px)").matches;

const told = new Set<() => void>();
export const onOpen = (changed: () => void): (() => void) => { told.add(changed); return () => { told.delete(changed); }; };

/** On a phone it lies over the page: there it is never open by itself, and nothing of it is kept. */
let open = recall(OPEN) === "1" && !isPhone();
export const isOpen = (): boolean => open;
export function show(now: boolean): void {
  open = now;
  if (!isPhone()) remember(OPEN, now ? "1" : "");
  for (const changed of told) changed();
}

/** Whether a finish waits until somebody closes its row, and not only until they looked. One word for every page of this device: what the panel shows is what a pane goes by. */
const KEEPS = "ovis:next-pending-keeps";
let keeping = recall(KEEPS) === "1";
export const keeps = (): boolean => keeping;
export function keep(now: boolean): void {
  keeping = now;
  remember(KEEPS, now ? "1" : null);
  for (const changed of told) changed();
}
window.addEventListener("storage", ({ key }) => {
  if (key !== null && key !== KEEPS) return;
  keeping = recall(KEEPS) === "1";
  for (const changed of told) changed();
});
