import { CircleHelp, RotateCw } from "lucide-react";
import { useEffect, useState } from "react";
import type { PcView } from "./pc.ts";
import { isOn, troubleAt } from "./pcs.ts";
import { today } from "./way.ts";
import { clock, t } from "./words.ts";

/** One press is one try, however long that takes. */
const HOLD_MS = 5_000;

/** What helps where a PC is not reached, beside the words that say why (troubleOf in pcs.ts). There is nothing to press where it is tried again every few seconds. */
export function Helps({ pc, look = "min-h-7 flex-none px-1 font-medium text-accent touch:min-h-11 touch:px-2", sign }: { pc: PcView; look?: string; /** Only a sign, for want of room. */ sign?: boolean }) {
  const [checks, setChecks] = useState(false);
  useEffect(() => {
    if (!checks) return;
    const timer = setTimeout(() => setChecks(false), HOLD_MS);
    return () => clearTimeout(timer);
  }, [checks]);
  if (pc.connection === "signed_out" || (pc.connection === "lost" && pc.cause === "other")) {
    const words = pc.connection === "signed_out" && pc.id === null ? t.openOvis : t.seeWhy;
    return <a className={`${look} inline-flex items-center`} href={today(pc.address)} aria-label={words} title={sign ? words : undefined}>{sign ? <CircleHelp size={16} /> : words}</a>;
  }
  if (pc.connection !== "lost" || !pc.again) return null;
  const words = checks ? t.checking : t.checkAgain;
  return <button type="button" className={look} aria-disabled={checks} aria-label={words} title={sign ? words : undefined} onClick={() => { if (!checks) { setChecks(true); pc.again!(); } }}>{sign ? <RotateCw size={16} /> : words}</button>;
}

/** Over a chat on a phone, which does not show the list: why what stands there may be old. It takes no room, or the terminal behind the chat would be made smaller, for everybody; a terminal says it itself. */
export function Trouble({ pcs, pc }: { pcs: readonly PcView[]; pc: PcView }) {
  const { why, at } = troubleAt(pcs, pc), says = at.connection !== "connecting" && why !== "";
  return <div className="relative z-10 h-0 flex-none"><div className={`absolute inset-x-0 top-0 flex items-center gap-2 px-safe-3 text-xs/normal text-notice ${says ? "border-b border-hair bg-chrome" : ""}`}>
    <p role="status" className="min-w-0 flex-1 wrap-anywhere">{says && <span className="block py-1.5">{why}{!isOn(at) && pc.seen !== null && ` · ${t.lastSeen(clock(pc.seen))}`}</span>}</p>
    {says && !isOn(at) && <Helps pc={at} />}
  </div></div>;
}
