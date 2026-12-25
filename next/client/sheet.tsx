import { Drawer } from "@base-ui/react/drawer";
import { type MouseEvent, type ReactElement, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { closeLast, useBack } from "./back.ts";
import { go } from "./go.ts";
import { type Choice, partsOf } from "./more.tsx";
import { UNDER } from "./parts.tsx";
import { drawsOut, letGo } from "./swipe.ts";
import { HOME } from "./way.ts";
import { t } from "./words.ts";

const EASE = "duration-200 ease-[cubic-bezier(.32,.72,0,1)] data-swiping:duration-0";

/** So much of its height a sheet is pulled down before it goes. The drawer itself asks for half, more than a thumb likes to go. */
const PULLED = 0.3;

/** A panel that comes in over the page from below. It goes with a swipe, a tap beside it, Escape, and a phone's back. */
export function Sheet({ label, trigger, tapped, open, onClose, focus, children }: { label: string; children: ReactNode } & ({ trigger: ReactElement; tapped: boolean; open?: never; onClose?: never; focus?: never } | { trigger?: never; tapped?: never; open: true; onClose: () => void; focus: () => HTMLElement | null })) {
  const [own, setOwn] = useState(tapped === true), shown = open ?? own, show = (now: boolean): void => { if (!open) setOwn(now); else if (!now) onClose(); };
  useBack(() => show(false), shown);
  return (
    <Drawer.Root swipeDirection="down" open={shown} onOpenChange={show}>
      {trigger && <Drawer.Trigger render={trigger} />}
      <Drawer.Portal>
        <Drawer.Backdrop className={`fixed inset-0 bg-scrim opacity-[calc(1-var(--drawer-swipe-progress))] transition-opacity data-starting-style:opacity-0 data-ending-style:opacity-0 ${EASE}`} />
        <Drawer.Viewport className="fixed inset-0 flex items-end">
          <Drawer.Popup {...focus && { initialFocus: () => focus() ?? true }} onTouchEndCapture={({ currentTarget: sheet }) => { if (parseFloat(getComputedStyle(sheet).getPropertyValue("--drawer-swipe-movement-y")) > sheet.offsetHeight * PULLED) show(false); }} className={`flex max-h-[calc(100%-1.5rem)] w-full flex-col rounded-t-xl border-t border-line bg-panel pb-safe shadow-drawer outline-none transition-transform [transform:translateY(var(--drawer-swipe-movement-y))] data-starting-style:[transform:translateY(100%)] data-ending-style:[transform:translateY(100%)] ${EASE}`}>
            <i className="mx-auto mt-2 mb-1 block h-1 w-9 flex-none rounded-full bg-line-strong" />
            <Drawer.Title className="sr-only">{label}</Drawer.Title>
            {children}
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

/** The list of a phone: it comes in from the left under the header, over what it was opened from, also under a finger that goes to the right. It stays as it was left. */
export function Side({ label, open, width, onClose, children }: { label: string; open: boolean; width: string; onClose: () => void; children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null), shade = useRef<HTMLDivElement>(null), parts = () => ({ list: list.current, shade: shade.current });
  /** A finger draws it out, and it stands in no address yet. */
  const [drawn, setDrawn] = useState(false);
  useLayoutEffect(() => {
    if (!open) return drawsOut(parts, () => setDrawn(true), (stays) => {
      letGo(parts(), stays ? "out" : "back");
      if (stays) go(`${HOME}/`); else setDrawn(false);
    });
    // a finger may have left it at its side before it was ever shown
    letGo(parts(), "out");
    setDrawn(false);
  }, [open]);
  return (
    <Drawer.Root swipeDirection="left" open={open || drawn} onOpenChange={(now, how) => {
      if (now) return;
      // Android's back is told to the list, also where a menu lies over it
      if (how.reason === "close-watcher" && closeLast()) return how.cancel();
      setDrawn(false);
      onClose();
    }} onOpenChangeComplete={(now) => { if (!now) letGo(parts(), "gone"); }}>
      <Drawer.Portal keepMounted>
        <Drawer.Backdrop ref={shade} className={`fixed inset-0 ${UNDER} bg-scrim opacity-[calc(1-var(--drawer-swipe-progress))] transition-opacity data-starting-style:opacity-0 data-ending-style:opacity-0 ${EASE}`} />
        <Drawer.Viewport className={`fixed inset-0 ${UNDER} flex`}>
          {/* opened by the key of the search, it has its field already */}
          <Drawer.Popup ref={list} initialFocus={() => document.querySelector<HTMLElement>(".list input[data-sought]") ?? document.querySelector<HTMLElement>(".list") ?? true} className={`h-full ${width} shadow-drawer outline-none transition-transform [transform:translateX(var(--drawer-swipe-movement-x))] data-starting-style:[transform:translateX(-100%)] data-ending-style:[transform:translateX(-100%)] ${EASE}`}>
            <Drawer.Title className="sr-only">{label}</Drawer.Title>
            {children}
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

/** The menu of `More` on a phone; without a button that of a row a finger rested on. */
export function PhoneMenu({ label, head, button, onClose, onClickCapture, choices, row, inside, tapped = false }: { label: string; head: ReactNode; choices: readonly Choice[]; row: string; inside: (choice: Choice) => ReactNode } & ({ tapped: boolean; button: ReactElement; onClose?: never; onClickCapture?: never } | { onClose: () => void; onClickCapture: (event: MouseEvent) => void; button?: never; tapped?: never })) {
  return (
    <Sheet label={label} {...button ? { trigger: button, tapped } : { open: true, onClose, focus: () => null }}>
      <div onClickCapture={onClickCapture} className="min-h-0 overflow-y-auto overscroll-contain px-3 pb-5">
        {head && <p className="truncate px-2 pt-2 pb-2.5 font-mono text-xs">{head}</p>}
        {partsOf(choices).map((those, at) => <div key={at} {...those[0].part && { role: "group", "aria-label": those[0].part }} className={at > 0 ? "mt-1 border-t border-hair" : ""}>
          {those[0].part && <p aria-hidden className="px-2 pt-2 text-xs text-dim">{those[0].part}</p>}
          {those.map((choice, index) => {
            const key = `${index} ${choice.label}`, look = { disabled: choice.off, className: `${row} min-h-12 gap-3 disabled:opacity-50`, children: inside(choice), onClick: choice.act };
            // what leads to others to choose from leaves it open
            return choice.into ? <button key={key} type="button" {...look} /> : <Drawer.Close key={key} {...look} {...choice.uses} {...choice.href && { nativeButton: false, render: <a href={choice.href} data-replace={choice.replace} /> }} />;
          })}
        </div>)}
        <Drawer.Close className="mt-2 min-h-11 w-full rounded-md border border-line-strong bg-box font-medium text-strong">{t.cancel}</Drawer.Close>
      </div>
    </Sheet>
  );
}
