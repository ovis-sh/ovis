import { Bell, BellRing, ChevronDown, ChevronRight, Folder, FolderOpen, GitBranch, Monitor, Search, Settings } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Limit, Pane, Status, Workspace } from "../../protocol/v1.ts";
import { alertsOn, canAlert, turnOff, turnOn } from "../alerts.ts";
import { Edge, useSize } from "../edge.tsx";
import { go } from "../go.ts";
import { useKey } from "../keys.ts";
import type { ScreenProps } from "../main.tsx";
import { isTrouble, type Sent } from "../outbox.ts";
import { Mark, StatusSign, TOOL, useNarrow, useNow } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { linkTo, panesOf, pcOf, workspacesOf } from "../pcs.ts";
import { PullMark } from "../pull.tsx";
import { isRead } from "../read.ts";
import { remember } from "../remember.ts";
import { saved } from "../settings.ts";
import { age, clock, t } from "../words.ts";
import { type Branch, branchNote, nameOf, treeOf, viewed } from "../workspaces.ts";

/** A pane where it stands. */
interface Place { pc: PcView; workspace: Workspace; pane: Pane }

/** A row of the list, and one that only heads others. */
const ROW = "flex min-h-7 w-full items-center gap-2 rounded-md pr-2 text-left touch:min-h-11";
const HEAD = `${ROW} pl-2 text-xs font-semibold text-dim`;
/** A row that opens something, and is lit while that is open. */
const OPENS = `${ROW} text-dim hover:bg-row-hover aria-[current]:bg-row aria-[current]:font-semibold aria-[current]:text-strong`;
/** The lines from a folder to its worktrees: one down along the rows, one across to each. */
const TREE = "relative before:absolute before:top-0 before:bottom-0 before:left-4.25 before:w-px before:bg-hair-strong last:before:bottom-1/2 after:absolute after:top-1/2 after:left-4.25 after:h-px after:w-3 after:bg-hair-strong";

/** The place of the scroll bar is kept free, so that no row grows narrower when it comes. */
const SCROLLS = "overflow-y-auto overscroll-contain [scrollbar-gutter:stable] [scrollbar-width:thin]";

/** The folders and their worktrees in the order each PC has them, and below them every agent. `chosen` is the pane shown beside it. */
export function List({ pcs, outbox, read, chosen, covered }: ScreenProps & { chosen?: string | undefined }) {
  const now = useNow();
  const sent = useSyncExternalStore(outbox.subscribe, outbox.items);
  const seen = useSyncExternalStore(read.subscribe, read.panes);
  /** What is looked for; null while nobody looks for anything. */
  const [wanted, setWanted] = useState<string | null>(null);
  const [isOpen, fold] = useFolds();
  const narrow = useNarrow();
  /** How high the folders are above the agents, once somebody moved the edge between them. */
  const [height, resize] = useSize("ovis:next-folders-height", "ovis:sidebar-split");
  const many = pcs.length > 1;
  const field = useRef<HTMLInputElement>(null);
  // a phone's list has to come first
  useKey("search", () => { if (narrow) go("/next/"); setWanted(wanted ?? ""); field.current?.select(); });
  const searching = wanted !== null, away = narrow && !covered;
  useEffect(() => { if (searching && !away) field.current?.focus(); }, [searching, away]);

  const word = wanted?.trim().toLowerCase() ?? "";
  const branchesOf = (pc: PcView): Branch[] => treeOf(workspacesOf(pc).filter((workspace) => panesOf(pc, workspace).length > 0));
  /** A folder that is found by its own name or branch brings its worktrees along, and their agents. */
  const along = new Set(word ? pcs.flatMap(branchesOf).filter(({ workspace }) => [workspace.name, workspace.branch, pullOf(workspace)].some((text) => text?.toLowerCase().includes(word))).flatMap(({ under }) => under) : []);
  const fits = ({ pc, workspace, pane }: Place): boolean => !word || along.has(workspace) || [pane.title, pane.agent?.name, workspace.name, workspace.branch, pullOf(workspace), pcOf(pc)?.name].some((text) => text?.toLowerCase().includes(word));
  const placesOf = (pc: PcView, workspace: Workspace): Place[] => panesOf(pc, workspace).map((pane) => ({ pc, workspace, pane })).filter(fits);
  const places = pcs.flatMap((pc) => workspacesOf(pc).flatMap((workspace) => placesOf(pc, workspace)));
  /** Finished and looked at on this device is as good as at rest. */
  const statusOf = ({ pc, pane }: Place): Status => isRead(seen, `${pc.address}|${pane.id}`, pane) ? "idle" : pane.status;
  const limits = pcs.flatMap(({ entities }) => [...entities.values()].filter((entity): entity is Limit => entity.kind === "limit"));
  const everyone = places.filter(({ pane }) => pane.agent), asking = everyone.filter((place) => statusOf(place) === "blocked");
  const atRest = (place: Place): boolean => statusOf(place) === "idle" && !place.pane.failed;
  // what is looked for shows also where it was folded away
  const agents = word !== "" || isOpen("agents", !narrow), rest = word !== "" || isOpen("ready", false);
  const isShown = (place: Place): boolean => rest || chosen === keyOf(place);
  /** The agents above and below the fold as they stood when the pointer or a finger came: no row moves away under it. */
  const [held, setHeld] = useState<{ busy: readonly string[]; ready: readonly string[] } | null>(null);
  const stood = (held?.busy ?? []).flatMap((key) => everyone.find((place) => keyOf(place) === key) ?? []);
  const stays = everyone.filter((place) => isShown(place) && held?.ready.includes(keyOf(place)));
  // who asks comes first, and the others in the order of the folders
  const busy = [...stood, ...[...asking, ...everyone.filter((place) => !asking.includes(place) && !atRest(place))].filter((place) => !stood.includes(place) && !stays.includes(place))];
  const ready = everyone.filter((place) => !busy.includes(place));
  const letting = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hold = (): void => { clearTimeout(letting.current); setHeld({ busy: busy.map(keyOf), ready: ready.map(keyOf) }); };
  /** A finger often comes back at once, so its rows wait a moment longer. */
  const letGo = (ms: number): void => { clearTimeout(letting.current); letting.current = setTimeout(() => setHeld(null), ms); };
  const agent = (place: Place) => <li key={keyOf(place)}><a href={linkTo(place.pc, place.pane.id)} aria-current={chosen === keyOf(place) ? "page" : undefined} className={`${OPENS} pl-2`}>
    <Mark agent={place.pane.agent} tint="text-text" /><span className="flex min-w-0 flex-1 items-baseline gap-2"><span className="title truncate">{place.pane.title}</span><small className="min-w-12 flex-1 truncate text-xs font-normal text-dim touch:sr-only">{nameOf(place.workspace)}</small></span>
    {place.pane.since !== undefined && statusOf(place) !== "unknown" && <small className="flex-none text-xs font-normal tabular-nums">{age(now - place.pane.since)}</small>}<State place={place} status={statusOf(place)} sent={sent} />
  </a></li>;

  // where one was last in a workspace, else what stands in front there
  const last = [...chosen === undefined ? [] : [chosen], ...viewed()];
  /** The row of a workspace. `folded` are the ones under it that are not shown: it speaks for them too. */
  const row = (pc: PcView, workspace: Workspace, folded: readonly Workspace[], place: "top" | "head" | "under"): ReactNode => {
    const own = panesOf(pc, workspace).map((pane): Place => ({ pc, workspace, pane })), keys = own.map(keyOf), before = last.find((key) => keys.includes(key));
    const opens = own.find((each) => keyOf(each) === before) ?? own.find(({ pane }) => pane.id === workspace.front) ?? own[0]!;
    const hidden = folded.flatMap((other) => panesOf(pc, other).map((pane): Place => ({ pc, workspace: other, pane })));
    const urgency = (each: Place): number => {
      const status = statusOf(each);
      // work that ended beside it does not hide that what it opens still works
      if (status === "done" && !each.pane.failed && each.workspace === workspace && statusOf(opens) === "working") return 5;
      return troubleIn(sent, each) ? 0 : status === "blocked" ? 1 : each.pane.failed ? 2 : status === "done" ? 3 : status === "working" ? 4 : openIn(sent, each) ? 6 : 7;
    };
    const first = [...own, ...hidden].filter(({ pane }) => pane.agent).sort((a, b) => urgency(a) - urgency(b))[0];
    const note = branchNote(workspace);
    return <a href={linkTo(pc, opens.pane.id)} title={[workspace.folder, workspace.branch].filter(Boolean).join(" · ") || undefined} aria-current={chosen !== undefined && keys.includes(chosen) ? "page" : undefined} className={`peer group ${OPENS} ${{ top: "pl-2", head: "pl-8.5", under: "relative pl-10.5" }[place]}`}>
      {place === "top" ? <Folder size={18} className="flex-none touch:text-text" /> : place === "under" && (opens.pane.agent ? <Mark agent={opens.pane.agent} tint="text-text" /> : <GitBranch size={18} className="flex-none touch:text-text" />)}
      <span className="flex min-w-0 flex-1 items-baseline gap-2"><span className="title truncate">{nameOf(workspace)}</span>
        {note && <small className="invisible min-w-0 shrink-[9999] truncate text-xs font-normal text-dim group-hover:visible group-focus-visible:visible touch:visible">{note}</small>}
        {folded.length > 0 && <small className="flex-none text-xs font-normal tabular-nums">+{folded.length}</small>}</span>
      {workspace.pull && <PullMark pull={workspace.pull} />}
      {first && <State place={first} status={statusOf(first)} sent={sent} />}
    </a>;
  };
  /** What there is to show of a folder: all of it, or what fits what is looked for, below its folder. */
  const shownOf = (pc: PcView, { workspace, under }: Branch): Branch[] => {
    const fit = (other: Workspace): boolean => placesOf(pc, other).length > 0, left = under.filter(fit);
    return left.length > 0 || fit(workspace) ? [{ workspace, under: left }] : [];
  };
  const trees = pcs.map((pc) => ({ pc, branches: branchesOf(pc).flatMap((branch) => shownOf(pc, branch)) }));

  if (pcs[0]!.connection === "signed_out") return <section className="list h-full bg-chrome p-8">{t.signIn} <a className="text-accent" href="/">{t.openOvis}</a></section>;
  return (
    <section className="list flex h-full min-h-0 flex-col border-hair bg-chrome max-wide:border-r" aria-label={t.workspaces}>
      <div className={`min-h-0 flex-1 px-safe-3 py-2 ${SCROLLS}`} style={height && agents ? { flex: `0 1 ${height}px` } : undefined}>
        {trees.every(({ branches }) => branches.length === 0) && pcs.some(({ seen }) => seen !== null) && <p className="p-2 text-sm text-dim">{word ? t.nothingFound : t.nothingOpen}</p>}
        {trees.map(({ pc, branches }) => {
          const shut = many && !word && !isOpen(`pc:${pc.address}`);
          return branches.length > 0 && <section key={pc.address} className="pc mb-2">
            {many && <h2><Fold open={!shut} onClick={() => fold(`pc:${pc.address}`)}><Monitor size={14} className="flex-none" /><span className="truncate">{pcOf(pc)?.name}</span>
              {!isOn(pc) && pc.seen !== null && <small className="ml-auto truncate font-normal">{t.lastSeen(clock(pc.seen))}</small>}</Fold></h2>}
            {!shut && <ul className={isOn(pc) ? "" : "opacity-60"}>{branches.map(({ workspace, under }) => {
              const key = `${pc.address}|${workspace.id}`, open = word !== "" || isOpen(key);
              // the one that is open beside the list stays in sight
              const shown = under.filter((other) => open || other.panes.some((pane) => chosen === `${pc.address}|${pane}`));
              return <li key={workspace.id} className="workspace">
                <div className="relative">
                  {row(pc, workspace, under.filter((other) => !shown.includes(other)), under.length > 0 ? "head" : "top")}
                  {/* as wide as a finger needs, over the edge of the list, with the folder where the other rows have theirs */}
                  {under.length > 0 && <button type="button" className="absolute inset-y-0 left-0 grid w-8.5 place-items-center rounded-md text-dim hover:bg-hover peer-aria-[current]:text-strong touch:-left-2.5 touch:text-text touch:w-11 touch:pl-2.5" aria-label={t.worktreesOf(nameOf(workspace))} aria-expanded={open} onClick={() => fold(key)}>{open ? <FolderOpen size={18} /> : <Folder size={18} />}</button>}
                </div>
                {shown.length > 0 && <ul>{shown.map((other) => <li key={other.id} className={TREE}>{row(pc, other, [], "under")}</li>)}</ul>}
              </li>;
            })}</ul>}
          </section>;
        })}
      </div>
      {everyone.length > 0 && <Edge way="down" label={t.agentsHeight} size={height} least={90} most={(room) => room - 90} resize={resize} onMove={() => { if (!isOpen("agents", !narrow)) fold("agents"); }}
        className="relative mx-3 h-6 flex-none cursor-row-resize touch:h-11 outline-none before:absolute before:inset-x-0 before:top-1/2 before:h-px before:bg-line hover:before:bg-line-strong focus-visible:before:bg-accent active:before:bg-accent touch:after:absolute touch:after:top-1/2 touch:after:left-1/2 touch:after:h-1 touch:after:w-8 touch:after:-translate-1/2 touch:after:rounded-full touch:after:bg-line-strong" />}
      {everyone.length > 0 && <section className={`agents px-safe-3 pt-2 ${SCROLLS} ${height && agents ? "min-h-22.5 flex-1" : "max-h-2/5 flex-none"}`} onPointerEnter={hold} onPointerLeave={({ pointerType }) => { if (pointerType !== "touch") letGo(0); }} onTouchEnd={() => letGo(1_000)} onTouchCancel={() => letGo(1_000)}>
        {/* folded, it still says at once that somebody asks, whose row may be far down the list */}
        <h2><Fold open={agents} onClick={() => fold("agents")}>{t.agents}{!agents && asking.length > 0 && <b className="ml-auto min-w-4 rounded-full bg-blocked px-1 text-center text-xs/4 font-semibold text-bg" role="img" aria-label={t.needYou(asking.length)}>{asking.length}</b>}</Fold></h2>
        {agents && <ul>{busy.map(agent)}</ul>}
        {agents && ready.length > 0 && <div className="pt-2"><Fold open={rest} onClick={() => fold("ready")}>{t.ready(ready.length)}</Fold></div>}
        {agents && <ul>{ready.filter(isShown).map(agent)}</ul>}
      </section>}
      <footer className="flex-none px-safe-3 pb-safe">
        <div className="relative flex h-12.5 items-center gap-1 touch:h-15">
          <a className={`${TOOL} text-dim`} href="/" aria-label={t.settings} title={t.settings}><Settings size={18} /></a>
          <button type="button" className={`${TOOL} text-dim aria-pressed:text-accent`} aria-label={t.search} title={t.search} aria-pressed={wanted !== null} onClick={() => setWanted(wanted === null ? "" : null)}><Search size={18} /></button>
          <AlertSwitch />
          {wanted !== null ? <input ref={field} autoFocus type="search" className="h-8.5 min-w-0 flex-1 rounded-md border border-line-strong bg-input px-3 text-text outline-none focus:border-accent touch:h-10 touch:text-lg" value={wanted} placeholder={t.search} aria-label={t.search} onChange={(event) => setWanted(event.target.value)}
            onKeyDown={({ key, nativeEvent }) => {
              if (nativeEvent.isComposing || nativeEvent.keyCode === 229) return;
              const found = everyone[0] ?? places[0], opens = key === "Enter" && word !== "" && found;
              if (opens) go(linkTo(found.pc, found.pane.id));
              if (opens || key === "Escape") setWanted(null);
            }} />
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
  <button type="button" className={`${HEAD} hover:bg-row-hover`} aria-expanded={open} onClick={onClick}>{open ? <ChevronDown size={16} className="mx-px flex-none" /> : <ChevronRight size={16} className="mx-px flex-none" />}{children}</button>
);

const FOLDS = "ovis:next-folds";
/** What somebody folded or unfolded, on this device: the names of all that are not as they usually are. */
function useFolds(): [isOpen: (key: string, usual?: boolean) => boolean, fold: (key: string) => void] {
  const [turned, setTurned] = useState<readonly string[]>(() => { const kept = saved(FOLDS); return Array.isArray(kept) ? kept : []; });
  useEffect(() => { remember(FOLDS, JSON.stringify(turned)); }, [turned]);
  return [(key, usual = true) => turned.includes(key) !== usual, (key) => setTurned((now) => now.includes(key) ? now.filter((other) => other !== key) : [...now, key])];
}

const pullOf = ({ pull }: Workspace): string | undefined => pull && `#${pull.number}`;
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

/** The part of an account's allowance that is left, of the window that ends it first. */
function Left({ limit }: { limit: Limit }) {
  // nothing is known yet, or no more
  if (limit.windows.length === 0) return null;
  const left = Math.round(100 * (1 - Math.max(0, ...limit.windows.map(({ used }) => used))));
  return <span className={`flex items-center gap-1 tabular-nums ${left <= 20 ? "text-notice" : ""}`} title={limit.account}><Mark agent={{ id: limit.agent, name: limit.agent }} size={13} />{left}%</span>;
}
