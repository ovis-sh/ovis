import { ChevronsRight, CircleHelp, Ellipsis, ExternalLink, FolderOpen, GitCompare, Globe, Link, type LucideIcon, Menu, MessageCircle, Monitor, SquareTerminal } from "lucide-react";
import { type ComponentType, type MouseEvent, useEffect, useRef, useSyncExternalStore } from "react";
import type { Pane, Workspace } from "../../protocol/v1.ts";
import { linkToFile } from "../box/files.ts";
import { NO_PAGE } from "../box/pages.ts";
import { change, placeOf, useOpen, withOpen } from "../box/open.ts";
import { copy } from "../chat/code.tsx";
import { later } from "../later.ts";
import type { ScreenProps } from "../main.tsx";
import { More } from "../more.tsx";
import icon from "../icon.png";
import { Mark, StatusSign, TOOL, useNarrow } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { linkTo, paneOf, panesOf, pcOf, workspacesOf } from "../pcs.ts";
import { isRead } from "../read.ts";
import { t } from "../words.ts";

const useBeside = later(() => import("../box/beside.tsx"));

/** What a face of a pane is given. */
export interface FaceProps extends ScreenProps { pc: PcView; pane: Pane }

/**
 * The faces of one pane, one tap apart, and what each adds to the pane's address. The terminal's is to come: its file
 * takes the place of OldTerminal. Files and web pages are boxes of their own, and hang on a pane the same way.
 */
const FACES: readonly { face: string; icon: LucideIcon; label: string; Face: ComponentType<FaceProps> }[] = [
  { face: "", icon: MessageCircle, label: t.chat, Face: OldTerminal },
  { face: "terminal", icon: SquareTerminal, label: t.terminal, Face: OldTerminal },
];

const oldOvis = (pc: string | undefined, pane: string, view: string): string => `/?${new URLSearchParams({ machine: pc ?? "local", pane, view })}`;

/** One pane, as the face its address names. */
export function PaneScreen(props: ScreenProps) {
  const { pcs, read, at, covered } = props;
  const address = at["pc"] === undefined ? "" : `/pc/${encodeURIComponent(at["pc"])}`;
  const pc = pcs.find((pc) => pc.address === address), pane = pc && paneOf(pc, at["pane"]!);
  const { face: shown, Face } = FACES.find(({ face }) => face === (at["face"] ?? "")) ?? FACES[0]!;
  const narrow = useNarrow();

  const done = pane?.status === "done";
  useEffect(() => {
    const look = (): void => { if (done && !covered && !document.hidden) read.add(`${address}|${pane.id}`, pane); };
    look();
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  });

  const elsewhere = pcs.flatMap((pc) => workspacesOf(pc).flatMap((workspace) => panesOf(pc, workspace)).filter((other) => other.agent && other.status === "blocked" && other !== pane).map((pane) => linkTo(pc, pane.id)));
  const waiting = elsewhere.length + (pane?.agent && pane.status === "blocked" ? 1 : 0);
  // under the open list nobody sees the question of this pane either
  const count = covered ? waiting : elsewhere.length;
  const workspace = pc && pane && workspacesOf(pc).find(({ panes }) => panes.includes(pane.id));
  const home = pc && workspace ? `${pc.address}|${workspace.id}` : "", open = useOpen(home), busy = useRef(new Set<number>()), beside = useBeside();
  /** On a PC a link to a box of this workspace opens it beside, and the address stays. */
  function openBeside(event: MouseEvent): void {
    const link = (event.target as Element).closest<HTMLAnchorElement>("a[href^='/next/']"), place = link && placeOf(link.pathname);
    if (narrow || !place || place.pc !== pc?.address || !workspace?.panes.includes(place.pane) || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const from = link.closest<HTMLElement>("[data-box]")?.dataset["box"];
    change(home, (all) => withOpen(all, place, { from: from === undefined ? undefined : Number(from), busy: [...busy.current], instead: link.dataset["replace"] !== undefined }));
  }

  const boxed = !narrow && open.length > 0 && beside;
  const strip = pc && pane && workspace && <Strip pc={pc} workspace={workspace} pane={pane} face={shown} read={read} />;
  const boxes = pc && pane ? [{ icon: GitCompare, label: t.changes, href: linkTo(pc, pane.id, "changes") }, { icon: FolderOpen, label: t.files, href: linkToFile(pc, pane.id, ".") }] : [];
  const more = pc && pane && <More label={t.more} head={pane.folder} trigger={<><Ellipsis size={18} />{count > 0 && <b className="absolute top-0.5 right-0.5 min-w-4 rounded-full bg-blocked px-1 text-center text-xs/4 font-semibold text-bg">{count}</b>}</>}
    choices={[
      ...elsewhere[0] ? [{ icon: ChevronsRight, label: t.nextWaiting, hint: String(elsewhere.length), href: elsewhere[0] }] : [],
      ...narrow ? boxes : [],
      { icon: Globe, label: t.webPage, href: linkTo(pc, pane.id, `web/${NO_PAGE}`) },
      { icon: Link, label: t.copyLink, act: () => void copy(location.href) },
      { icon: ExternalLink, label: t.openInOld, href: oldOvis(at["pc"], pane.id, shown || "chat") },
    ]} />;
  return (
    <main className="pane flex h-full min-w-0 flex-col bg-panel" onClick={openBeside}>
      <header className="flex-none border-b border-hair bg-chrome pt-safe">
        <div className="flex h-12.75 items-center gap-2 px-safe-3 wide:h-10.25">
          {narrow && !covered && <a className={`back ${TOOL}`} href="/next/" aria-label={elsewhere.length ? t.backWaiting(elsewhere.length) : t.back}><Menu size={18} /></a>}
          {narrow && covered && <><span className="grid size-11 flex-none place-items-center"><img className="rounded-sm" width={22} height={22} src={icon} alt="Ovis" /></span>{pc && <span className="min-w-0 flex-1 truncate font-semibold tracking-tight text-strong">{pcOf(pc)?.name}{workspace && <small className="ml-2 text-xs font-normal text-dim">{workspace.name}</small>}</span>}</>}
          {narrow && !covered && pane && <Mark agent={pane.agent} />}
          <h1 className={narrow && !covered ? "min-w-0 flex-1 truncate font-semibold tracking-tight text-strong" : "sr-only"}>{pane?.title ?? "Ovis"}{narrow && workspace && <small className="ml-2 text-xs font-normal text-dim max-[600px]:hidden" aria-hidden>{workspace.name}</small>}</h1>
          {!narrow && <div className="min-w-0 flex-1">{strip}</div>}
          {pc && pane && (narrow
            ? FACES.map(({ face, icon: Icon, label }) => face !== shown && <a key={face} className={TOOL} href={linkTo(pc, pane.id, face)} data-replace aria-label={label} title={label}><Icon size={18} /></a>)
            : <nav className="flex flex-none gap-0.5 rounded-md bg-key p-0.5 shadow-[inset_0_0_0_1px_var(--hair)]">{FACES.map(({ face, icon: Icon, label }) =>
              <a key={face} href={linkTo(pc, pane.id, face)} data-replace aria-current={face === shown ? "page" : undefined} className="flex h-6 items-center gap-1.5 rounded-sm px-3 text-xs font-semibold tracking-tight text-dim aria-[current]:bg-tab aria-[current]:text-strong"><Icon size={14} />{label}</a>)}</nav>)}
          {!narrow && boxes.map(({ icon: Icon, label, href }) => <a key={label} className={TOOL} href={href} aria-label={label} title={label}><Icon size={16} /></a>)}
          {more}
        </div>
      </header>
      {narrow && strip}
      {pc && pane ? <div className={`flex min-h-0 flex-1 ${boxed ? "bg-chrome p-1.5" : ""}`}>
        <div className={`flex min-w-0 flex-1 flex-col ${boxed ? "overflow-hidden rounded-md border border-line bg-panel" : ""}`}><Face key={`${address}|${pane.id}`} {...props} pc={pc} pane={pane} /></div>
        {boxed && <beside.Beside pc={pc} pane={pane} workspace={home} boxes={open} busy={busy} />}
      </div> : <p className="m-auto p-8 text-center text-dim">{pcs[0]!.seen === null ? t.connecting : t.gone}</p>}
      {!narrow && pc && <footer className="flex h-7 flex-none items-center gap-3 border-t border-hair bg-chrome px-3 text-xs text-text">
        <span className="flex min-w-0 items-center gap-1"><Monitor size={14} className="flex-none text-dim" /><b className="truncate font-medium">{pcOf(pc)?.name}</b>{workspace && <span className="truncate">› {workspace.name}</span>}</span>
        {/* the branch, how long it has worked and the load of the PC stand here once a PC tells them */}
        {waiting > 0 && <a className="ml-auto flex h-6 flex-none items-center gap-1 rounded-full bg-blocked-soft px-2 font-medium text-strong" href={elsewhere[0]} title={elsewhere[0] && t.nextWaiting}><CircleHelp size={12} className="text-blocked" />{t.needYou(waiting)}</a>}
        <span className={`flex flex-none items-center gap-1 text-dim ${waiting ? "before:mr-2 before:h-3 before:w-px before:bg-hair" : "ml-auto"}`}><i className={`size-1.5 rounded-full ${pc.connection === "live" ? "bg-done" : "bg-notice"}`} />{pc.connection === "live" ? t.connected : pc.connection === "connecting" ? t.connecting : t.noConnection}</span>
      </footer>}
    </main>
  );
}

/** What is open in the pane's workspace, one tap apart. Until the PC tells of its tabs, each pane is one. */
function Strip({ pc, workspace, pane, face, read }: { pc: PcView; workspace: Workspace; pane: Pane; face: string; read: ScreenProps["read"] }) {
  const seen = useSyncExternalStore(read.subscribe, read.panes);
  const here = useRef<HTMLAnchorElement>(null);
  useEffect(() => { here.current?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [pane.id]);
  return (
    <nav className="flex flex-none gap-1 overflow-x-auto bg-chrome [scrollbar-width:none] max-wide:border-b max-wide:border-line max-wide:px-safe-3" aria-label={workspace.name}>
      {panesOf(pc, workspace).map((other) => (
        <a key={other.id} ref={other === pane ? here : undefined} href={linkTo(pc, other.id, face)} data-replace aria-current={other === pane ? "page" : undefined}
          className="flex h-11 max-w-56 flex-none items-center gap-1 px-2 text-sm text-dim aria-[current]:bg-tab aria-[current]:font-semibold aria-[current]:text-strong wide:h-7.25 wide:min-w-30 wide:gap-1.5 wide:rounded-sm wide:border wide:border-transparent wide:tracking-tight wide:hover:bg-row-hover wide:aria-[current]:border-hair-strong wide:aria-[current]:shadow-edge">
          {other.agent && <span className="grid flex-none place-items-center empty:hidden wide:order-last wide:ml-auto"><StatusSign status={isRead(seen, `${pc.address}|${other.id}`, other) ? "idle" : other.status} failed={other.failed} /></span>}
          <Mark agent={other.agent} size={14} /><span className="truncate">{other.title}</span>
        </a>
      ))}
    </nav>
  );
}

function OldTerminal({ at }: FaceProps) {
  return <p className="m-auto p-8 text-center text-dim">{t.oldOvis}<br /><a className="text-accent" href={oldOvis(at["pc"], at["pane"]!, "terminal")}>{t.openTerminal}</a></p>;
}
