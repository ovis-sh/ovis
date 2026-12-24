import { Bell, BellRing, ChevronDown, ChevronRight, Folder, FolderOpen, GitBranch, Monitor, Plus, Search } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Pane, Status, Workspace } from "../../protocol/v1.ts";
import { alertsOn, canAlert, turnOff, turnOn } from "../alerts.ts";
import { Edge, useSize } from "../edge.tsx";
import { go } from "../go.ts";
import { useKey } from "../keys.ts";
import { later } from "../later.ts";
import type { ScreenProps } from "../main.tsx";
import { joins } from "../moves.ts";
import { isTrouble, type Sent } from "../outbox.ts";
import { Mark, SettingsLink, StatusSign, TOOL, useNarrow, useNow } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { canBegin, isAway, isOn, linkTo, ownOf, panesOf as panesNow, pcOf, shownOf, tabOf, workspacesOf } from "../pcs.ts";
import { PullMark } from "../pull.tsx";
import { isRead } from "../read.ts";
import { oldName, recall, remember } from "../remember.ts";
import { Restarted } from "../restarted.tsx";
import { lastOpen, saved } from "../settings.ts";
import { Usage } from "../usage.tsx";
import { used } from "../used.ts";
import { fetch, FIRST_HERE, HOME, isOwn, PAGE, today } from "../way.ts";
import { age, clock, t } from "../words.ts";
import { type Branch, branchNote, nameOf, treeOf, viewed } from "../workspaces.ts";

const useNewHere = later(() => import("../new-here.tsx"));
/** Whoever knows the earlier screens is told once that these are new. */
// who has seen no pane in the earlier screens does not know them; a browser that keeps nothing cannot say, and would be told at every load
const KNOWS_EARLIER = recall("ovis:last-viewed-pane") !== null;
if (FIRST_HERE && !KNOWS_EARLIER) remember("ovis:next-told", "1");
const NEW_HERE = FIRST_HERE && KNOWS_EARLIER && recall("ovis:next-told") === null;

/** What a right click and a resting finger have for a row; main.tsx fetches it after the list. */
export const useListMenu = later(() => import("./list-menu.tsx"));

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
export function List({ pcs: all, outbox, read, chosen, covered }: ScreenProps & { chosen?: string | undefined }) {
  const pcs = shownOf(all), own = ownOf(all);
  // nobody knows what an agent does on a PC that is off
  const panesOf = (pc: PcView, workspace: Workspace): Pane[] => panesNow(pc, workspace).map((pane) => isAway(all, pc) ? { ...pane, status: "idle", failed: false, background: false, since: undefined } : pane);
  const now = useNow();
  const sent = useSyncExternalStore(outbox.subscribe, outbox.items);
  const seen = useSyncExternalStore(read.subscribe, read.panes);
  /** What is looked for; null while nobody looks for anything. */
  const [wanted, setWanted] = useState<string | null>(null);
  const [isOpen, fold] = useFolds(), menu = useListMenu(false);
  /** What the menu of a row is known by. A device that may only watch gets none. */
  const menuOf = (kind: "pc" | "workspace" | "agent", pc: PcView, id = ""): string | undefined => isOn(pc) && canBegin(all, pc) ? `${kind}:${pc.address}|${id}` : undefined;
  const narrow = useNarrow();
  /** How high the folders are above the agents, once somebody moved the edge between them. */
  const [height, resize] = useSize("ovis:next-folders-height", "ovis:sidebar-split");
  /** One that stands alone needs no name, but for another one than the PC the page came from. */
  const many = pcs.length > 1 || pcs[0]!.id !== null;
  const field = useRef<HTMLInputElement>(null);
  // a phone's list has to come first
  useKey("search", () => { if (narrow) go(`${HOME}/`); setWanted(wanted ?? ""); field.current?.select(); });
  const searching = wanted !== null, away = narrow && !covered, newHere = useNewHere(NEW_HERE);
  useEffect(() => { if (searching && !away) field.current?.focus(); }, [searching, away]);

  const word = wanted?.trim().toLowerCase() ?? "";
  const branchesOf = (pc: PcView): Branch[] => treeOf(workspacesOf(pc).filter((workspace) => panesOf(pc, workspace).length > 0));
  /** A folder that is found by its own name or branch brings its worktrees along, and their agents. */
  const along = new Set(word ? pcs.flatMap(branchesOf).filter(({ workspace }) => [workspace.name, workspace.branch, ...pullsOf(workspace)].some((text) => text?.toLowerCase().includes(word))).flatMap(({ under }) => under) : []);
  const fits = ({ pc, workspace, pane }: Place): boolean => !word || along.has(workspace) || [pane.title, pane.topic, tabOf(pc, pane)?.name, pane.agent?.name, workspace.name, workspace.branch, ...pullsOf(workspace), pc.name].some((text) => text?.toLowerCase().includes(word));
  const placesOf = (pc: PcView, workspace: Workspace): Place[] => panesOf(pc, workspace).map((pane) => ({ pc, workspace, pane })).filter(fits);
  const places = pcs.flatMap((pc) => workspacesOf(pc).flatMap((workspace) => placesOf(pc, workspace)));
  /** Finished and looked at on this device is as good as at rest. */
  const statusOf = ({ pc, pane }: Place): Status => isRead(seen, `${pc.address}|${pane.id}`, pane) ? "idle" : pane.status;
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
  const agent = (place: Place) => <li key={keyOf(place)} ref={joins}><a href={linkTo(place.pc, place.pane.id)} data-menu={menuOf("agent", place.pc, place.pane.id)} aria-current={chosen === keyOf(place) ? "page" : undefined} className={`${OPENS} pl-2`}>
    <Mark agent={place.pane.agent} tint="text-text" />{/* where the name leaves too little room for what stands behind it, that falls below the line, unseen */}
    <span className="flex h-5 min-w-0 flex-1 flex-wrap items-baseline gap-x-2 overflow-hidden"><span className="title max-w-full truncate leading-5">{place.pane.title}</span><small className="min-w-[4.5em] flex-[1_1_4.5em] truncate text-xs font-normal text-dim touch:sr-only">{[place.pane.topic, nameOf(place.workspace), place.pc.id !== null && place.pc.name].filter((name) => name && name !== place.pane.title).join(" · ")}</small></span>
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
      if (status === "done" && !each.pane.failed && each.workspace === workspace && statusOf(opens) === "working" && !opens.pane.background) return 5;
      return troubleIn(sent, each) ? 0 : status === "blocked" ? 1 : each.pane.failed ? 2 : status === "done" ? 3 : status === "working" ? each.pane.background ? 4.5 : 4 : openIn(sent, each) ? 6 : 7;
    };
    const first = [...own, ...hidden].filter(({ pane }) => pane.agent).sort((a, b) => urgency(a) - urgency(b))[0];
    const note = branchNote(workspace);
    return <a href={linkTo(pc, opens.pane.id)} data-menu={menuOf("workspace", pc, workspace.id)} title={[workspace.folder, workspace.branch].filter(Boolean).join(" · ") || undefined} aria-current={chosen !== undefined && keys.includes(chosen) ? "page" : undefined} className={`peer group ${OPENS} ${{ top: "pl-2", head: "pl-8.5", under: "relative pl-10.5" }[place]}`}>
      {place === "top" ? <Folder size={18} className="flex-none touch:text-text" /> : place === "under" && (opens.pane.agent ? <Mark agent={opens.pane.agent} tint="text-text" /> : <GitBranch size={18} className="flex-none touch:text-text" />)}
      <span className="flex min-w-0 flex-1 items-baseline gap-2"><span className="title truncate">{nameOf(workspace)}</span>
        {note && <small className="invisible min-w-0 shrink-[9999] truncate text-xs font-normal text-dim group-hover:visible group-focus-visible:visible touch:visible">{note}</small>}
        {folded.length > 0 && <small className="flex-none text-xs font-normal tabular-nums">+{folded.length}</small>}</span>
      {workspace.pulls && <PullMark pulls={workspace.pulls} />}
      {first && <State place={first} status={statusOf(first)} sent={sent} />}
    </a>;
  };
  /** What there is to show of a folder: all of it, or what fits what is looked for, below its folder. */
  const fitsOf = (pc: PcView, { workspace, under }: Branch): Branch[] => {
    const fit = (other: Workspace): boolean => placesOf(pc, other).length > 0, left = under.filter(fit);
    return left.length > 0 || fit(workspace) ? [{ workspace, under: left }] : [];
  };
  const trees = pcs.map((pc) => ({ pc, branches: branchesOf(pc).flatMap((branch) => fitsOf(pc, branch)) }));

  if (own.connection === "signed_out") return <section className="list h-full bg-chrome p-8">{t.signIn} <a className="text-accent" href={today()}>{t.openOvis}</a></section>;
  return (
    <section className="list flex h-full min-h-0 flex-col border-hair bg-chrome max-wide:border-r" aria-label={t.workspaces}>
      {narrow && <Restarted pcs={all} />}
      {menu && <menu.ListMenu {...{ pcs: all, fold }} chosen={covered ? undefined : chosen} isOpen={word ? undefined : isOpen} />}
      <div className={`min-h-0 flex-1 px-safe-3 py-2 ${SCROLLS}`} style={height && agents ? { flex: `0 1 ${height}px` } : undefined}>
        {(word || !many) && trees.every(({ branches }) => branches.length === 0) && pcs.some(({ seen }) => seen !== null) && <p className="p-2 text-sm text-dim">{word ? t.nothingFound : t.nothingOpen}</p>}
        {trees.map(({ pc, branches }) => {
          // as it was folded in the old client, until somebody turns it here
          const shut = many && !word && !isOpen(`pc:${pc.address}`, recall(`ovis:pc-collapsed:${PAGE === null ? "" : `${PAGE}:`}${pc.id ?? "local"}`) !== "1");
          return (branches.length > 0 || (many && !word)) && <section key={pc.address} data-away={isOwn(pc.address) ? undefined : ""} className={`pc pb-2 ${many ? "-mx-3 border-hair px-3 not-first:border-t" : ""}`} aria-label={many ? pc.name : undefined}>
            {many && <h2 className="group/pc relative" data-menu={menuOf("pc", pc)}><button type="button" className={`${ROW} pl-2 text-xs group-focus-within/pc:pr-9 group-hover/pc:pr-9 hover:bg-row-hover touch:pr-11 ${chosen?.startsWith(`${pc.address}|`) ? "font-semibold text-strong" : "text-dim"} ${isAway(all, pc) ? "opacity-60" : ""}`} aria-expanded={!shut} onClick={() => fold(`pc:${pc.address}`, shut)}><Monitor size={18} className="flex-none text-dim" /><span className="truncate">{pc.name}</span>
              {(pc.id === null || t.ways[pc.way ?? ""]) && <small className="flex-none text-xs font-normal text-dim">{pc.id === null ? t.host : t.ways[pc.way!]}</small>}
              {pc.connection === "connecting" && isOn(own) && <small className="ml-auto truncate text-xs font-normal">{t.connection.connecting}</small>}</button>
              {isOn(pc) && canBegin(all, pc) && <span className="absolute inset-y-0 right-0 grid items-center opacity-0 group-focus-within/pc:opacity-100 group-hover/pc:opacity-100 touch:-right-2.5 touch:opacity-100"><a className="grid size-7 place-items-center rounded-sm text-dim hover:bg-hover touch:size-11" href={`${HOME}${pc.address}/new`} aria-label={`${t.newWork} · ${pc.name}`} title={t.newWork}><Plus size={18} /></a></span>}</h2>}
            {pc.id !== null && <Whereabouts pc={pc} away={isAway(all, pc)} watch={own.watch} />}
            {!shut && branches.length === 0 && pc.connection === "live" && <p className="pl-8.5 text-xs text-dim">{t.nothingOpen}</p>}
            {!shut && <ul className={isOn(pc) ? "" : "opacity-60"}>{branches.map(({ workspace, under }) => {
              const key = `${pc.address}|${workspace.id}`, open = word !== "" || isOpen(key, recall(`ovis:worktree-group-collapsed:${oldName(pc.address)}:${workspace.repo?.id}`) !== "1");
              // the one that is open beside the list stays in sight
              const shown = under.filter((other) => open || other.panes.some((pane) => chosen === `${pc.address}|${pane}`));
              return <li key={workspace.id} ref={joins} className="workspace">
                <div className="relative">
                  {row(pc, workspace, under.filter((other) => !shown.includes(other)), under.length > 0 ? "head" : "top")}
                  {/* as wide as a finger needs, over the edge of the list, with the folder where the other rows have theirs */}
                  {under.length > 0 && <button type="button" data-menu={menuOf("workspace", pc, workspace.id)} className="absolute inset-y-0 left-0 grid w-8.5 place-items-center rounded-md text-dim hover:bg-hover peer-aria-[current]:text-strong touch:-left-2.5 touch:text-text touch:w-11 touch:pl-2.5" aria-label={t.worktreesOf(nameOf(workspace))} aria-expanded={open} onClick={() => fold(key, !open)}>{open ? <FolderOpen size={18} /> : <Folder size={18} />}</button>}
                </div>
                {shown.length > 0 && <ul>{shown.map((other) => <li key={other.id} ref={joins} className={TREE}>{row(pc, other, [], "under")}</li>)}</ul>}
              </li>;
            })}</ul>}
          </section>;
        })}
        {/* beside the list on a PC it stands on top of it, and of several PCs each has its own, where any can take it */}
        {narrow && !word && isOn(own) && canBegin(all, own) && !(many && pcs.some((pc) => canBegin(all, pc))) && <a className={`${ROW} pl-2 text-dim hover:bg-row-hover`} href={`${HOME}/new`}><Plus size={18} className="flex-none" />{t.newWork}</a>}
      </div>
      {everyone.length > 0 && <Edge way="down" label={t.agentsHeight} size={height} least={90} most={(room) => room - 90} resize={resize} onMove={() => { if (!isOpen("agents", !narrow)) fold("agents", true); }}
        className="relative mx-3 h-6 flex-none cursor-row-resize touch:h-11 outline-none before:absolute before:inset-x-0 before:top-1/2 before:h-px before:bg-line hover:before:bg-line-strong focus-visible:before:bg-accent active:before:bg-accent touch:after:absolute touch:after:top-1/2 touch:after:left-1/2 touch:after:h-1 touch:after:w-8 touch:after:-translate-1/2 touch:after:rounded-full touch:after:bg-line-strong" />}
      {everyone.length > 0 && <section className={`agents px-safe-3 pt-2 ${SCROLLS} ${height && agents ? "min-h-22.5 flex-1" : "max-h-2/5 flex-none"}`} onPointerEnter={hold} onPointerLeave={({ pointerType }) => { if (pointerType !== "touch") letGo(0); }} onTouchEnd={() => letGo(1_000)} onTouchCancel={() => letGo(1_000)}>
        {/* folded, it still says at once that somebody asks, whose row may be far down the list */}
        <h2><Fold open={agents} onClick={() => fold("agents", !agents)}>{t.agents}{!agents && asking.length > 0 && <b className="ml-auto min-w-4 rounded-full bg-blocked px-1 text-center text-xs/4 font-semibold text-bg" role="img" aria-label={t.needYou(asking.length)}>{asking.length}</b>}</Fold></h2>
        {agents && <ul>{busy.map(agent)}</ul>}
        {agents && ready.length > 0 && <div className="pt-2"><Fold open={rest} onClick={() => fold("ready", !rest)}>{t.ready(ready.length)}</Fold></div>}
        {agents && <ul>{ready.filter(isShown).map(agent)}</ul>}
      </section>}
      {newHere && !away && <newHere.NewHere />}
      <footer className="flex-none px-safe-3 pb-safe">
        <div className="relative flex h-12.5 items-center gap-1 touch:-ml-1.25 touch:h-15">
          <SettingsLink size={18} />
          <button type="button" className={`${TOOL} text-dim aria-pressed:text-accent`} aria-label={t.search} title={t.search} aria-pressed={wanted !== null} onClick={() => setWanted(wanted === null ? "" : null)}><Search size={18} /></button>
          <AlertSwitch />
          {wanted !== null ? <input ref={field} autoFocus type="search" className="h-8.5 min-w-0 flex-1 rounded-md border border-line-strong bg-input px-3 text-text outline-none focus:border-accent touch:h-10 touch:text-lg" value={wanted} placeholder={t.search} aria-label={t.search} onChange={({ target: { value } }) => { if (wanted === "" && value !== "") used("sidebar_filter"); setWanted(value); }}
            onKeyDown={({ key, nativeEvent }) => {
              if (nativeEvent.isComposing || nativeEvent.keyCode === 229) return;
              const found = everyone[0] ?? places[0], opens = key === "Enter" && word !== "" && found;
              if (opens) go(linkTo(found.pc, found.pane.id));
              if (opens || key === "Escape") setWanted(null);
            }} />
            : <div className="relative flex h-full min-w-0 flex-1 items-center justify-end"><Connection pc={own} /><Usage pcs={all.filter(({ twin }) => !twin)} /></div>}
        </div>
      </footer>
    </section>
  );
}

/** Turns the alerts on or off, on this device. It stands here until the settings have their window. */
function AlertSwitch() {
  const [on, setOn] = useState(alertsOn), [said, setSaid] = useState("");
  useEffect(() => { const timer = setTimeout(() => setSaid(""), 4_000); return () => clearTimeout(timer); }, [said]);
  // another window turned them on or off, perhaps one of the old client
  useEffect(() => { const heard = (): void => setOn(alertsOn()); window.addEventListener("storage", heard); return () => window.removeEventListener("storage", heard); }, []);
  const turn = async (): Promise<void> => {
    try {
      const now = on ? (await turnOff(), false) : await turnOn();
      setOn(now);
      setSaid(now ? t.alertsOn : on ? t.alertsOff : t.alertsBlocked);
    } catch (error) { console.warn(error); setSaid(t.alertsFailed); }
  };
  return canAlert() && <>
    <button type="button" className={`${TOOL} text-dim aria-pressed:text-accent`} aria-label={t.alerts} title={t.alerts} aria-pressed={on} onClick={() => void turn()}>{on ? <BellRing size={18} /> : <Bell size={18} />}</button>
    <p role="status" className="absolute right-3 z-2 bg-chrome py-2 text-xs text-dim empty:hidden">{said}</p>
  </>;
}

/** A head that folds what stands under it. */
const Fold = ({ open, onClick, children }: { open: boolean; onClick: () => void; children: ReactNode }) => (
  <button type="button" className={`${HEAD} hover:bg-row-hover`} aria-expanded={open} onClick={onClick}>{open ? <ChevronDown size={16} className="mx-px flex-none" /> : <ChevronRight size={16} className="mx-px flex-none" />}{children}</button>
);

const FOLDS = "ovis:next-folds";
/** What somebody folded (false) or unfolded, on this device, by name; all else is as it usually is. */
function useFolds(): [isOpen: (key: string, usual?: boolean) => boolean, fold: (key: string, open: boolean) => void] {
  const [chosen, choose] = useState<Readonly<Record<string, boolean>>>(() => { const kept = saved(FOLDS); return kept === null || typeof kept !== "object" || Array.isArray(kept) ? {} : kept as Record<string, boolean>; });
  useEffect(() => { remember(FOLDS, JSON.stringify(chosen)); }, [chosen]);
  return [(key, usual = true) => chosen[key] ?? usual, (key, open) => choose((now) => ({ ...now, [key]: open }))];
}

const pullsOf = ({ pulls = [] }: Workspace): string[] => pulls.map(({ number, title }) => `#${number} ${title}`);
const keyOf = ({ pc, pane }: Place): string => `${pc.address}|${pane.id}`;
const troubleIn = (sent: readonly Sent[], { pc, pane }: Place): boolean => sent.some((item) => item.address === pc.address && item.pane === pane.id && isTrouble(item));
const openIn = (sent: readonly Sent[], { pc, pane }: Place): boolean => sent.some((item) => item.address === pc.address && item.pane === pane.id && item.state === "waiting");

/** Why the rows may not be what the PC the page came from shows now. It stands over what is left of the allowances, where it comes and goes without moving a row. */
function Connection({ pc }: { pc: PcView }) {
  const { connection, brief, seen } = pc, now = pcOf(pc), last = connection === "lost" && !brief && seen !== null && t.lastSeen(clock(seen));
  const why = isOn(pc) ? now?.problem && t.runtimeSilent(now.runtime) : t.connection[connection];
  return <p className="connection absolute inset-0 z-1 flex items-center bg-chrome px-1 text-xs/tight text-notice empty:hidden" role="status">{why && <span className="line-clamp-2">{[why, last].filter(Boolean).join(" · ")}</span>}</p>;
}

/** Why the rows of another PC may not be what it shows now, below its name; and what can be done about it from here. */
function Whereabouts({ pc, away, watch }: { pc: PcView; away: boolean; /** This device may only look. */ watch: boolean }) {
  const { id, connection, seen, update } = pc;
  const [asked, setAsked] = useState<"asks" | "refused" | null>(null), now = pcOf(pc);
  useEffect(() => { setAsked(null); }, [update]);
  const ask = async (): Promise<void> => {
    setAsked("asks");
    const taken = await fetch(`/api/machines/${encodeURIComponent(id!)}/update`, { method: "POST", headers: { "x-herdr-machine": "1", "x-herdr-update": "1" } }).then(({ ok }) => ok, () => false);
    if (!taken) setAsked("refused");
  };
  const why = !away ? now?.problem && t.runtimeSilent(now.runtime) : update === "runs" ? t.updatesOvis : connection === "update" && (update === "failed" || asked === "refused") ? t.notUpdated : t.connection[connection];
  const old = away && connection === "update";
  return <div role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 pr-2 pb-1 pl-8.5 text-xs text-dim empty:hidden">
    {why && <p className={old ? "w-full" : "min-w-0 flex-1"}>{why}{away && (connection === "lost" || connection === "off") && seen !== null && ` · ${t.lastSeen(clock(seen))}`}</p>}
    {old && !watch && update && update !== "runs" && <button type="button" aria-disabled={asked === "asks"} className="min-h-7 flex-none rounded-md border border-line-strong px-2 font-medium text-strong hover:bg-hover aria-disabled:opacity-50 touch:min-h-11" onClick={() => { if (asked !== "asks") void ask(); }}>{t.updateOvis}</button>}
    {/* it shows that PC still, with what somebody had open there last */ old && <a className="flex-none py-1 text-accent touch:py-3" href={today(pc.address, lastOpen(id!))}>{t.openInOld}</a>}
  </div>;
}

function State({ place, status, sent }: { place: Place; status: Status; sent: readonly Sent[] }): ReactNode {
  if (troubleIn(sent, place)) return <small className="flex-none text-xs text-blocked">{t.notHandedOver}</small>;
  if (openIn(sent, place)) return <small className="flex-none text-xs">{t.unsent}</small>;
  // nobody tells the status of a plain terminal
  return place.pane.agent && <span className="grid w-3 flex-none place-items-center"><StatusSign status={status} failed={place.pane.failed} background={place.pane.background} /></span>;
}
