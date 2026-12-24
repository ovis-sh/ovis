import { ChevronLeft, Pin, X } from "lucide-react";
import { type PointerEvent, type ReactNode, type RefObject, useCallback, useRef, useState } from "react";
import type { Pane } from "../../protocol/v1.ts";
import { TOOL } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { paneOf } from "../pcs.ts";
import { recall, remember } from "../remember.ts";
import { t } from "../words.ts";
import { FileBox } from "./file.tsx";
import { ChangesBox } from "./changes.tsx";
import type { BoxProps } from "./frame.tsx";
import { change, type Open, type Place, withBack, withOpen } from "./open.ts";
import { WebBox } from "./web.tsx";

/** What stands at a place: a file or a folder, what changed, or a page. */
export function Box({ at, ...given }: BoxProps & Pick<Place, "at">) {
  const [kind, name] = at.split("/"), what = decodeURIComponent(name ?? "");
  // each stands for one thing alone: what it holds is not to be taken for that of another
  const key = `${given.pane.folder}|${at}`;
  return kind === "file" ? <FileBox key={key} {...given} at={what} /> : kind === "web" ? <WebBox key={key} {...given} at={what} /> : <ChangesBox key={key} {...given} />;
}

const SHARE = "ovis:next-boxes-share", least = 25;

/** The boxes beside a pane, one under the other, and the edge that shares the width between them. */
export function Beside({ pc, pane: beside, workspace, boxes, face, busy }: { pc: PcView; pane: Pane; workspace: string; boxes: readonly Open[]; /** The other face of the pane. */ face: ReactNode; busy: RefObject<Set<number>> }) {
  const [share, setShare] = useState(() => Number(recall(SHARE)) || 50), [dragging, setDragging] = useState(false), edge = useRef<HTMLDivElement>(null);
  const put = (percent: number): void => { const next = Math.min(100 - least, Math.max(least, percent)); setShare(next); remember(SHARE, String(next)); };
  const drag = ({ clientX, buttons }: PointerEvent): void => {
    const all = edge.current!.parentElement!.getBoundingClientRect();
    if (dragging && buttons & 1) put((all.right - clientX) / all.width * 100);
  };
  const stop = (): void => setDragging(false);
  return <>
    <div ref={edge} role="separator" aria-orientation="vertical" aria-label={t.widthOfBoxes} aria-valuenow={Math.round(share)} aria-valuemin={least} aria-valuemax={100 - least} tabIndex={0}
      className="relative z-1 -mr-2 w-2 flex-none cursor-col-resize touch-none border-l border-hair hover:bg-hover focus-visible:bg-hover"
      onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); setDragging(true); }} onPointerMove={drag} onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop}
      onDoubleClick={() => put(50)} onKeyDown={({ key }) => { if (key === "ArrowLeft") put(share + 5); else if (key === "ArrowRight") put(share - 5); }} />
    {/* a page in a box would take the pointer from the edge */}
    <div style={{ width: `${share}%` }} className={`flex flex-none flex-col divide-y divide-hair overflow-y-auto ${dragging ? "pointer-events-none" : ""}`}>
      {boxes.map((box) => box.at === "face" ? <div key={box.id} className="flex min-h-48 flex-1 basis-0 flex-col">{face}</div> : <OneBox key={box.id} pc={pc} pane={paneOf(pc, box.pane) ?? beside} workspace={workspace} box={box} busy={busy} />)}
    </div>
  </>;
}

function OneBox({ pc, pane, workspace, box: { id, at, pinned, was }, busy }: { pc: PcView; pane: Pane; workspace: string; box: Open; busy: RefObject<Set<number>> }) {
  const editing = useCallback((on: boolean): void => { if (on) busy.current.add(id); else busy.current.delete(id); }, [id]);
  const pin = pinned ? t.unpin : t.pin;
  return <div data-box={id} className="min-h-48 flex-1 basis-0 overflow-hidden">
    <Box pc={pc} pane={pane} at={at} ends={{
      editing, show: (at) => change(workspace, (all) => withOpen(all, { pane: pane.id, at }, { from: id, instead: true })),
      before: was.length > 0 && <button type="button" className={`${TOOL} -ml-2`} aria-label={t.back} title={t.back} onClick={() => change(workspace, (all) => withBack(all, id))}><ChevronLeft size={18} /></button>,
      after: <>
        <button type="button" className={`${TOOL} aria-pressed:text-accent`} aria-label={pin} title={pin} aria-pressed={!!pinned} onClick={() => change(workspace, (all) => all.map((box) => box.id === id ? { ...box, pinned: !pinned } : box))}><Pin size={16} className={pinned ? "fill-current" : ""} /></button>
        <button type="button" className={TOOL} aria-label={t.close} title={t.close} onClick={() => change(workspace, (all) => all.filter((box) => box.id !== id))}><X size={18} /></button>
      </>,
    }} />
  </div>;
}
