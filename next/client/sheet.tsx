import { Drawer } from "@base-ui/react/drawer";
import type { ReactNode } from "react";
import { UNDER } from "./parts.tsx";

const EASE = "duration-300 ease-[cubic-bezier(.32,.72,0,1)] data-swiping:duration-0";

/** The list of a phone: it comes in from the left under the header, over what it was opened from. It stays as it was left. */
export function Side({ label, open, onClose, children }: { label: string; open: boolean; onClose: () => void; children: ReactNode }) {
  return (
    <Drawer.Root swipeDirection="left" open={open} onOpenChange={(now) => { if (!now) onClose(); }}>
      <Drawer.Portal keepMounted>
        <Drawer.Backdrop className={`fixed inset-0 ${UNDER} bg-scrim opacity-[calc(1-var(--drawer-swipe-progress))] transition-opacity data-starting-style:opacity-0 data-ending-style:opacity-0 ${EASE}`} />
        <Drawer.Viewport className={`fixed inset-0 ${UNDER} flex`}>
          <Drawer.Popup className={`h-full w-75 max-w-[85vw] shadow-drawer outline-none transition-transform [transform:translateX(var(--drawer-swipe-movement-x))] data-starting-style:[transform:translateX(-100%)] data-ending-style:[transform:translateX(-100%)] ${EASE}`}>
            <Drawer.Title className="sr-only">{label}</Drawer.Title>
            {children}
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
