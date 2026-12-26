import { Drawer } from "@base-ui/react/drawer";
import { useEffect, useRef } from "react";
import { closeSettings, drawn, opener } from "./go.ts";
import { Held } from "./held.tsx";
import type { ScreenProps } from "./main.tsx";
import { useNarrow } from "./parts.tsx";
import { SettingsView } from "./settings-screen.tsx";
import { EASE, isPulled, useSideFree } from "./sheet.tsx";
import { HOME } from "./way.ts";
import { t } from "./words.ts";
import type { SettingsWords } from "./words/settings/en.ts";

/** What the settings lie in: a dialog over the dimmed page, and on a phone a sheet from below, as in today's Ovis. */
export function SettingsDialog({ open, w, ...props }: ScreenProps & { open: boolean; w: SettingsWords }) {
  const narrow = useNarrow(), popup = useRef<HTMLDivElement>(null), typed = useRef<EventTarget>(null), out = useRef<Event>(null);
  /** On its way out it shows what it did. */
  const last = useRef({ at: props.at, over: "" });
  if (open) last.current = { at: props.at, over: drawn() };
  const { at } = last.current, page = at["page"];
  // a link that led to another page may be gone with the list it stood in
  useEffect(() => { if (open && document.activeElement === document.body) popup.current?.focus(); }, [open, page]);
  useSideFree(open && narrow);
  /** Back on what opened them, but for who went on to something else. Safari leaves the keyboard on the page when a link is pressed. */
  const back = (): HTMLElement | false => drawn() === last.current.over && (opener instanceof HTMLElement && opener.isConnected && opener !== document.body ? opener : document.querySelector<HTMLElement>(`a[href="${HOME}/settings"]`)) || false;
  return (
    <Drawer.Root swipeDirection="down" open={open} onOpenChange={(now) => { if (!now) closeSettings(); }}>
      <Drawer.Portal>
        <Drawer.Backdrop className={`fixed inset-0 bg-scrim opacity-[calc(1-var(--drawer-swipe-progress))] transition-opacity data-starting-style:opacity-0 data-ending-style:opacity-0 ${EASE}`} />
        <Drawer.Viewport className={`fixed inset-x-0 top-0 flex h-[var(--height,100dvh)] justify-center ${narrow ? "items-end" : "items-center px-safe-4 pt-[max(1rem,var(--top))] pb-[max(1rem,env(safe-area-inset-bottom,0px))]"}`}>
          <Drawer.Popup ref={popup} aria-modal="true" aria-label={t.settings} initialFocus={popup} finalFocus={back} onTouchEndCapture={({ currentTarget }) => { if (isPulled(currentTarget)) closeSettings(); }} {...!narrow && { "data-base-ui-swipe-ignore": "" }}
            className={`w-full overflow-hidden bg-panel outline-none [--top:0px] ${narrow ? `h-[min(92%,calc(100%-env(safe-area-inset-top,0px)-.5rem))] rounded-t-xl border-t border-hair-strong pb-safe shadow-drawer transition-transform [transform:translateY(var(--drawer-swipe-movement-y))] data-starting-style:[transform:translateY(100%)] data-ending-style:[transform:translateY(100%)] ${EASE}` : "h-full max-h-200 max-w-256.25 rounded-xl border border-hair-strong shadow-menu"}`}>
            {/* who typed into a field and then presses Escape wants out of that first */}
            <Drawer.Content className="h-full" onInput={({ target }) => { typed.current = target; }} onKeyDownCapture={({ key, target, nativeEvent }) => {
              if (key !== "Escape" || target !== typed.current || nativeEvent.isComposing || !popup.current?.contains(target as Node)) return;
              typed.current = null;
              out.current = nativeEvent;
            }} onKeyDown={(event) => { if (event.nativeEvent === out.current) { event.stopPropagation(); popup.current?.focus(); } }}>
              <Held of={page} as="screen"><SettingsView {...props} at={at} w={w} close={closeSettings} /></Held>
            </Drawer.Content>
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
