import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { accountsOf, choice, choose, type Choice, glanceAt, glanceOf, isOver, percentOf, serviceOf, sourcesOf, toneOf, type Window } from "./allowance.ts";
import type { Later } from "./later.ts";
import { Mark, useNow } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { ownOf, pcOf } from "./pcs.ts";
import { settings } from "./settings.ts";
import { use } from "./used.ts";
import { percent, t } from "./words.ts";

const TEXT = { high: "text-blocked", warn: "text-notice", ok: "text-text" }, BAR = { high: "bg-blocked", warn: "bg-notice", ok: "bg-dim" };

/** What is left of the accounts, at the foot of the list: one entry for each service, as many as have room. A press opens all there is to know, once the window for it is here. */
export function Usage({ pcs, useLimits }: { pcs: readonly PcView[]; useLimits: Later<typeof import("./limits.tsx")> }) {
  const now = useNow(30_000), [glance] = useState(glanceAt), [chosen, setChosen] = useState(choice), [open, setOpen] = useState(false), limits = useLimits(false), button = useRef<HTMLButtonElement>(null), waits = open && !limits;
  const services = accountsOf(sourcesOf(pcs, chosen.source), chosen.sort, glance, now);
  const change = (some: Partial<Choice>): void => { choose(some); setChosen({ ...chosen, ...some }); };

  // while its window is on the way a press elsewhere takes this one back, as one beside the window closes it
  useEffect(() => {
    if (!waits) return;
    const beside = ({ target }: PointerEvent): void => { if (!button.current?.contains(target as Node)) setOpen(false); };
    addEventListener("pointerdown", beside, true);
    return () => removeEventListener("pointerdown", beside, true);
  }, [waits]);

  // the ones without room go to a second line, which is not seen
  const [hidden, setHidden] = useState(0), line = useRef<HTMLSpanElement>(null);
  const count = useCallback(() => {
    const strip = line.current, entries = [...strip?.children ?? []] as HTMLElement[], more = strip?.nextElementSibling as HTMLElement | null | undefined;
    // the "+1" takes room that the last one may do with
    const room = !strip ? 0 : more ? more.getBoundingClientRect().right - strip.getBoundingClientRect().left : strip.clientWidth, needed = entries.reduce((width, entry) => width + entry.offsetWidth + 4, -4);
    setHidden(needed <= room ? 0 : entries.filter(({ offsetTop }) => offsetTop > entries[0]!.offsetTop).length);
  }, []);
  // a longer number may leave no room for the last one, and the line stays as wide as it was
  useLayoutEffect(count);
  const strip = useCallback((span: HTMLSpanElement) => {
    line.current = span;
    const watch = new ResizeObserver(count);
    watch.observe(span);
    return () => { line.current = null; watch.disconnect(); };
  }, [count]);

  // a PC that is off cannot take back what it told before they were turned off. One that was chosen has its choice, though it tells of no account
  if (!(pcOf(ownOf(pcs))?.usage ?? settings.usage) || (services.length === 0 && !pcs.some(({ entities }) => [...entities.values()].some(({ kind }) => kind === "limit")))) {
    // its window goes too, and is not back by itself when they are
    if (open) setOpen(false);
    return null;
  }
  const said = services.flatMap(([agent, accounts]) => accounts.map((account) => {
    const window = glanceOf(account, glance), short = account.windows.find((other) => other !== window && !isOver(other, now) && toneOf(other.used) === "high");
    const say = ({ used }: Window): string => t.counted(percent(percentOf(used, chosen.count)), chosen.count);
    return `${serviceOf(agent)} · ${account.account} ${window && !isOver(window, now) ? say(window) : "—"}${short ? ` (${[t.spans[short.span], short.of].filter(Boolean).join(" · ")} ${say(short)})` : ""}`;
  })).join(", ");
  return <><button ref={button} type="button" {...use("usage_open")} aria-label={said ? `${t.usage}: ${said}` : t.usage} title={said || t.usage} aria-haspopup="dialog" aria-expanded={open} aria-busy={waits} onClick={() => { setOpen(!open); useLimits.get().catch(() => {}); }}
    className="usage flex h-7.5 min-w-0 items-center gap-1 overflow-hidden rounded-md px-1 hover:bg-row-hover aria-expanded:bg-hover touch:h-11">
    {services.length === 0 ? <span className="truncate px-1 text-xs text-dim">{t.usage}</span> : <span ref={strip} className="flex h-5.5 min-w-0 flex-wrap justify-end gap-1 overflow-hidden pt-0.5">{services.map(([agent, [first, ...more]]) => {
      const window = glanceOf(first!, glance), over = !window || isOver(window, now), part = over ? 0 : percentOf(window.used, chosen.count), tone = over ? "ok" : toneOf(window.used), old = first!.problem !== null || first!.off;
      return <span key={agent} className={`relative flex h-5 flex-none items-center px-0.75 pb-0.5 ${more.length > 0 ? "gap-1.5" : "gap-0.75"} ${old ? "opacity-55" : ""}`}>
        <span className="relative"><Mark agent={{ id: agent, name: serviceOf(agent) }} size={14} />
          {more.length > 0 && <small className="absolute -top-1 -right-1.25 grid h-3.25 min-w-3.25 place-items-center rounded-full border border-line-strong bg-panel px-0.5 font-mono text-2xs/none font-semibold text-strong tabular-nums">{more.length + 1}</small>}</span>
        <span className={`font-mono text-2xs/none tabular-nums ${over || old ? "text-dim" : TEXT[tone]}`}>{over ? "—" : percent(part)}</span>
        <i className="absolute inset-x-0.75 bottom-0 h-0.5 overflow-hidden rounded-full bg-line-strong"><i className={`block h-full ${old ? BAR.ok : BAR[tone]}`} style={{ width: `${part}%` }} /></i>
      </span>;
    })}</span>}
    {hidden > 0 && <small className="flex-none font-mono text-2xs/none text-dim tabular-nums">+{hidden}</small>}
  </button>{limits && <limits.Limits {...{ pcs, services, chosen, change, now, open, setOpen, button }} />}</>;
}
