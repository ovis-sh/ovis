import { Popover } from "@base-ui/react/popover";
import { PreviewCard } from "@base-ui/react/preview-card";
import { ExternalLink } from "lucide-react";
import { type ReactElement, type ReactNode, useRef, useState } from "react";
import { handy, useBack } from "./back.ts";
import { ICONS, type Pulls, reposOf, TINTS } from "./pull.tsx";
import { t } from "./words.ts";

/** A pointer rests as long on the mark as in today's Ovis before they show, and may be away as long. */
const RESTS = { delay: 160, closeDelay: 180 };
/** Eight of them, and the others are scrolled to. */
const LOOK = "scrolls max-h-[min(var(--available-height),26rem)] w-80 max-w-[calc(100vw-1rem)] rounded-lg border border-hair-strong bg-pop py-2 pl-2 shadow-menu outline-none";

/** Each with its title and how it stands, and as a link to GitHub. */
function Entries({ pulls }: { pulls: Pulls }) {
  const repo = reposOf(pulls);
  return <ul className="flex flex-col gap-1 text-xs/4">{pulls.map(({ number, url, title, state }) => {
    const Icon = ICONS[state];
    return <li key={url}><a href={url} target="_blank" rel="noreferrer" className="flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-hover">
      <Icon size={14} aria-hidden className={`mt-px flex-none ${TINTS[state]}`} />
      <span className="min-w-0 flex-1"><span className="line-clamp-2 font-medium text-strong"><span className="font-mono text-dim tabular-nums">#{number}</span> {title}</span><span className="mt-0.5 block truncate text-dim">{[repo(url), t.pullState[state]].filter(Boolean).join(" · ")}</span></span>
      <ExternalLink size={12} aria-hidden className="mt-0.5 flex-none text-faint" />
    </a></li>;
  })}</ul>;
}

/**
 * What a mark shows that is pressed for something else, itself a link or in one: Base UI's preview of a link, which the
 * keyboard gets too where it goes to that link. A press is the link's own, and what it opens is not covered.
 */
export function PullCard({ pulls, side, mark }: { pulls: Pulls; side: "right" | "top"; mark: ReactElement }) {
  const card = useRef<PreviewCard.Root.Actions>(null);
  return <PreviewCard.Root actionsRef={card}>
    <PreviewCard.Trigger {...RESTS} render={mark} onPointerDown={() => card.current?.close()} />
    <PreviewCard.Portal><PreviewCard.Positioner side={side} align="start" sideOffset={8}>
      <PreviewCard.Popup className={LOOK}><Entries pulls={pulls} /></PreviewCard.Popup>
    </PreviewCard.Positioner></PreviewCard.Portal>
  </PreviewCard.Root>;
}

/** The mark of several where it is a button of its own: resting on it shows them too, and a press or a key opens them to stay. */
export function PullList({ pulls, label, look, tapped, children }: { pulls: Pulls; label: string; look: string; tapped: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(tapped), stays = useRef(tapped);
  useBack(() => setOpen(false), open && handy());
  return <Popover.Root open={open} onOpenChange={(opens, by) => {
    // Base UI closes them on a press that comes half a second after the pointer, and knows of none from before it was here
    const rests = by.reason === "trigger-hover", keeps = !opens && (stays.current ? rests : by.reason === "trigger-press");
    stays.current = keeps || opens && !rests;
    if (keeps) by.cancel(); else setOpen(opens);
  }}>
    <Popover.Trigger openOnHover {...RESTS} className={look} aria-label={label}>{children}</Popover.Trigger>
    <Popover.Portal><Popover.Positioner side="top" align="start" sideOffset={8}>
      <Popover.Popup aria-label={label} className={LOOK}><Entries pulls={pulls} /></Popover.Popup>
    </Popover.Positioner></Popover.Portal>
  </Popover.Root>;
}
