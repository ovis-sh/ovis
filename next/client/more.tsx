import { type ComponentType, type PointerEvent, type ReactNode, useRef, useState } from "react";
import { later } from "./later.ts";
import { TOOL, useNarrow } from "./parts.tsx";
import { screenAt } from "./way.ts";

export const useSheet = later(() => import("./sheet.tsx"));
export const useMenu = later(() => import("./menu.tsx"));

/** One thing a menu does: go somewhere, with `replace` as to another face of the same place, or `act`. */
export interface Choice { icon: ComponentType<{ size?: number; className?: string }>; label: string; hint?: string; /** How it stands, as one small sign. */ sign?: ReactNode; /** Whether it is the one of several that holds now. */ on?: boolean; /** Another part of the menu begins with it, under this name if it has one. */ part?: string; /** It cannot be done now; the hint says why. */ off?: boolean; /** The key that does it too. */ keys?: string | undefined; href?: string; replace?: boolean; act?: () => void; /** What there is to choose from then, in place of these. */ into?: { title: string; choices: readonly Choice[] }; /** It ends something. */ ends?: true; /** What it is counted as. */ uses?: { "data-use": string } | false }

/** A button with a list of things to do: a menu at the button with a mouse, a sheet from below on a phone. */
export const More = (props: MoreProps) => useNarrow() ? <OnPhone {...props} /> : <OnPc {...props} />;

interface MoreProps { label: string; head?: string | undefined; /** None: they are still to come. */ choices: readonly Choice[]; trigger: ReactNode; /** How the button looks, where it is not a tool among others. */ look?: string; /** With which side of the button the menu lines up. */ align?: "start" | "end" | undefined }

/** Whether somebody presses what tells `press` of it. So long it is not drawn anew: a press that ends on another button is none. */
export function usePressed(): [pressed: boolean, press: (event: PointerEvent) => void] {
  const [pressed, setPressed] = useState(false), over = useRef<ReturnType<typeof setTimeout>>(undefined);
  const endIn = (ms: number): void => { clearTimeout(over.current); over.current = setTimeout(() => setPressed(false), ms); };
  return [pressed, ({ button }) => {
    if (button !== 0) return;
    setPressed(true);
    // nothing tells of the end of one over a page within this one, or in a menu of the browser
    endIn(3_000);
    // the click of a finger comes a moment after it has left
    const listens = new AbortController(), end = (): void => { listens.abort(); endIn(500); };
    for (const kind of ["pointerup", "pointercancel"]) addEventListener(kind, end, { signal: listens.signal });
  }];
}

/** The button until its menu is here and there is something in it, which then opens for a tap that came before. */
export function useEarly({ label, trigger, look = TOOL }: MoreProps) {
  const [tappedAt, setTappedAt] = useState<string | null>(null), [pressed, press] = usePressed();
  const here = screenAt(location.href), tapped = tappedAt === here;
  // leaving the screen before a late menu arrives drops that press so nothing pops open on the next one
  if (tappedAt !== null && !tapped) setTappedAt(null);
  return { tapped, held: pressed && !tapped, button: <button type="button" className={look} aria-label={label} title={label}>{trigger}</button>, early: <button type="button" className={look} aria-label={label} title={label} aria-busy={tapped} onPointerDown={press} onClick={() => setTappedAt(here)}>{trigger}</button> };
}

function OnPhone(props: MoreProps) {
  const sheet = useSheet(), { label, head, choices } = props, { tapped, held, button, early } = useEarly(props);
  return sheet && choices.length > 0 && !held ? <sheet.PhoneMenu {...{ label, head, button, choices, tapped }} /> : early;
}

function OnPc(props: MoreProps) {
  const menu = useMenu(), { choices, align } = props, { tapped, held, button, early } = useEarly(props);
  return menu && choices.length > 0 && !held ? <menu.PcMenu {...{ button, choices, tapped, align }} /> : early;
}
