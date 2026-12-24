import { useEffect, useRef } from "react";
import { isLeaving, overlays, uncover } from "./go.ts";
import { touch } from "./settings.ts";

/** What lies over the screen, each with what closes it; the last one opened is the last. */
const lies: { close: () => void | false }[] = [];
let due: ReturnType<typeof setTimeout> | undefined;
/** Places are on their way out whose things have gone already. */
let mine = false;

/** Each has a place in the browser's history, which a phone's back takes away. On the way to another one it waits until that is there. */
function take(): void { while (!isLeaving() && overlays() < lies.length) history.pushState({ ...history.state, over: overlays() + 1 }, "", location.href); }
/** They are given back a moment later: what comes instead of another one, as a question after a menu, takes over its place, and a link in it leads on by itself. */
function settle(): void {
  clearTimeout(due);
  due = setTimeout(() => {
    take();
    if (isLeaving() || overlays() === lies.length) return;
    mine = true;
    uncover(overlays() - lies.length);
  });
}
addEventListener("popstate", () => {
  // what has come meanwhile is not what goes with them
  if (!mine) for (const one of lies.splice(overlays()).reverse()) if (one.close() === false) lies.push(one);
  mine = false;
  settle();
});
// a page that is loaded again has the places and nothing that lies there
settle();

/** Whether there is a way back at hand that everybody uses: that of a phone or a tablet. */
export const handy = (): boolean => touch || matchMedia("(max-width: 768px)").matches;

/** For what lies over a screen: a phone's back closes it, and the last one opened first. `close` says false where it stays for now. `on`: whether it lies there, and does so. */
export function useBack(close: () => void | false, on = true): void {
  const now = useRef(close);
  now.current = close;
  useEffect(() => {
    if (!on) return;
    const own = { close: () => now.current() };
    lies.push(own);
    take();
    return () => {
      const at = lies.indexOf(own);
      if (at >= 0) lies.splice(at, 1);
      settle();
    };
  }, [on]);
}
