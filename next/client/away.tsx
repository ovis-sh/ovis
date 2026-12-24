import { type ReactNode, useEffect, useState } from "react";
import type { PcView } from "./pc.ts";
import { isOn, troubleOf } from "./pcs.ts";
import { today } from "./way.ts";
import { clock, t } from "./words.ts";

/** One press is one try, however long that takes. */
const HOLD_MS = 5_000;
const LINK = "relative font-medium text-accent touch:before:absolute touch:before:-inset-x-1 touch:before:-inset-y-3.5";

/** What helps where a PC is not reached, beside the words that say why (troubleOf in pcs.ts). There is nothing to press where it is tried again every few seconds. */
export function Helps({ pc, look = LINK, children }: { pc: PcView; look?: string; /** In place of its words. */ children?: ReactNode }) {
  const [checks, setChecks] = useState(false);
  useEffect(() => {
    if (!checks) return;
    const timer = setTimeout(() => setChecks(false), HOLD_MS);
    return () => clearTimeout(timer);
  }, [checks]);
  if (pc.connection === "signed_out") return <a className={look} href={today(pc.address)}>{t.signInThere}</a>;
  if (pc.connection !== "lost" || !pc.again) return null;
  const words = checks ? t.checking : t.checkAgain;
  return <button type="button" className={look} aria-disabled={checks} aria-label={words} title={children ? words : undefined} onClick={() => { if (!checks) { setChecks(true); pc.again!(); } }}>{children ?? words}</button>;
}

/** Over a pane on a phone, which does not show the list: why what stands there may be old. */
export function Trouble({ pc }: { pc: PcView }) {
  const why = pc.connection !== "connecting" && troubleOf(pc);
  return why && <p role="status" className="flex-none border-b border-hair bg-chrome px-safe-3 py-1.5 text-xs/normal text-notice wrap-anywhere">{why}{!isOn(pc) && pc.seen !== null && ` · ${t.lastSeen(clock(pc.seen))}`} <Helps pc={pc} /></p>;
}
