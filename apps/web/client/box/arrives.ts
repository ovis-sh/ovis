import { type RefObject, useLayoutEffect, useRef } from "react";
import type { Pane } from "../../../../packages/wire/v1.ts";
import { isOver } from "../go.ts";
import type { PcView } from "../pc.ts";
import { panesOf, showsPages, workspacesOf } from "../pcs.ts";
import { countOf } from "../run.ts";
import { bringPage } from "./with-open.ts";

/** Of a pane: when its agent began to use the last page that is known of, and when it handed one over last. 0 for none. */
export interface Met { page: number; handed: number }
export const metOf = ({ page, handed }: Pick<Pane, "page" | "handed">): Met => ({ page: page?.driven ? page.at : 0, handed: handed?.at ?? 0 });
/** What is known after `now`, and whether an agent began something there since `before`. What was there as it came to be known is no news, nor is one from before the last that is known. */
export function meet(before: Met | undefined, now: Met): { met: Met; isNews: boolean } {
  if (!before) return { met: now, isNews: false };
  return { met: { page: Math.max(before.page, now.page), handed: Math.max(before.handed, now.handed) }, isNews: now.page > before.page || now.handed > before.handed };
}

/** The pane that somebody came to, as it was then or as its PC first told of it. */
export interface Came { key: string; pane: Pane | false | undefined }

/**
 * Brings the page in the browser of a PC beside its pane, as the agent there begins to use one or hands one over: once for each, so that it
 * stays away where they close it. Beside a pane in `sight`, of the tab in front, it comes at once, but waits while something lies over that, as
 * the settings do. In any other tab, of whichever PC, it is there once somebody opens that. It stands only where there is room for it; elsewhere
 * the chat tells of the page, as it does of what began while nobody saw this window. `front`: the pane of the address, which is `came` as somebody came to it.
 */
export function Arrives({ pcs, pc, front, sight, covered, came }: { pcs: readonly PcView[]; pc: PcView; front: string; sight: readonly string[]; covered: boolean; came: RefObject<Came | undefined> }): null {
  const known = useRef(new Map<string, Met>());
  useLayoutEffect(() => {
    for (const on of pcs) {
      // what is kept of a PC from the last visit says nothing of what is there now
      if (on.connection !== "live") continue;
      for (const workspace of workspacesOf(on)) for (const pane of panesOf(on, workspace)) {
        const place = `${on.address}|${pane.id}|${countOf(on) ?? ""}`, isHere = on === pc && sight.includes(pane.id), was = isHere && pane.id === front && came.current?.pane;
        const { met, isNews } = meet(known.current.get(place) ?? (was ? metOf(was) : undefined), metOf(pane));
        if (isNews && !document.hidden && showsPages(on)) {
          if (isHere && (covered || isOver())) continue;
          bringPage(`${on.address}|${workspace.id}`, pane.id, isHere);
        }
        known.current.set(place, met);
      }
    }
  });
  return null;
}
