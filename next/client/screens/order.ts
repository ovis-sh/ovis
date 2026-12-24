/** So far a mouse goes before a press becomes a drag, and so near to an end of the row it draws the row along. */
const SLOP = 6, EDGE = 28, STEP = 8;

/**
 * The tabs in `row` (`data-tab`, their id) are drawn to another place with a mouse, and with Alt, Shift and an arrow. The
 * arrows alone, Home and End go from one to the next. `put` places a tab before another, or last, and is told whether the
 * keys did it; false: nobody may. One
 * that is `data-fixed` has its place from somebody else. A finger moves the row itself; it has the menu of a tab.
 */
export function orders(row: HTMLElement, put: false | ((tab: string, before: string | null, byKeys: boolean) => void)): () => void {
  const stop = new AbortController(), { signal } = stop;
  const all = (): HTMLElement[] => [...row.querySelectorAll<HTMLElement>("[data-tab]")], idOf = (tab: HTMLElement | undefined): string | null => tab?.dataset["tab"] ?? null;
  /** Before which tab `tab` is to go of those that have a place of their own, or behind the `last` one of all: undefined where it stands there. */
  const to = (tab: HTMLElement, place: (others: HTMLElement[]) => number): { before: HTMLElement | undefined; last: HTMLElement } | undefined => {
    const movable = all().filter((one) => one.dataset["fixed"] === undefined), from = movable.indexOf(tab), at = place(movable);
    return from < 0 || at < 0 || at > movable.length || at === from || at === from + 1 ? undefined : { before: movable[at], last: all().at(-1)! };
  };

  row.addEventListener("keydown", (event) => {
    const { key, altKey, shiftKey, ctrlKey, metaKey } = event, link = event.target as Element, tab = link.parentElement!, tabs = all(), at = tabs.indexOf(tab), by = key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : 0;
    if (!link.matches("a") || at < 0 || ctrlKey || metaKey || altKey !== shiftKey) return;
    if (altKey) {
      if (!by || !put) return;
      event.preventDefault();
      const there = to(tab, (movable) => movable.indexOf(tab) + (by > 0 ? 2 : -1));
      if (there && !event.repeat) put(idOf(tab)!, idOf(there.before), true);
      return;
    }
    const next = by ? tabs[at + by] : key === "Home" ? tabs[0] : key === "End" ? tabs.at(-1) : undefined;
    if (!next && !by) return;
    event.preventDefault();
    next?.querySelector("a")?.focus();
    // a browser leaves one where it is of which it sees a part
    next?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, { signal });

  let ends = (): void => {};
  if (put) row.addEventListener("pointerdown", (press) => {
    const tab = (press.target as Element).closest<HTMLElement>("[data-tab]"), begun = new AbortController(), held = { signal: begun.signal, capture: true };
    if (press.pointerType !== "mouse" || press.button !== 0 || press.ctrlKey || !tab || tab.dataset["fixed"] !== undefined || (press.target as Element).closest("button, input")) return;
    let x = press.clientX, y = press.clientY, frame = 0, there: ReturnType<typeof to>;
    const clear = (): void => { for (const one of all()) delete one.dataset["line"]; };
    ends = (): void => { begun.abort(); cancelAnimationFrame(frame); clear(); delete tab.dataset["drawn"]; };
    /** Where the tab would go now; the row moves under a mouse that rests at its end. */
    const aim = (): void => {
      // the room beside the last tab is after it
      const { left, right } = row.getBoundingClientRect(), room = row.parentElement!.getBoundingClientRect(), over = tab.isConnected && x > room.left - EDGE && x < room.right + EDGE && y > room.top - EDGE && y < room.bottom + EDGE;
      if (over) row.scrollLeft += x < left + EDGE ? -STEP : x > right - EDGE ? STEP : 0;
      there = over ? to(tab, (movable) => movable.filter((one) => { const box = one.getBoundingClientRect(); return box.x + box.width / 2 < x; }).length) : undefined;
    };
    const look = (): void => {
      aim();
      clear();
      if (there) (there.before ?? there.last).dataset["line"] = there.before ? "before" : "after";
      frame = requestAnimationFrame(look);
    };
    window.addEventListener("pointermove", (move) => {
      ({ clientX: x, clientY: y } = move);
      if (frame || Math.hypot(x - press.clientX, y - press.clientY) < SLOP) return;
      tab.dataset["drawn"] = "";
      // also over the page of somebody else, in a box beside the pane
      row.setPointerCapture(press.pointerId);
      // whatever becomes of it, the tab is not opened as well
      const none = (click: Event): void => { click.preventDefault(); click.stopPropagation(); }, pressed = (): void => removeEventListener("click", none, true);
      addEventListener("click", none, true);
      for (const over of ["pointerup", "pointercancel"]) addEventListener(over, () => setTimeout(pressed), { once: true, capture: true });
      look();
    }, held);
    window.addEventListener("pointerup", () => {
      ends();
      if (!frame) return;
      aim();
      if (there) put(idOf(tab)!, idOf(there.before), false);
    }, held);
    // of the window, and not of the field that had the focus
    for (const over of ["pointercancel", "blur"]) addEventListener(over, ({ type, target }) => { if (type !== "blur" || target === window) ends(); }, held);
    window.addEventListener("keydown", (event) => { if (frame && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); ends(); } }, held);
  }, { signal });
  return () => { stop.abort(); ends(); };
}
