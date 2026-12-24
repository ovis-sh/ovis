import { Popover } from "@base-ui/react/popover";
import { ClipboardList } from "lucide-react";
import type { Runs } from "../protocol/v1.ts";
import { language } from "./words.ts";

const WORDS = {
  en: { plans: "Plan mode", left: (left: number, used: string, window: string) => `Context ${left}% left · ${used} of ${window} tokens` },
  ko: { plans: "계획 모드", left: (left: number, used: string, window: string) => `컨텍스트 ${left}% 남음 · ${window} 토큰 중 ${used}` },
}[language];

const short = (tokens: number): string => tokens < 1_000 ? String(Math.round(tokens)) : tokens < 999_500 ? `${Math.round(tokens / 1_000)}k` : `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
const RADIUS = 6, ROUND = 2 * Math.PI * RADIUS;

/** What stands behind the model: that it only plans, and how full its memory of the conversation is. */
export const Standing = ({ plans, context }: Pick<Runs, "plans" | "context">) => <>
  {plans && <span className="flex-none text-xs text-dim" role="img" aria-label={WORDS.plans} title={WORDS.plans}><ClipboardList size={14} className="wide:hidden" aria-hidden /><span className="hidden wide:inline" aria-hidden>{WORDS.plans}</span></span>}
  {context && <Ring {...context} />}
</>;

/** Drawn without its number, which a press tells. */
function Ring({ used, window }: { used: number; window: number }) {
  const left = Math.max(0, Math.min(100, Math.round((1 - used / window) * 100))), says = WORDS.left(left, short(used), short(window));
  return <Popover.Root>
    <Popover.Trigger className={`relative flex-none rounded-full after:absolute after:-inset-2 touch:after:-inset-x-2.5 touch:after:-inset-y-3.75 ${left <= 20 ? "text-blocked" : left <= 35 ? "text-notice" : "text-dim hover:text-strong"}`} aria-label={says} title={says}
      // a finger leaves the keyboard of the box where it is
      onPointerDown={(event) => { if (event.pointerType === "touch") event.preventDefault(); }}>
      <svg viewBox="0 0 16 16" className="size-3.5" fill="none" strokeWidth={2.5} aria-hidden>
        <circle cx={8} cy={8} r={RADIUS} className="stroke-line-strong" />
        <circle cx={8} cy={8} r={RADIUS} stroke="currentColor" strokeLinecap="round" strokeDasharray={`${ROUND * (100 - left) / 100} ${ROUND}`} transform="rotate(-90 8 8)" />
      </svg>
    </Popover.Trigger>
    <Popover.Portal><Popover.Positioner side="top" align="end" sideOffset={10}>
      <Popover.Popup initialFocus={false} className="max-w-[calc(100vw-1rem)] rounded-md border border-hair-strong bg-pop px-2.5 py-1.5 text-xs text-text tabular-nums shadow-menu outline-none">{says}</Popover.Popup>
    </Popover.Positioner></Popover.Portal>
  </Popover.Root>;
}
