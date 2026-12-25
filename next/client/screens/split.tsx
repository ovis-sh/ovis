import { type KeyboardEvent, type PointerEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { fair, panesIn, shareAt } from "../../protocol/shape.ts";
import type { Pane, Shape, Tab } from "../../protocol/v1.ts";
import { go } from "../go.ts";
import { asksMenu } from "../keys.ts";
import { stands } from "../moves.ts";
import { CARD } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { linkTo, paneOf } from "../pcs.ts";
import { t } from "../words.ts";
import type { Layout } from "./tabs.tsx";

/** A part of a tab, each number a share of the whole. */
interface Area { left: number; top: number; width: number; height: number }
/** The line between the two halves of a split, and the split it belongs to. */
interface Divider {
  path: boolean[]; across: boolean; share: number; area: Area;
  /** The first pane on each side, which stays the first when one is opened beside it: with another there it is another line. */
  between: string;
}

/** An arrow key is let go of by then. */
const RESTS_MS = 250;
const WHOLE: Area = { left: 0, top: 0, width: 1, height: 1 };

/** Where each pane of a tab stands, and what can be drawn aside between them. */
export function place(shape: Shape, area = WHOLE, path: boolean[] = []): { panes: { id: string; area: Area }[]; dividers: Divider[] } {
  if ("pane" in shape) return { panes: [{ id: shape.pane, area }], dividers: [] };
  const across = shape.split === "right", { left, top, width, height } = area, { share } = shape;
  const first = place(shape.first, across ? { ...area, width: width * share } : { ...area, height: height * share }, [...path, false]);
  const second = place(shape.second, across ? { ...area, left: left + width * share, width: width * (1 - share) } : { ...area, top: top + height * share, height: height * (1 - share) }, [...path, true]);
  return { panes: [...first.panes, ...second.panes], dividers: [{ path, across, share, area, between: [shape.first, shape.second].map((half) => panesIn(half)[0]).join() }, ...first.dividers, ...second.dividers] };
}

const css = ({ left, top, width, height }: Area) => ({ left: `${left * 100}%`, top: `${top * 100}%`, width: `${width * 100}%`, height: `${height * 100}%` });

/**
 * The panes of a tab as they stand in it, each under its `head`. Without heads, as on a phone, the one the address
 * names, `shown`, has all the room. `face` draws what is in a pane.
 */
export function Panes({ pc, tab, shown, layout, head, face }: { pc: PcView; tab: Tab | undefined; shown: Pane; layout: Layout; head: ((pane: Pane) => ReactNode) | undefined; face: (pane: Pane) => ReactNode }) {
  const canvas = useRef<HTMLDivElement>(null);
  // a line that was drawn aside stays there until the PC says where it is now
  const [drawn, setDrawn] = useState<{ of: Shape; path: boolean[]; share: number } | null>(null);
  const alone = !head || !tab || tab.alone !== null;
  const shape: Shape = alone ? { pane: shown.id } : drawn?.of === tab.shape ? shareAt(tab.shape, drawn.path, drawn.share) : tab.shape;
  const { panes, dividers } = place(shape);
  // in one order whatever the shape: an element that is moved loses the place of what scrolls in it
  panes.sort((a, b) => a.id < b.id ? -1 : 1);
  const share = async (path: boolean[], share: number): Promise<void> => {
    const mine = { of: tab!.shape, path, share };
    setDrawn(mine);
    if (!await layout.change({ do: "share", tab: tab!.id, path, share })) setDrawn((now) => now === mine ? null : now);
  };
  return (
    <div ref={canvas} className="relative min-h-0 flex-1">
      {panes.flatMap(({ id, area }) => {
        const pane = paneOf(pc, id);
        return pane ? [<Frame key={id} pc={pc} pane={pane} on={pane === shown} only={!tab || "pane" in tab.shape} may={layout.may} area={area} head={head?.(pane)}>{face(pane)}</Frame>] : [];
      })}
      {layout.may && !tab?.fixed && dividers.map((divider) => <Handle key={`${divider.path.map(Number).join("")} ${divider.between}`} {...divider} canvas={canvas} onDraw={(to) => setDrawn(to === null ? null : { of: tab!.shape, path: divider.path, share: to })} onDone={(to) => void share(divider.path, to)} />)}
    </div>
  );
}

/** One pane. Whatever in it is pressed or gets the focus makes it the one the address names; to ask for its menu does not. */
function Frame({ pc, pane, on, only, may, area, head, children }: { pc: PcView; pane: Pane; on: boolean; /** It has its tab to itself: nobody asks which one is in use. */ only: boolean; may: boolean; area: Area; head: ReactNode; children: ReactNode }) {
  const choose = (): void => { if (!on) go(linkTo(pc, pane.id), true); };
  return (
    <section style={css(area)} aria-label={pane.title} data-menu={may ? `pane:${pane.id}` : undefined} onPointerDownCapture={(event) => { if (!asksMenu(event)) choose(); }} onFocus={choose} className="absolute flex flex-col wide:p-0.75">
      <div ref={stands} data-on={(head && on && !only) || undefined} className={CARD}>{head}{children}</div>
    </section>
  );
}

/** What is taken to draw the line of a split aside, by a pointer or with the arrow keys. */
function Handle({ across, share, area, canvas, onDraw, onDone }: Divider & { canvas: { current: HTMLDivElement | null }; onDraw: (share: number | null) => void; onDone: (share: number) => void }) {
  const to = useRef<number | null>(null), rests = useRef<ReturnType<typeof setTimeout>>(undefined);
  // what the PC has not been told yet when the line is gone is not to be seen here alone
  useEffect(() => () => {
    clearTimeout(rests.current);
    if (rests.current !== undefined || to.current !== null) onDraw(null);
  }, []);
  const move = (event: PointerEvent): void => {
    if (to.current === null) return;
    const box = canvas.current!.getBoundingClientRect();
    to.current = fair(across ? ((event.clientX - box.left) / box.width - area.left) / area.width : ((event.clientY - box.top) / box.height - area.top) / area.height);
    onDraw(to.current);
  };
  const step = (event: KeyboardEvent): void => {
    const by = event.key === (across ? "ArrowLeft" : "ArrowUp") ? -0.05 : event.key === (across ? "ArrowRight" : "ArrowDown") ? 0.05 : 0;
    if (!by) return;
    event.preventDefault();
    // a key that is held draws it on, and the PC is told where it came to rest
    const next = fair(share + by);
    onDraw(next);
    clearTimeout(rests.current);
    rests.current = setTimeout(() => { rests.current = undefined; onDone(next); }, RESTS_MS);
  };
  const at = css(across ? { ...area, left: area.left + area.width * share } : { ...area, top: area.top + area.height * share });
  return (
    <div role="separator" tabIndex={0} aria-label={t.resizeSplit} aria-orientation={across ? "vertical" : "horizontal"} aria-valuenow={Math.round(share * 100)} aria-valuemin={10} aria-valuemax={90}
      style={across ? { left: at.left, top: at.top, height: at.height } : { left: at.left, top: at.top, width: at.width }}
      className={`group absolute z-10 grid touch-none place-items-center outline-none ${across ? "w-2 -translate-x-1/2 cursor-col-resize touch:w-5" : "h-2 -translate-y-1/2 cursor-row-resize touch:h-5"}`}
      onPointerDown={(event) => { if (event.button === 0) { event.preventDefault(); clearTimeout(rests.current); rests.current = undefined; event.currentTarget.setPointerCapture(event.pointerId); to.current = share; } }}
      onPointerMove={move} onPointerCancel={() => { to.current = null; onDraw(null); }} onKeyDown={step}
      onPointerUp={() => { const share = to.current; to.current = null; if (share !== null) onDone(share); }}>
      <i className={`rounded-full bg-accent opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 group-active:opacity-100 ${across ? "h-9 w-1" : "h-1 w-9"}`} />
    </div>
  );
}
