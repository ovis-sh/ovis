import { type ComponentType, type ReactNode, useState } from "react";
import { later } from "./later.ts";
import { TOOL, useNarrow } from "./parts.tsx";

export const useSheet = later(() => import("./sheet.tsx"));
export const useMenu = later(() => import("./menu.tsx"));

/** One thing a menu does: go somewhere, with `replace` as to another face of the same place, or `act`. */
export interface Choice { /** A line stands between it and what is before it. */ apart?: boolean; icon: ComponentType<{ size?: number; className?: string }>; label: string; hint?: string; /** The key that does it too. */ keys?: string | undefined; href?: string; replace?: boolean; act?: () => void; /** What there is to choose from then, in place of these. */ into?: { title: string; choices: readonly Choice[] }; /** It ends something. */ ends?: true; /** What it is counted as. */ uses?: { "data-use": string } | false }

/** A button with a list of things to do: a menu at the button with a mouse, a sheet from below on a phone. */
export const More = (props: MoreProps) => useNarrow() ? <OnPhone {...props} /> : <OnPc {...props} />;

interface MoreProps { label: string; head?: string | undefined; choices: readonly Choice[]; trigger: ReactNode; /** How the button looks, where it is not a tool among others. */ look?: string }

export const row = "relative flex w-full has-[>[data-line]]:mt-2.25 items-center rounded-md px-2 text-left text-text outline-none";
export const inside = ({ apart, icon: Icon, label, hint, keys, ends }: Choice): ReactNode => <>{apart && <i data-line="" className="absolute inset-x-2 -top-1.25 h-px bg-hair" />}<Icon size={18} className={`flex-none wide:size-4 ${ends ? "text-blocked wide:text-dim" : "text-dim"}`} /><span className={`min-w-0 flex-1 truncate ${ends ? "text-blocked" : ""}`}>{label}</span>{hint && <small className="ml-3 max-w-1/2 flex-none truncate text-xs text-dim">{hint}</small>}{keys && <kbd className="ml-4 font-sans text-xs text-dim max-wide:hidden">{keys}</kbd>}</>;

/** The button until its menu is here, which then opens for a tap that came before. */
function useEarly({ label, trigger, look = TOOL }: MoreProps) {
  const [tapped, setTapped] = useState(false);
  return { tapped, button: <button type="button" className={look} aria-label={label}>{trigger}</button>, early: <button type="button" className={look} aria-label={label} aria-busy={tapped} onClick={() => setTapped(true)}>{trigger}</button> };
}

function OnPhone(props: MoreProps) {
  const sheet = useSheet(), { label, head, choices } = props, { tapped, button, early } = useEarly(props);
  return sheet ? <sheet.PhoneMenu {...{ label, head, button, choices, row, inside, tapped }} /> : early;
}

function OnPc(props: MoreProps) {
  const menu = useMenu(), { choices } = props, { tapped, button, early } = useEarly(props);
  return menu ? <menu.PcMenu {...{ button, choices, row, inside, tapped }} /> : early;
}
