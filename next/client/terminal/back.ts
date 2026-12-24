import { useEffect, useRef } from "react";
import { isLeaving, overlays } from "../go.ts";

/** For what lies over the terminal: a phone's back closes it, and the last one opened first. Answers what else does. `on`: whether it does so here. */
export function useBack(close: () => void, on = true): () => void {
  const over = useRef(close);
  over.current = close;
  /** Its place among all that lie there; none once it is on its way out, which takes the browser a moment. */
  const place = useRef<number | null>(null);
  useEffect(() => {
    if (!on) return;
    const own = place.current = overlays() + 1;
    history.pushState({ ...history.state, over: own }, "", location.href);
    const back = (): void => { if (overlays() < own) over.current(); };
    addEventListener("popstate", back);
    return () => {
      removeEventListener("popstate", back);
      // taken away by something else than its own way out, while that still stands in the history. Whoever leaves the screen takes it along
      if (place.current !== null && overlays() >= own && !isLeaving()) history.back();
    };
  }, []);
  return () => {
    if (!on) return close();
    if (overlays() !== place.current || isLeaving()) return;
    place.current = null;
    history.back();
  };
}
