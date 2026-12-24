import { Bell, BellRing, ChevronDown, ChevronRight, FolderOpen, Monitor, Search, Settings } from "lucide-react";
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import type { Limit, Pane, Status, Workspace } from "../../protocol/v1.ts";
import { alertsOn, canAlert, turnOff, turnOn } from "../alerts.ts";
import type { ScreenProps } from "../main.tsx";
import { isTrouble, type Sent } from "../outbox.ts";
import { Logo, Mark, StatusSign, TOOL, useNarrow, useNow } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { linkTo, panesOf, pcOf, questionIn, workspacesOf } from "../pcs.ts";
import { isRead } from "../read.ts";
import { remember, saved } from "../settings.ts";
import { ago, clock, t } from "../words.ts";

/** A pane where it stands. */
interface Place { pc: PcView; workspace: Workspace; pane: Pane }

/** A row of the list, and one that only heads others. */
const ROW = "flex min-h-7 w-full items-center gap-2 rounded-md pr-2 text-left touch:min-h-11";
const HEAD = `${ROW} pl-2 text-xs font-semibold text-dim`;
/** The lines from a workspace to what is open in it: one down along the rows, one across to each. */
const TREE = "relative before:absolute before:top-0 before:bottom-0 before:left-4.25 before:w-px before:bg-hair-strong last:before:bottom-1/2 after:absolute after:top-1/2 after:left-4.25 after:h-px after:w-3 after:bg-hair-strong";

/** What waits for a person first, then all workspaces in the order each PC has them. `chosen` is the pane shown beside it. */
export function List({ pcs, outbox, read, chosen }: ScreenProps & { chosen?: string | undefined }) {
  const now = useNow();
  const sent = useSyncExternalStore(outbox.subscribe, outbox.items);
  const seen = useSyncExternalStore(read.subscribe, read.panes);
  /** What is looked for; null while nobody looks for anything. */
  const [wanted, setWanted] = useState<string | null>(null);
  const [isOpen, fold] = useFolds();
  const narrow = useNarrow();
  const many = pcs.length > 1;

  const word = wanted?.trim().toLowerCase() ?? "";
  const fits = ({ pc, workspace, pane }: Place): boolean => !word || [pane.title, pane.agent?.name, workspace.name, pcOf(pc)?.name].some((text) => text?.toLowerCase().includes(word));
  const placesOf = (pc: PcView, workspace: Workspace): Place[] => panesOf(pc, workspace).map((pane) => ({ pc, workspace, pane })).filter(fits);
  const places = pcs.flatMap((pc) => workspacesOf(pc).flatMap((workspace) => placesOf(pc, workspace)));
  /** Finished and looked at on this device is as good as at rest. */
  const statusOf = ({ pc, pane }: Place): Status => isRead(seen, `${pc.address}|${pane.id}`, pane) ? "idle" : pane.status;
  const asked = ({ pc, pane }: Place): number => questionIn(pc, pane.id)?.asked ?? pane.since ?? 0;
  // what an error stopped comes before what is finished; of each kind the one that has waited longest leads and new ones come in after it: nothing moves under a thumb
  const waiting = (["blocked", "done"] as const).flatMap((status) => places.filter((place) => place.pane.agent && statusOf(place) === status).sort((a, b) => Number(b.pane.failed ?? false) - Number(a.pane.failed ?? false) || asked(a) - asked(b)));
  const limits = pcs.flatMap(({ entities }) => [...entities.values()].filter((entity): entity is Limit => entity.kind === "limit"));
  // the ones that wait stand on top already
  const others = places.filter((place) => place.pane.agent && !waiting.includes(place));
  const busy = others.filter((place) => statusOf(place) === "working" || place.pane.failed), ready = others.filter((place) => !busy.includes(place));
  // what is looked for shows also where it was folded away
  const agents = word !== "" || isOpen("agents", !narrow), rest = word !== "" || isOpen("ready", false);
  const agent = (place: Place) => <li key={keyOf(place)}><a href={linkTo(place.pc, place.pane.id)} aria-current={chosen === keyOf(place) ? "page" : undefined} className={`${ROW} pl-2 text-dim hover:bg-row-hover aria-[current]:bg-row aria-[current]:font-semibold aria-[current]:text-strong`}>
    <Mark agent={place.pane.agent} tint="text-text" /><span className="flex min-w-0 flex-1 items-baseline gap-2"><span className="truncate">{place.pane.title}</span><small className="min-w-12 flex-1 truncate text-xs font-normal text-dim">{place.workspace.name}</small></span><State place={place} status={statusOf(place)} sent={sent} />
  </a></li>;

  if (pcs[0]!.connection === "signed_out") return <section className="list h-full bg-chrome p-8">{t.signIn} <a className="text-accent" href="/">{t.openOvis}</a></section>;
  return (
    <section className="list flex h-full min-h-0 flex-col border-r border-hair bg-chrome" aria-label={t.workspaces}>
      {!narrow && <header className="flex h-10.5 flex-none items-center border-b border-hair px-3.5"><Logo height={20} /></header>}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-safe-3 py-2">
        {waiting.length > 0 && <section className="mb-2 border-b border-hair pb-2">
          <h2 className={HEAD}>{t.waitingForYou}</h2>
          <ul className="waiting">{waiting.map((place) => <Waiting key={keyOf(place)} place={place} now={now} status={statusOf(place)} sent={sent} chosen={chosen === keyOf(place)} />)}</ul>
        </section>}
        {places.length === 0 && pcs.some(({ seen }) => seen !== null) && <p className="p-2 text-sm text-dim">{word ? t.nothingFound : t.nothingOpen}</p>}
        {pcs.map((pc) => {
          const groups = workspacesOf(pc).map((workspace) => ({ workspace, places: placesOf(pc, workspace) })).filter(({ places }) => places.length > 0 || !word), shut = many && !word && !isOpen(`pc:${pc.address}`);
          return groups.length > 0 && <section key={pc.address} className="pc mb-2">
            {many && <h2><Fold open={!shut} onClick={() => fold(`pc:${pc.address}`)}><Monitor size={14} className="flex-none" /><span className="truncate">{pcOf(pc)?.name}</span>
              {!isOn(pc) && pc.seen !== null && <small className="ml-auto truncate font-normal">{t.lastSeen(clock(pc.seen))}</small>}</Fold></h2>}
            {!shut && groups.map(({ workspace, places }) => {
              const key = `${pc.address}|${workspace.id}`, open = word !== "" || isOpen(key);
              return <section key={workspace.id} className={`workspace ${isOn(pc) ? "" : "opacity-60"}`}>
                <h3><button type="button" className={`${ROW} pl-2 text-dim hover:bg-row-hover`} aria-expanded={open} onClick={() => fold(key)}>{open ? <FolderOpen size={18} className="flex-none text-text" /> : <ChevronRight size={18} className="flex-none text-text" />}<span className="truncate">{workspace.name}</span></button></h3>
                {open && <ul>{places.map((place) => <li key={place.pane.id} className={TREE}>
                  <a href={linkTo(pc, place.pane.id)} aria-current={chosen === keyOf(place) ? "page" : undefined} className={`${ROW} relative pl-10.5 text-dim hover:bg-row-hover aria-[current]:bg-row aria-[current]:font-semibold aria-[current]:text-strong`}>
                    <Mark agent={place.pane.agent} tint="text-text" /><span className="title min-w-0 flex-1 truncate">{place.pane.title}</span><State place={place} status={statusOf(place)} sent={sent} />
                  </a>
                </li>)}</ul>}
              </section>;
            })}
          </section>;
        })}
      </div>
      {others.length > 0 && <section className="agents max-h-2/5 flex-none overflow-y-auto overscroll-contain px-safe-3 before:mb-2 before:block before:border-t before:border-hair-strong">
        <h2><Fold open={agents} onClick={() => fold("agents")}>{t.agents}</Fold></h2>
        {agents && <ul>{busy.map(agent)}</ul>}
        {agents && ready.length > 0 && <Fold open={rest} onClick={() => fold("ready")}>{t.ready(ready.length)}</Fold>}
        {agents && rest && <ul>{ready.map(agent)}</ul>}
      </section>}
      <footer className="flex-none px-safe-3 pb-safe">
        <div className="relative flex h-12.5 items-center gap-1 touch:h-15">
          <a className={`${TOOL} text-dim`} href="/" aria-label={t.settings} title={t.settings}><Settings size={18} /></a>
          <button type="button" className={`${TOOL} text-dim aria-pressed:text-accent`} aria-label={t.search} title={t.search} aria-pressed={wanted !== null} onClick={() => setWanted(wanted === null ? "" : null)}><Search size={18} /></button>
          <AlertSwitch />
          {wanted !== null ? <input autoFocus type="search" className="h-8.5 min-w-0 flex-1 rounded-md border border-line-strong bg-input px-3 text-text outline-none focus:border-accent touch:h-10 touch:text-lg" value={wanted} placeholder={t.search} aria-label={t.search} onChange={(event) => setWanted(event.target.value)} />
            : <div className="relative flex h-full min-w-0 flex-1 items-center justify-end"><Connections pcs={pcs} />{limits.length > 0 && <p className="flex gap-3 overflow-hidden text-xs whitespace-nowrap text-dim" title={t.left}>{limits.map((limit) => <Left key={limit.id} limit={limit} />)}</p>}</div>}
        </div>
      </footer>
    </section>
  );
}

/** Turns the alerts on or off, on this device. It stands here until the settings have their window. */
function AlertSwitch() {
  const [on, setOn] = useState(alertsOn), [said, setSaid] = useState("");
  useEffect(() => { const timer = setTimeout(() => setSaid(""), 4_000); return () => clearTimeout(timer); }, [said]);
  const turn = async (): Promise<void> => {
    try {
      const now = on ? (await turnOff(), false) : await turnOn();
      setOn(now);
      setSaid(now ? t.alertsOn : on ? t.alertsOff : t.alertsBlocked);
    } catch (error) { console.warn(error); setSaid(t.alertsFailed); }
  };
  return canAlert() && <>
    <button type="button" className={`${TOOL} text-dim aria-pressed:text-accent`} aria-label={t.alerts} title={t.alerts} aria-pressed={on} onClick={() => void turn()}>{on ? <BellRing size={18} /> : <Bell size={18} />}</button>
    <p role="status" className="absolute right-3 z-1 bg-chrome py-2 text-xs text-dim empty:hidden">{said}</p>
  </>;
}

/** A head that folds what stands under it. */
const Fold = ({ open, onClick, children }: { open: boolean; onClick: () => void; children: ReactNode }) => (
  <button type="button" className={`${HEAD} hover:bg-row-hover`} aria-expanded={open} onClick={onClick}>{open ? <ChevronDown size={14} className="flex-none" /> : <ChevronRight size={14} className="flex-none" />}{children}</button>
);

const FOLDS = "ovis:next-folds";
/** What somebody folded or unfolded, on this device: the names of all that are not as they usually are. */
function useFolds(): [isOpen: (key: string, usual?: boolean) => boolean, fold: (key: string) => void] {
  const [turned, setTurned] = useState<readonly string[]>(() => { const kept = saved(FOLDS); return Array.isArray(kept) ? kept : []; });
  useEffect(() => { remember(FOLDS, JSON.stringify(turned)); }, [turned]);
  return [(key, usual = true) => turned.includes(key) !== usual, (key) => setTurned((now) => now.includes(key) ? now.filter((other) => other !== key) : [...now, key])];
}

const keyOf = ({ pc, pane }: Place): string => `${pc.address}|${pane.id}`;
const troubleIn = (sent: readonly Sent[], { pc, pane }: Place): boolean => sent.some((item) => item.address === pc.address && item.pane === pane.id && isTrouble(item));
const openIn = (sent: readonly Sent[], { pc, pane }: Place): boolean => sent.some((item) => item.address === pc.address && item.pane === pane.id && item.state === "waiting");

const isOn = ({ connection, brief }: PcView): boolean => connection === "live" || brief;

/** Why the rows of a PC may not be what it shows now. It stands over what is left of the allowances, where it comes and goes without moving a row. */
function Connections({ pcs }: { pcs: readonly PcView[] }) {
  const said = new Map<string, PcView[]>();
  // two reasons fit: what is gone stands before what may be here in a moment
  const rank = (pc: PcView): number => isOn(pc) ? 1 : pc.connection === "connecting" ? 2 : 0;
  for (const pc of [...pcs].sort((a, b) => rank(a) - rank(b))) {
    const entity = pcOf(pc);
    const why = isOn(pc) ? entity?.problem && t.runtimeSilent(entity.runtime) : pc.connection === "connecting" ? t.connecting : t.noConnection;
    if (why) said.set(why, [...said.get(why) ?? [], pc]);
  }
  // of several PCs each says it at its name
  const last = ([pc, other]: PcView[]): string => !other && !isOn(pc!) && pc!.seen !== null ? ` · ${t.lastSeen(clock(pc!.seen))}` : "";
  return <p className="connections absolute inset-0 flex flex-col justify-center bg-chrome px-1 text-xs/tight text-notice empty:hidden" role="status">{[...said].map(([why, those]) => (
    <span key={why} className="line-clamp-1 only:line-clamp-2">{why}{pcs.length > 1 && <>: <b className="font-medium">{those.map((pc) => pcOf(pc)?.name ?? pc.address).join(", ")}</b></>}{last(those)}</span>
  ))}</p>;
}

function State({ place, status, sent }: { place: Place; status: Status; sent: readonly Sent[] }): ReactNode {
  if (troubleIn(sent, place)) return <small className="flex-none text-xs text-blocked">{t.notHandedOver}</small>;
  if (openIn(sent, place)) return <small className="flex-none text-xs">{t.unsent}</small>;
  // nobody tells the status of a plain terminal
  return place.pane.agent && <span className="grid w-3 flex-none place-items-center"><StatusSign status={status} failed={place.pane.failed} /></span>;
}

/** What waits: a row as the others, with what it is about under its name. */
function Waiting({ place, now, status, sent, chosen }: { place: Place; now: number; status: Status; sent: readonly Sent[]; chosen: boolean }) {
  const { pc, pane } = place;
  const question = questionIn(pc, pane.id);
  const at = question?.asked ?? pane.since;
  const about = question?.about?.trim().split("\n").at(-1);
  return (
    <li><a href={linkTo(pc, pane.id)} aria-current={chosen ? "page" : undefined} className={`${ROW} py-1.5 pl-2 text-text hover:bg-row-hover aria-[current]:bg-row`}>
      <Mark agent={pane.agent} />
      <span className="min-w-0 flex-1 leading-tight">
        <span className="flex items-baseline gap-2"><b className="truncate font-medium">{pane.title}</b>{at !== undefined && <small className="ml-auto flex-none text-xs text-dim">{ago(at, now)}</small>}</span>
        <small className="mt-0.5 block truncate text-xs text-dim">{troubleIn(sent, place) ? <span className="text-blocked">{t.notHandedOver}</span>
          : status === "done" ? pane.said ?? (pane.failed ? t.stopped : t.finished) : about ? <code>{about}</code> : question?.text ?? t.question}</small>
      </span>
      <span className="grid w-3 flex-none place-items-center"><StatusSign status={status} failed={pane.failed} /></span>
    </a></li>
  );
}

/** The part of an account's allowance that is left, of the window that ends it first. */
function Left({ limit }: { limit: Limit }) {
  const left = Math.round(100 * (1 - Math.max(0, ...limit.windows.map(({ used }) => used))));
  return <span className={`flex items-center gap-1 tabular-nums ${left <= 20 ? "text-notice" : ""}`} title={limit.account}><Mark agent={{ id: limit.agent, name: limit.agent }} size={13} />{left}%</span>;
}
