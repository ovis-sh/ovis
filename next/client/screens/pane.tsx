import { CircleHelp, Ellipsis, ExternalLink, Link, type LucideIcon, Menu, MessageCircle, Monitor, Search, SquareTerminal } from "lucide-react";
import { type ComponentType, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { Pane, Workspace } from "../../protocol/v1.ts";
import { Card } from "../card.tsx";
import { ChatBox } from "../chat/chat.tsx";
import type { Acts } from "../chat/entries.tsx";
import { ChatReader } from "../chat/reader.ts";
import { copy } from "../chat/code.tsx";
import { go } from "../go.ts";
import { press, useKey, written } from "../keys.ts";
import type { ScreenProps } from "../main.tsx";
import { More } from "../more.tsx";
import type { Sent } from "../outbox.ts";
import icon from "../icon.png";
import { Mark, StatusSign, TOOL, useNarrow } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { linkTo, paneOf, panesOf, pcOf, questionIn, waitingAfter, workspacesOf } from "../pcs.ts";
import { isRead } from "../read.ts";
import { t } from "../words.ts";

/** What a face of a pane is given. */
export interface FaceProps extends ScreenProps { pc: PcView; pane: Pane }

/**
 * The faces of one pane, one tap apart, and what each adds to the pane's address. The terminal's is to come: its file
 * takes the place of OldTerminal. Files and web pages are boxes of their own, and hang on a pane the same way.
 */
const FACES: readonly { face: string; icon: LucideIcon; label: string; Face: ComponentType<FaceProps> }[] = [
  { face: "", icon: MessageCircle, label: t.chat, Face: Chat },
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

  const elsewhere = waitingAfter(pcs, `${address}|${at["pane"]}`);
  const waiting = elsewhere.length + (pane?.agent && pane.status === "blocked" ? 1 : 0);
  // the open list and the foot of a wide window say it themselves
  const count = narrow && !covered ? elsewhere.length : 0;
  const workspace = pc && pane && workspacesOf(pc).find(({ panes }) => panes.includes(pane.id));
  const strip = pc && pane && workspace && <Strip pc={pc} workspace={workspace} pane={pane} face={shown} read={read} />;
  const other = FACES.find(({ face }) => face !== shown)!, toOther = pc && pane && linkTo(pc, pane.id, other.face);
  useKey("face", toOther && !covered ? () => go(toOther, true) : undefined);
  const more = pane && <More label={t.more} head={pane.folder} trigger={<><Ellipsis size={18} />{count > 0 && <b className="absolute top-0.5 right-0.5 min-w-4 rounded-full bg-blocked px-1 text-center text-xs/4 font-semibold text-bg">{count}</b>}</>}
    choices={[
      ...elsewhere[0] ? [{ icon: CircleHelp, label: t.nextWaiting, hint: String(elsewhere.length), keys: written("waiting"), href: elsewhere[0] }] : [],
      // on a phone both have their buttons in sight, and no keys
      ...narrow ? [] : [
        { icon: other.icon, label: shown ? t.toFace.chat : t.toFace.terminal, keys: written("face"), act: () => press("face") },
        { icon: Search, label: t.search, keys: written("search"), act: () => press("search") },
      ],
      { icon: Link, label: t.copyLink, act: () => void copy(location.href) },
      { icon: ExternalLink, label: t.openInOld, href: oldOvis(at["pc"], pane.id, shown || "chat") },
    ]} />;
  return (
    <main className="pane flex h-full min-w-0 flex-col bg-panel max-wide:has-[.composer.over]:[--over:2rem]">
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
          {more}
        </div>
      </header>
      {narrow && strip}
      {pc && pane ? <Face key={`${address}|${pane.id}`} {...props} pc={pc} pane={pane} /> : <p className="m-auto p-8 text-center text-dim">{pcs[0]!.seen === null ? t.connecting : t.gone}</p>}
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

function Chat({ pc, pane, outbox, drafts }: FaceProps) {
  const { address } = pc, draftKey = `${address}|${pane.id}`;
  const reader = useMemo(() => new ChatReader(address, pane.id), [address, pane.id]);
  const all = useSyncExternalStore(outbox.subscribe, outbox.items);
  const sent = useMemo(() => all.filter((item) => item.address === address && item.pane === pane.id), [all, address, pane.id]);
  const question = questionIn(pc, pane.id);
  const act = useMemo((): Acts => ({
    forget: ({ request }) => outbox.forget(request),
    again: ({ request, what }) => { outbox.forget(request); outbox.send(address, pane.id, what.kind === "message" && reader.view() ? { ...what, ...reader.end() } : what); },
    edit: ({ request, what }) => { outbox.forget(request); if (what.kind === "message") drafts.add(draftKey, { text: what.text, files: what.files.map(({ file }) => file) }); },
  }), [outbox, drafts, reader, address, pane.id, draftKey]);
  const send = (what: Sent["what"]): void => outbox.send(address, pane.id, what);
  const answered = question && sent.findLast(({ what }) => what.kind === "answer" && what.question.id === question.id);
  const answer = (options: string[], text: string | null): void => { if (question) send({ kind: "answer", question, options, text }); };
  return (
    <>
      <ChatBox reader={reader} pane={pane} connected={pc.connection === "live"} known={pc.connection === "live" || pc.brief} sent={sent} carded={question?.id} act={act} />
      {question && <Card key={question.id} question={question} sent={answered} answer={answer} terminal={<a className="text-accent" href={linkTo(pc, pane.id, "terminal")} data-replace>{t.seeTerminal}</a>} />}
    </>
  );
}

function OldTerminal({ at }: FaceProps) {
  return <p className="m-auto p-8 text-center text-dim">{t.oldOvis}<br /><a className="text-accent" href={oldOvis(at["pc"], at["pane"]!, "terminal")}>{t.openTerminal}</a></p>;
}
