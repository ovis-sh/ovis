import { useEffect, useRef } from "react";
import { overlays } from "../go.ts";

/** For what lies over the terminal: a phone's back closes it, and the last one opened first. Answers what else does. `on`: whether it does so here. */
export function useBack(close: () => void, on = true): () => void {
  const over = useRef(close);
  over.current = close;
  useEffect(() => {
    if (!on) return;
    const own = overlays() + 1;
    history.pushState({ ...history.state, over: own }, "", location.href);
    const back = (): void => { if (overlays() < own) over.current(); };
    addEventListener("popstate", back);
    return () => {
      removeEventListener("popstate", back);
      // taken away by something else than its own way out, while that still stands in the history
      if (overlays() >= own) history.back();
    };
  }, []);
  return () => { if (on) history.back(); else close(); };
}
