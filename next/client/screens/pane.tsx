import { CircleHelp, Columns2, Ellipsis, ExternalLink, FolderOpen, GitBranch, GitCompare, Globe, Link, type LucideIcon, Menu, MessageCircle, Monitor, Plus, Search, SquareTerminal, X } from "lucide-react";
import { type ComponentProps, type ComponentType, type MouseEvent, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Pane, Workspace } from "../../protocol/v1.ts";
import { fixed, linkToFile } from "../box/files.ts";
import { NO_PAGE } from "../box/pages.ts";
import { change, type Place, placeOf, useOpen, withOpen } from "../box/open.ts";
import { useChanges } from "../box/use-changes.ts";
import { Awaited } from "../awaited.tsx";
import { copy } from "../copy.ts";
import { go } from "../go.ts";
import { press, useKey, written } from "../keys.ts";
import { type Later, later } from "../later.ts";
import { change as ask } from "../layout.ts";
import type { ScreenProps } from "../main.tsx";
import { type Choice, More } from "../more.tsx";
import icon from "../icon.png";
import { Mark, StatusSign, TOOL, useNarrow } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { isAway, linkTo, linkToNew, paneOf, panesOf, waitingAfter, whyNone, workspacesOf } from "../pcs.ts";
import { pullChoices, PullMark } from "../pull.tsx";
import { isRead } from "../read.ts";
import { settings } from "../settings.ts";
import { shows, use, used, viewed } from "../used.ts";
import { HOME, screenAt, today } from "../way.ts";
import { t } from "../words.ts";

const useBoxes = later(() => import("../box/boxes.tsx"));
const useLoad = later(() => import("../load.tsx"));
const useSure = later(() => import("../sure.tsx"));

/** What a face of a pane is given. `front`: it is the one shown of the pane the address names, and so what somebody types into. `behind`: the other face covers it. `offer` puts what else can be done with it into the pane's menu. */
export interface FaceProps extends ScreenProps { pc: PcView; pane: Pane; front: boolean; behind?: boolean; offer: ((choices: readonly Choice[]) => void) | undefined }

/** The engine that draws a terminal is as large as all the rest: it comes with the first terminal somebody opens. */
const useTerminal = later(() => import("../terminal/face.tsx"));
/** What reads and draws a conversation. The list alone does without it; main.tsx fetches it at once where the page opens at a chat, and else after the list. */
export const useChat = later(() => import("../chat/face.tsx"));
/** A face that comes later. What stands there until then is where the chat says that it is read. */
const arriving = <T,>(part: Later<T>, faceIn: (part: T) => ComponentType<FaceProps>, says: string) => function Arriving(given: FaceProps) {
  const here = part(), Face = here && faceIn(here);
  return Face ? <Face {...given} /> : <div className="min-h-0 flex-1 px-safe-4 pt-4"><Awaited part={part} says={says} /></div>;
};

/** The faces of one pane, one tap apart, and what each adds to the pane's address. One that `stays` is as it was left when it is opened again. Files and web pages are boxes of their own, and hang on a pane the same way. */
const FACES: readonly { face: string; icon: LucideIcon; label: string; Face: ComponentType<FaceProps>; stays?: true }[] = [
  { face: "", icon: MessageCircle, label: t.chat, Face: arriving(useChat, ({ Chat }) => Chat, t.loading), stays: true },
  { face: "terminal", icon: SquareTerminal, label: t.terminal, Face: arriving(useTerminal, ({ TerminalFace }) => TerminalFace, t.opening) },
];

/** One pane, as the face its address names. */
export function PaneScreen(props: ScreenProps) {
  const { pcs, read, at, covered } = props;
  const address = at["pc"] === undefined ? "" : `/pc/${encodeURIComponent(at["pc"])}`;
  const pc = pcs.find((pc) => pc.address === address), pane = pc && paneOf(pc, at["pane"]!);
  const { face: shown } = FACES.find(({ face }) => face === (at["face"] ?? "")) ?? FACES[0]!;
  const narrow = useNarrow(), load = useLoad();
  const [offered, offer] = useState<readonly Choice[]>([]);

  const done = pane?.status === "done";
  useEffect(() => {
    const look = (): void => { if (done && !covered && !document.hidden) read.add(`${address}|${pane.id}`, pane); };
    look();
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  });

  const away = pc !== undefined && isAway(pcs, pc), elsewhere = waitingAfter(pcs, `${address}|${at["pane"]}`);
  const waiting = elsewhere.length + (pane?.agent && pane.status === "blocked" && !away ? 1 : 0);
  // the open list and the foot of a wide window say it themselves
  const count = narrow && !covered ? elsewhere.length : 0;
  const workspace = pc && pane && workspacesOf(pc).find(({ panes }) => panes.includes(pane.id)), pulls = workspace?.pulls;
  const home = pc && workspace ? `${pc.address}|${workspace.id}` : "", kept = useOpen(home), busy = useRef(new Set<number>()), loaded = useBoxes();
  // a device that may only watch is given no files: what it had open comes back once it may, and what somebody writes in one stays
  const open = pc?.watch ? kept.filter(({ id, at }) => !/^(?:file\/|changes$)/.test(at) || busy.current.has(id)) : kept;
  /** On a PC a link to a box of this workspace opens it beside, and the address stays. */
  function openBeside(event: MouseEvent): void {
    const link = (event.target as Element).closest<HTMLAnchorElement>(`a[href^='${HOME}/']`), place = link && placeOf(screenAt(link.href));
    if (narrow || !place || place.pc !== pc?.address || !workspace?.panes.includes(place.pane) || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const { at } = place, of = paneOf(pc, place.pane);
    const stands = (box: Place): boolean => box.at === at && box.pane === place.pane;
    if (link.dataset["toggle"] !== undefined && open.some(stands)) return change(home, (all) => all.filter((box) => !stands(box)));
    const from = link.closest<HTMLElement>("[data-box]")?.dataset["box"];
    change(home, (all) => withOpen(all, { pane: place.pane, at: of ? fixed(of, at) : at }, { from: from === undefined ? undefined : Number(from), busy: [...busy.current], instead: link.dataset["replace"] !== undefined }));
  }

  const [closing, setClosing] = useState<{ home: string; failed?: string; sent?: true } | null>(null);
  // it asks about the workspace that is shown, and of nobody who may only watch
  if (closing && (closing.home !== home || pc?.watch)) setClosing(null);
  /** Ends all that runs in the workspace. Nobody stays at a pane that is gone. */
  async function close(id: string): Promise<void> {
    if (closing?.sent) return;
    const from = location.href;
    setClosing({ home, sent: true });
    const outcome = await ask(address, { do: "close_workspace", workspace: id }), failed = "failed" in outcome ? outcome.failed : "unsure" in outcome ? t.maybeClosed : null;
    // whoever did not wait for it is elsewhere, or asked about another one since
    setClosing((now) => now?.sent && now.home === home ? failed === null ? null : { home, failed } : now);
    if (failed === null && location.href === from) go(`${HOME}/`, true);
  }

  const changes = useChanges(pc, narrow || pc?.watch ? undefined : pane, false), changed = changes && "files" in changes ? changes.files.length : 0;
  const other = FACES.find(({ face }) => face !== shown)!, faced = open.some(({ at }) => at === "face");
  const boxed = !narrow && open.length > 0 && loaded;
  const strip = pc && pane && workspace && <Strip pc={pc} away={away} workspace={workspace} pane={pane} read={read} />;
  const toOther = pc && pane && linkTo(pc, pane.id, other.face), kind = (face: string) => face === "terminal" ? "terminal" as const : "chat" as const;
  useKey("face", toOther && !covered ? () => { go(toOther, true); if (!address) used(...viewed(kind(other.face), "shortcut", pane.agent)); } : undefined);
  /** For what opens another face: which one, and whose. */
  const views = (face: string) => pane && use(...viewed(kind(face), "header", pane.agent));
  // a device that may only watch is given no files
  const boxes = pc && pane && !pc.watch ? [{ icon: GitCompare, label: t.changes, href: linkTo(pc, pane.id, "changes") }, { icon: FolderOpen, label: t.files, href: linkToFile(pc, pane.id, pane.folder || "."), uses: !address && use(narrow ? "files_by_menu" : "files_by_button") }] : [];
  const more = pc && pane && <More label={t.more} head={pane.folder} trigger={<><Ellipsis size={18} />{count > 0 && <b className="absolute top-0.5 right-0.5 min-w-4 rounded-full bg-blocked px-1 text-center text-xs/4 font-semibold text-bg">{count}</b>}</>}
    choices={[
      ...elsewhere[0] ? [{ icon: CircleHelp, label: t.nextWaiting, hint: String(elsewhere.length), keys: written("waiting"), href: elsewhere[0] }] : [],
      ...offered,
      ...narrow ? boxes : [],
      // on a phone both have their buttons in sight, and no keys
      ...narrow ? [] : [
        { icon: other.icon, label: shown ? t.toFace.chat : t.toFace.terminal, keys: written("face"), act: () => { if (toOther) go(toOther, true); }, uses: !address && use(...viewed(kind(other.face), "header", pane.agent)) },
        { icon: Search, label: t.search, keys: written("search"), act: () => press("search") },
      ],
      { icon: Globe, label: t.webPage, href: linkTo(pc, pane.id, `web/${NO_PAGE}`) },
      ...workspace && !pc.watch ? [{ icon: Plus, label: t.newHere, href: linkToNew(pc, workspace.id) }] : [],
      { icon: Link, label: t.copyLink, act: () => void copy(location.href) },
      { icon: ExternalLink, label: t.openInOld, href: today(address, pane.id, shown || "chat") },
      ...narrow && pulls ? pullChoices(pulls) : [],
      ...workspace && !workspace.loose && !pc.watch ? [{ icon: X, label: t.closeWorkspace, act: () => setClosing({ home }) }] : [],
    ]} />;
  return (
    <main data-away={address ? "" : undefined} className="pane flex h-full min-w-0 flex-col bg-panel max-wide:has-[.composer.over]:[--over:2rem]" onClick={openBeside}>
      <header className="flex-none border-b border-hair bg-chrome pt-safe">
        <div className="flex h-12.75 items-center gap-2 px-safe-3 wide:h-10.25">
          {narrow && !covered && <a className={`back ${TOOL}`} href={`${HOME}/`} aria-label={elsewhere.length ? t.backWaiting(elsewhere.length) : t.back}><Menu size={18} /></a>}
          {narrow && covered && <><span className="grid size-11 flex-none place-items-center"><img className="rounded-sm" width={22} height={22} src={icon} alt="Ovis" /></span>{pc && <span className="min-w-0 flex-1 truncate font-semibold tracking-tight text-strong">{pc.name}{workspace && <small className="ml-2 text-xs font-normal text-dim">{workspace.name}</small>}</span>}</>}
          {narrow && !covered && pane && <Mark agent={pane.agent} />}
          <h1 className={narrow && !covered ? "min-w-0 flex-1 truncate font-semibold tracking-tight text-strong" : "sr-only"}>{pane?.title ?? "Ovis"}{narrow && workspace && <small className="ml-2 text-xs font-normal text-dim max-[600px]:hidden" aria-hidden>{workspace.name}</small>}</h1>
          {!narrow && <div className="min-w-0 flex-1">{strip}</div>}
          {pc && pane && (narrow
            ? FACES.map(({ face, icon: Icon, label }) => face !== shown && <a key={face} className={TOOL} href={linkTo(pc, pane.id, face)} data-replace {...shows("view_switch_header")} {...views(face)} aria-label={label} title={label}><Icon size={18} /></a>)
            : <nav {...shows("view_switch_header")} className="flex flex-none gap-0.5 rounded-md bg-key p-0.5 shadow-[inset_0_0_0_1px_var(--hair)]">{FACES.map(({ face, icon: Icon, label }) =>
              <a key={face} href={linkTo(pc, pane.id, face)} data-replace {...face !== shown && views(face)} aria-current={face === shown ? "page" : undefined} className="flex h-6 items-center gap-1.5 rounded-sm px-3 text-xs font-semibold tracking-tight text-dim aria-[current]:bg-tab aria-[current]:text-strong"><Icon size={14} />{label}</a>)}
              <button type="button" aria-pressed={faced} aria-label={t.sideBySide} title={t.sideBySide} onClick={() => change(home, (all) => faced ? all.filter(({ at }) => at !== "face") : withOpen(all, { pane: "", at: "face" }))} className="grid h-6 w-8 place-items-center rounded-sm text-dim aria-pressed:bg-tab aria-pressed:text-strong"><Columns2 size={14} /></button></nav>)}
          {!narrow && boxes.map(({ icon: Icon, label, href, uses }, i) => i === 0 && changed > 0
            ? <a key={label} data-toggle className="flex h-7 flex-none items-center gap-1.5 rounded-md border border-hair-strong px-2.5 text-xs font-semibold tracking-tight text-strong hover:bg-hover" href={href}><Icon size={14} />{t.changedFiles(changed)}</a>
            : <a key={label} data-toggle={i === 0 || undefined} {...uses} className={TOOL} href={href} aria-label={label} title={label}><Icon size={16} /></a>)}
          {more}
        </div>
      </header>
      {closing && workspace && <Ask title={t.closeWhat(workspace.name)} text={[closing.failed, t.closesAll(workspace.panes.length)].filter(Boolean).join(" ")} yes={closing.sent ? t.closing : t.close} busy={!!closing.sent} act={() => void close(workspace.id)} onClose={() => setClosing(null)} />}
      {narrow && strip}
      {pc && pane ? <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col"><Faces key={`${address}|${pane.id}`} {...props} pc={pc} pane={pane} shown={shown} beside={!!boxed && faced} front={!covered} offer={offer} /></div>
        {boxed && <loaded.Boxes pc={pc} pane={pane} workspace={home} boxes={open} busy={busy} face={faced && <other.Face key={`${address}|${pane.id}`} {...props} pc={pc} pane={pane} front={false} offer={offer} />} />}
      </div> : <p className="m-auto p-8 text-center text-dim">{whyNone(pcs, pc)}</p>}
      {!narrow && pc && <footer {...shows("status_bar")} className="flex h-7 flex-none items-center gap-3 border-t border-hair bg-chrome px-3 text-xs text-text">
        <span className="flex min-w-0 items-center gap-1"><Monitor size={14} className="flex-none text-dim" /><b className="truncate font-medium">{pc.name}</b>{workspace && <span className="truncate">› {workspace.name}</span>}</span>
        {workspace?.branch && <span className="flex min-w-0 items-center gap-1"><GitBranch size={12} className="flex-none text-dim" /><span className="truncate" title={workspace.branch}>{workspace.branch}</span></span>}
        {pulls?.[0] && (pulls.length > 1 ? <More label={t.pulls(pulls.length, t.pullState[pulls[0].state])} look="relative flex-none rounded-sm hover:opacity-85 touch:before:absolute touch:before:-inset-x-2 touch:before:-top-3 touch:before:bottom-0" trigger={<PullMark pulls={pulls} />} choices={pullChoices(pulls)} />
          : <a href={pulls[0].url} target="_blank" rel="noreferrer" className="relative flex-none rounded-sm hover:opacity-85 touch:before:absolute touch:before:-inset-x-2 touch:before:-top-3 touch:before:bottom-0"><PullMark pulls={pulls} title={pulls[0].title} /></a>)}
        {settings.pcLoad && load && <load.PcLoad pc={pc} />}
        {waiting > 0 && <a className="ml-auto flex h-6 flex-none items-center gap-1 rounded-full bg-blocked-soft px-2 font-medium text-strong" href={elsewhere[0]} {...elsewhere[0] && use("status_bar_waiting")} title={elsewhere[0] && t.nextWaiting}><CircleHelp size={12} className="text-blocked" />{t.needYou(waiting)}</a>}
        <span className={`flex flex-none items-center gap-1 text-dim ${waiting ? "before:mr-2 before:h-3 before:w-px before:bg-hair" : "ml-auto"}`}><i className={`size-1.5 rounded-full ${pc.connection === "live" ? "bg-done" : "bg-notice"}`} />{t.connection[pc.connection]}</span>
      </footer>}
    </main>
  );
}

type Asked = ComponentProps<NonNullable<ReturnType<typeof useSure>>["Sure"]>;
function Ask(asked: Asked) {
  const part = useSure();
  return part && <part.Sure {...asked} />;
}

/** What is open in the pane's workspace, one tap apart. Until the PC tells of its tabs, each pane is one. */
function Strip({ pc, away, workspace, pane, read }: { pc: PcView; away: boolean; workspace: Workspace; pane: Pane; read: ScreenProps["read"] }) {
  const seen = useSyncExternalStore(read.subscribe, read.panes);
  const here = useRef<HTMLAnchorElement>(null);
  useEffect(() => { here.current?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [pane.id]);
  return (
    <nav className="flex flex-none gap-1 overflow-x-auto bg-chrome [scrollbar-width:none] max-wide:border-b max-wide:border-line max-wide:px-safe-3" aria-label={workspace.name}>
      {panesOf(pc, workspace).map((other) => (
        <a key={other.id} ref={other === pane ? here : undefined} href={linkTo(pc, other.id)} data-replace aria-current={other === pane ? "page" : undefined}
          className="flex h-11 max-w-56 flex-none items-center gap-1 px-2 text-sm text-dim aria-[current]:bg-tab aria-[current]:font-semibold aria-[current]:text-strong wide:h-7.25 wide:min-w-30 wide:gap-1.5 wide:rounded-sm wide:border wide:border-transparent wide:tracking-tight wide:hover:bg-row-hover wide:aria-[current]:border-hair-strong wide:aria-[current]:shadow-edge">
          {other.agent && !away && <span className="grid flex-none place-items-center empty:hidden wide:order-last wide:ml-auto"><StatusSign status={isRead(seen, `${pc.address}|${other.id}`, other) ? "idle" : other.status} failed={other.failed} background={other.background} /></span>}
          <Mark agent={other.agent} size={14} /><span className="truncate">{other.title}</span>
        </a>
      ))}
    </nav>
  );
}

/** The face shown of a pane, and behind it those that stay, unless the other stands `beside` it. */
function Faces({ shown, beside, front, offer, ...given }: FaceProps & { shown: string; beside: boolean }) {
  const [opened, setOpened] = useState<readonly string[]>([shown]);
  if (!opened.includes(shown)) setOpened([...opened, shown]);
  return <div className="relative min-h-0 flex-1">{FACES.map(({ face, Face, stays }) => (face === shown || stays && !beside && opened.includes(face)) && (
    <div key={face} className={`absolute inset-0 flex flex-col ${face === shown ? "" : "invisible"}`}><Face {...given} front={front && face === shown} behind={face !== shown} offer={face === shown ? offer : undefined} /></div>
  ))}</div>;
}
