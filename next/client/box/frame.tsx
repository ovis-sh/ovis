import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { Pane } from "../../protocol/v1.ts";
import type { PcView } from "../pc.ts";

/** What stands at the two ends of a box's title, by where it is shown: the way back on a phone, the pin and the cross on a PC. */
export interface Ends {
  before?: ReactNode; after?: ReactNode;
  /** Told while somebody writes in it, so that nothing else takes its place. */
  editing?: (on: boolean) => void;
  /** Shows another thing in this very box. */
  show: (at: string) => void;
}

export interface BoxProps { pc: PcView; pane: Pane; ends: Ends }

/** A box that hangs on a pane: what it shows, by name and place, and its tools. */
export const Frame = ({ icon: Icon, name, place, tools, said, before, after, children }: Pick<Ends, "before" | "after"> & { icon: LucideIcon; name: string; place?: ReactNode; tools?: ReactNode; said?: string | null; children: ReactNode }) => (
  <section className="box flex h-full min-h-0 min-w-0 flex-col bg-panel" aria-label={name}>
    <header className="flex-none border-b border-hair bg-chrome pt-safe wide:bg-panel wide:pt-0">
      <div className="flex h-12.75 items-center gap-1 px-safe-3 wide:h-10.25">
        {before || <Icon size={16} className="mr-1 flex-none text-dim" />}
        <h2 className="flex min-w-0 flex-1 items-baseline gap-2 font-semibold tracking-tight text-strong"><span className="max-w-full flex-none truncate">{name}</span>{place && <small className="min-w-0 truncate font-mono text-xs font-normal text-dim" title={typeof place === "string" ? place : undefined}>{place}</small>}</h2>
        {tools}{after}
      </div>
    </header>
    <p role="status" className="flex-none border-b border-hair px-safe-3 py-2 text-xs text-dim empty:hidden">{said}</p>
    {children}
  </section>
);

export const Note = ({ children }: { children: ReactNode }) => <p className="m-auto max-w-full p-8 text-center text-dim">{children}</p>;
/** The two or more faces of one box, one tap apart. */
export const Switch = ({ label, children }: { label: string; children: ReactNode }) => <nav aria-label={label} className="flex flex-none gap-0.5 rounded-md bg-key p-0.5 shadow-[inset_0_0_0_1px_var(--hair)]">{children}</nav>;
export const PART_OF_SWITCH = "flex h-6 items-center gap-1.5 rounded-sm px-3 text-xs font-semibold tracking-tight text-dim aria-[current]:bg-tab aria-[current]:text-strong aria-pressed:bg-tab aria-pressed:text-strong touch:h-9";
export const ROW = "flex min-h-7 w-full items-center gap-2 rounded-md pr-2 text-left text-sm hover:bg-row-hover touch:min-h-11 touch:text-base";
