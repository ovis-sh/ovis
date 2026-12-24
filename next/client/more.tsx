import type { LucideIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { later } from "./later.ts";
import { TOOL, useNarrow } from "./parts.tsx";

const useSheet = later(() => import("./sheet.tsx"));
const useMenu = later(() => import("./menu.tsx"));

/** One thing a menu does: go somewhere, or `act`. */
export interface Choice { icon: LucideIcon; label: string; hint?: string; /** The key that does it too. */ keys?: string | undefined; href?: string; act?: () => void; /** What it is counted as. */ uses?: { "data-use": string } | false }

/** A button with a list of things to do: a menu at the button with a mouse, a sheet from below on a phone. */
export const More = (props: MoreProps) => useNarrow() ? <OnPhone {...props} /> : <OnPc {...props} />;

interface MoreProps { label: string; head?: string | undefined; choices: readonly Choice[]; trigger: ReactNode }

const row = "flex w-full items-center rounded-md px-2 text-left text-text outline-none";
const inside = ({ icon: Icon, label, hint, keys }: Choice): ReactNode => <><Icon size={18} className="flex-none text-dim wide:size-4" /><span className="flex-1">{label}</span>{hint && <small className="text-xs text-dim">{hint}</small>}{keys && <kbd className="ml-4 font-sans text-xs text-dim max-wide:hidden">{keys}</kbd>}</>;

/** The button until its menu is here, which then opens for a tap that came before. */
function useEarly(label: string, trigger: ReactNode) {
  const [tapped, setTapped] = useState(false);
  return { tapped, early: <button type="button" className={TOOL} aria-label={label} aria-busy={tapped} onClick={() => setTapped(true)}>{trigger}</button> };
}

function OnPhone({ label, head, choices, trigger }: MoreProps) {
  const sheet = useSheet(), button = <button type="button" className={TOOL} aria-label={label}>{trigger}</button>;
  const { tapped, early } = useEarly(label, trigger);
  return sheet ? <sheet.PhoneMenu {...{ label, head, button, choices, row, inside, tapped }} /> : early;
}

function OnPc({ label, choices, trigger }: MoreProps) {
  const menu = useMenu(), button = <button type="button" className={TOOL} aria-label={label}>{trigger}</button>;
  const { tapped, early } = useEarly(label, trigger);
  return menu ? <menu.PcMenu {...{ button, choices, row, inside, tapped }} /> : early;
}
