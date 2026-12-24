import { Drawer } from "@base-ui/react/drawer";
import type { MouseEvent, ReactElement, ReactNode } from "react";
import { type Choice, partsOf } from "./more.tsx";
import { UNDER } from "./parts.tsx";
import { t } from "./words.ts";

const EASE = "duration-200 ease-[cubic-bezier(.32,.72,0,1)] data-swiping:duration-0";

/** A panel that comes in over the page from below. It goes with a swipe, a tap beside it, Escape. */
export function Sheet({ label, trigger, tapped, open, onClose, focus, children }: { label: string; children: ReactNode } & ({ trigger: ReactElement; tapped: boolean; open?: never; onClose?: never; focus?: never } | { trigger?: never; tapped?: never; open: true; onClose: () => void; focus: () => HTMLElement | null })) {
  return (
    <Drawer.Root swipeDirection="down" {...open ? { open, onOpenChange: (now: boolean) => { if (!now) onClose(); } } : { defaultOpen: tapped }}>
      {trigger && <Drawer.Trigger render={trigger} />}
      <Drawer.Portal>
        <Drawer.Backdrop className={`fixed inset-0 bg-scrim opacity-[calc(1-var(--drawer-swipe-progress))] transition-opacity data-starting-style:opacity-0 data-ending-style:opacity-0 ${EASE}`} />
        <Drawer.Viewport className="fixed inset-0 flex items-end">
          <Drawer.Popup {...focus && { initialFocus: () => focus() ?? true }} className={`flex max-h-[calc(100%-1.5rem)] w-full flex-col rounded-t-xl border-t border-line bg-panel pb-safe shadow-drawer outline-none transition-transform [transform:translateY(var(--drawer-swipe-movement-y))] data-starting-style:[transform:translateY(100%)] data-ending-style:[transform:translateY(100%)] ${EASE}`}>
            <i className="mx-auto mt-2 mb-1 block h-1 w-9 flex-none rounded-full bg-line-strong" />
            <Drawer.Title className="sr-only">{label}</Drawer.Title>
            {children}
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

/** The list of a phone: it comes in from the left under the header, over what it was opened from. It stays as it was left. */
export function Side({ label, open, onClose, children }: { label: string; open: boolean; onClose: () => void; children: ReactNode }) {
  return (
    <Drawer.Root swipeDirection="left" open={open} onOpenChange={(now) => { if (!now) onClose(); }}>
      <Drawer.Portal keepMounted>
        <Drawer.Backdrop className={`fixed inset-0 ${UNDER} bg-scrim opacity-[calc(1-var(--drawer-swipe-progress))] transition-opacity data-starting-style:opacity-0 data-ending-style:opacity-0 ${EASE}`} />
        <Drawer.Viewport className={`fixed inset-0 ${UNDER} flex`}>
          {/* opened by the key of the search, it has its field already */}
          <Drawer.Popup initialFocus={() => document.querySelector<HTMLElement>(".list input[data-sought]") ?? document.querySelector<HTMLElement>(".list") ?? true} className={`h-full w-75 max-w-[85vw] shadow-drawer outline-none transition-transform [transform:translateX(var(--drawer-swipe-movement-x))] data-starting-style:[transform:translateX(-100%)] data-ending-style:[transform:translateX(-100%)] ${EASE}`}>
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
          {those[0].part !== undefined && <p aria-hidden className="px-2 pt-2 text-xs text-dim">{those[0].part}</p>}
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
