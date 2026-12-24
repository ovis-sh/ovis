import type { DONE } from "../protocol/counted.ts";
import type { Result } from "./receipts.ts";

/** Who counts how Ovis is used, as far as the person at this PC was told of it and lets it. It never fails, and holds nothing up. */
export interface Counts {
  /** Somebody has Ovis open on the screen `request` comes from. */
  opened(request: Request): void;
  /** What was done or shown on that screen. Names nobody counts are passed over. */
  used(request: Request, names: readonly string[], shown?: readonly string[]): void;
  /** An answer from Ovis begins in a pane; what it gives back is told whether it arrived. */
  answering(pane: string): (arrived: boolean) => void;
  alert(what: "delivered" | "opened"): void;
  /** The person was not told yet what is counted: nothing is until then. */
  untold(): boolean;
  /** They were now, or they want none of it. */
  told(): void;
  off(): void;
}

/** Called as something begins that is done only once, however often it is asked for; what it gives back, as it ends. */
export type Begins = () => (result: Result) => void;

type Done = typeof DONE[number];

/** Counts `names` once something was delivered. */
export const delivered = (counts: Counts | undefined, request: Request, names: readonly Done[]): Begins => () => ({ result }) => { if (result === "delivered") counts?.used(request, names); };
/** A message, its files, and what its agent takes as a command and not as words. */
export const inMessage = ({ text, files }: { text: string; files: readonly string[] }): Done[] =>
  ["chat_send", ...files.length > 0 ? ["composer_attach"] as const : [], .../^\/[\w:-]+(?:\s|$)/.test(text) ? ["composer_slash"] as const : []];
/** A change of the tabs. Which button, menu or key asked for it nobody tells. */
export const BY_CHANGE: Partial<Record<string, Done>> = { split: "split_by_button", new_tab: "new_tab_by_button", close: "close_pane_by_button" };
