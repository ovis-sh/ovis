import { Check } from "lucide-react";
import type { ReactNode } from "react";
import type { Choice } from "./more.tsx";
import { t } from "./words.ts";

/** The entries of each part of a menu; its first one has the name. */
export const partsOf = (choices: readonly Choice[]): (readonly [Choice, ...Choice[]])[] => choices.reduce<[Choice, ...Choice[]][]>((parts, choice) => {
  const last = parts.at(-1);
  if (!last || choice.part !== undefined) parts.push([choice]); else last.push(choice);
  return parts;
}, []);

export const row = "flex w-full items-center rounded-md px-2 text-left text-text outline-none";
export const inside = ({ icon: Icon, label, hint, sign, on, keys, ends }: Choice): ReactNode => <><Icon size={18} className={`flex-none wide:size-4 ${ends ? "text-blocked wide:text-dim" : "text-dim"}`} /><span className={`min-w-0 flex-1 truncate ${ends ? "text-blocked" : ""}`}>{label}</span>{sign}{hint && <small className="ml-3 max-w-1/2 flex-none truncate text-xs text-dim">{hint}</small>}{keys && <kbd className="ml-4 font-sans text-xs text-dim max-wide:hidden">{keys}</kbd>}{on !== undefined && <span className="ml-1 grid w-4 flex-none place-items-center">{on && <Check size={14} className="text-accent" role="img" aria-label={t.chosen} />}</span>}</>;
