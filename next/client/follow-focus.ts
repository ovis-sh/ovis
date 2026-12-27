import { useEffect, useRef } from "react";
import type { Pc } from "../protocol/v1-first.ts";
import { panesIn } from "../protocol/shape.ts";
import type { Drafts } from "./drafts.ts";
import { go, overlays } from "./go.ts";
import { isOurs } from "./layout.ts";
import type { PcView } from "./pc.ts";
import { linkTo, paneOf, tabsOf, workspacesOf } from "./pcs.ts";
import { all } from "./settings.ts";

/** Somebody types here, or something lies open: to go elsewhere would take that from them. */
const busy = (): boolean => document.hasFocus() && (overlays() > 0 || document.querySelector("[aria-modal=true], dialog[open]") !== null
  || document.activeElement?.matches("textarea, input, select, [contenteditable]:not([contenteditable=false])") === true);

/**
 * Goes to the pane that somebody brings to the front in herdr's own window, on a device that asked for it, on the PC it looks at.
 * What comes there only because the one before it has closed was brought by nobody. One that shows already, or was passed over
 * because somebody was busy here, is not gone to later. `pane`: the one that is looked at, undefined where that is none.
 */
export function useFollow(pc: PcView | undefined, pane: string | undefined, drafts: Drafts): void {
  const front = (pc?.entities.get("pc") as Pc | undefined)?.front, before = useRef<{ address: string | undefined; front: string | undefined }>(undefined);
  useEffect(() => {
    const was = before.current;
    before.current = { address: pc?.address, front };
    if (!pc || !front || was?.address !== pc.address || !was.front || was.front === front) return;
    if (all["releasePaneAway"] !== true || all["followHerdrFocus"] !== true || pane === undefined || isOurs(front) || !paneOf(pc, front) || !paneOf(pc, was.front)) return;
    const shows = workspacesOf(pc).flatMap((workspace) => tabsOf(pc, workspace)).some(({ shape }) => { const panes = panesIn(shape); return panes.includes(pane) && panes.includes(front); });
    if (front === pane || shows || busy() || (document.hasFocus() && drafts.holds(`${pc.address}|${pane}`))) return;
    go(linkTo(pc, front), true, true);
  }, [pc, front, pane, drafts]);
}
