import { ChevronLeft, Pin, X } from "lucide-react";
import { type ReactNode, type RefObject, useCallback } from "react";
import type { Pane } from "../../protocol/v1.ts";
import { Edge, useSize } from "../edge.tsx";
import { TOOL } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { paneOf } from "../pcs.ts";
import { t } from "../words.ts";
import { FileBox } from "./file.tsx";
import { fixed } from "./files.ts";
import { ChangesBox } from "./changes.tsx";
import type { BoxProps } from "./frame.tsx";
import { change, type Open, type Place, withBack } from "./open.ts";
import { WebBox } from "./web.tsx";

/** What stands at a place: a file or a folder, what changed, or a page. */
export function Box({ at, ...given }: BoxProps & Pick<Place, "at">) {
  const [kind, name] = at.split("/"), what = decodeURIComponent(name ?? "");
  // each stands for one thing alone: what it holds is not to be taken for that of another
  const key = `${given.pc.address}|${fixed(given.pane, at)}`;
  return kind === "file" ? <FileBox key={key} {...given} at={what} /> : kind === "web" ? <WebBox key={key} {...given} at={what} /> : <ChangesBox key={`${key}|${given.pane.folder}`} {...given} />;
}

/** The boxes beside a pane, one under the other, and the edge between them and it. */
export function Boxes({ pc, pane: beside, workspace, boxes, face, busy }: { pc: PcView; pane: Pane; workspace: string; boxes: readonly Open[]; /** The other face of the pane. */ face: ReactNode; busy: RefObject<Set<number>> }) {
  const [size, resize] = useSize("ovis:next-beside-boxes");
  return <>
    <Edge way="across" label={t.widthOfBoxes} size={size} least={280} most={(room) => room * 3 / 4} resize={resize}
      className="peer relative z-10 w-0 flex-none cursor-col-resize outline-none before:absolute before:inset-y-0 before:-left-0.5 before:w-2 after:absolute after:inset-y-0 after:-left-px after:w-px after:bg-hair hover:after:bg-line-strong focus-visible:after:bg-accent active:after:bg-accent" />
    {/* a page in a box would take the pointer from the edge */}
    <div style={{ width: size === null ? "50%" : `clamp(25%, 100% - ${size}px, 75%)` }} className="flex flex-none flex-col divide-y divide-hair overflow-y-auto peer-active:pointer-events-none">
      {boxes.map((box) => box.at === "face" ? <div key={box.id} className="flex min-h-48 flex-1 basis-0 flex-col">{face}</div> : <OneBox key={`${workspace}|${box.id}`} pc={pc} pane={paneOf(pc, box.pane) ?? beside} workspace={workspace} box={box} busy={busy} />)}
    </div>
  </>;
}

function OneBox({ pc, pane, workspace, box: { id, at, pinned, was }, busy }: { pc: PcView; pane: Pane; workspace: string; box: Open; busy: RefObject<Set<number>> }) {
  const editing = useCallback((on: boolean): void => { if (on) busy.current.add(id); else busy.current.delete(id); }, [id]);
  const pin = pinned ? t.unpin : t.pin;
  return <div data-box={id} className="min-h-48 flex-1 basis-0 overflow-hidden">
    <Box pc={pc} pane={pane} at={at} ends={{
      editing, show: (at) => change(workspace, (all) => all.map((box) => box.id === id ? { ...box, at } : box)),
      before: was.length > 0 && <button type="button" className={`${TOOL} -ml-2`} aria-label={t.back} title={t.back} onClick={() => change(workspace, (all) => withBack(all, id))}><ChevronLeft size={18} /></button>,
      after: <>
        <button type="button" className={`${TOOL} aria-pressed:text-accent`} aria-label={pin} title={pin} aria-pressed={!!pinned} onClick={() => change(workspace, (all) => all.map((box) => box.id === id ? { ...box, pinned: !pinned } : box))}><Pin size={16} className={pinned ? "fill-current" : ""} /></button>
        <button type="button" className={TOOL} aria-label={t.close} title={t.close} onClick={() => change(workspace, (all) => all.filter((box) => box.id !== id))}><X size={18} /></button>
      </>,
    }} />
  </div>;
}
