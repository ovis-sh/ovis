import { PanelLeftOpen, Plus, Search, Terminal } from "lucide-react";
import { createContext, type ReactNode, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { Edge, useSize } from "./edge.tsx";
import { Held } from "./held.tsx";
import { exit, go } from "./go.ts";
import { press, useKey, withKey } from "./keys.ts";
import { stands } from "./moves.ts";
import { Mark, SettingsLink, StatusSign, TOOL } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { canBegin, isAway, isOn, linkTo, ownOf, panesOf, pcAt, shownOf, workspacesOf } from "./pcs.ts";
import { standOf, type ReadMarks } from "./read.ts";
import { recall, remember } from "./remember.ts";
import { use } from "./used.ts";
import { FIRST_HERE, HOME, SERVED, settingsAt } from "./way.ts";
import { t } from "./words.ts";

interface StripProps { pcs: readonly PcView[]; read: ReadMarks; chosen: string | undefined }

const FOLDED = "ovis:next-list-folded";
/** Whether the list beside a PC screen is folded to its strip of marks. */
export const Folded = createContext(false);

/** The list beside the screen on a PC: as wide as somebody wants it, or folded to a strip of marks. Without a list the screen has all of it. */
export function Beside({ list, toList, children, ...strip }: StripProps & { /** Where there is no room beside the screen: opens the list over it, or closes it. */ toList: () => void; /** It has the button that folds it away. */ list: ((hide: () => void) => ReactNode) | null; children: ReactNode }) {
  const [folded, setFolded] = useState(() => recall(FOLDED) === "1");
  const [width, resize] = useSize("ovis:next-list-width", "ovis:sidebar-width");
  const fold = (now: boolean) => (): void => { setFolded(now); remember(FOLDED, now ? "1" : ""); };
  // on the PC of what is open beside the list
  const { pcs, chosen } = strip, on = pcAt(pcs, chosen) ?? ownOf(pcs);
  const begins = canBegin(pcs, on) && on.connection !== "signed_out";
  useKey("list", list ? fold(!folded) : toList);
  useKey("begin", begins ? () => go(`${HOME}${on.address}/new`) : undefined);
  // as its button does (settingsLink)
  useKey("settings", () => { if (FIRST_HERE && (SERVED || pcs.some(({ connection }) => connection === "live"))) exit(settingsAt(), true); else location.assign(settingsAt()); });
  const plus = begins && <a className={`${TOOL} text-dim`} href={`${HOME}${on.address}/new`} aria-label={t.newWork} title={t.newWork}><Plus size={16} /></a>;
  const open = <button type="button" {...use("sidebar_by_button")} className={`${TOOL} text-dim`} aria-label={t.showList} title={withKey(t.showList, "list")} onClick={fold(false)}><PanelLeftOpen size={16} /></button>;
  return (
    <div className="flex h-full overflow-clip bg-chrome">
      {list && (folded ? <Held instead={() => <div className="pt-[calc(.5rem+var(--top))]">{open}</div>}><Strip {...strip} open={open} plus={plus} unfold={fold(false)} /></Held> : <>
        <div ref={stands} className="flex-none border-r border-hair bg-chrome pt-safe" style={{ width: `min(${width ?? 300}px, 50vw)` }}>
          {list(fold(true))}
        </div>
        {/* on the side of the screen: the list's scroll bar ends where it begins */}
        <Edge way="across" label={t.listWidth} size={width} least={240} most={(room) => Math.min(520, room / 2)} resize={resize}
          className="relative z-10 w-0 flex-none cursor-col-resize outline-none before:absolute before:inset-y-0 before:-left-0.5 before:w-2 after:absolute after:inset-y-0 after:-left-px after:w-px hover:after:bg-line-strong focus-visible:after:bg-accent active:after:bg-accent" />
      </>)}
      {/* what stands left of it keeps clear of the notch of a phone on its side */}
      <div className={`min-w-0 flex-1 ${list ? "[--beside:0px]" : ""}`}><Folded value={folded}>{children}</Folded></div>
    </div>
  );
}

/** Every pane as its mark, one press away. */
function Strip({ pcs, read, chosen, open, plus, unfold }: StripProps & { open: ReactNode; plus: ReactNode; unfold: () => void }) {
  const seen = useSyncExternalStore(read.subscribe, read.panes);
  // the list knows how to look for something, once it is there
  const find = (): void => { flushSync(unfold); press("search"); };
  useKey("search", find);
  const line = <hr className="my-1 h-px w-5 flex-none border-0 bg-hair" />;
  return (
    <nav className="box-content flex w-11 flex-none flex-col items-center gap-1 border-r border-hair bg-chrome pt-[calc(.5rem+var(--top))] pb-2 pl-safe touch:w-13" aria-label={t.workspaces}>
      {open}
      {plus}
      {line}
      <ul className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto [scrollbar-width:none]">
        {shownOf(pcs).flatMap((pc) => workspacesOf(pc).flatMap((workspace) => panesOf(pc, workspace).map((pane) => {
          const key = `${pc.address}|${pane.id}`, name = [...new Set([pane.title, pane.topic, workspace.name, pc.name])].filter(Boolean).join(" · ");
          return <li key={key}><a href={linkTo(pc, pane.id)} title={name} aria-current={chosen === key ? "page" : undefined} className={`${TOOL} text-dim aria-[current]:bg-row ${isOn(pc) ? "" : "opacity-60"}`}>
            {pane.agent ? <Mark agent={pane.agent} size={16} /> : <Terminal size={16} />}<span className="sr-only">{name}</span>
            {pane.agent && !isAway(pcs, pc) && <span className="absolute right-0.5 bottom-0.5 grid h-3 min-w-3 place-items-center rounded-full bg-chrome empty:hidden"><StatusSign status={standOf(seen, key, pane)} failed={pane.failed} background={pane.background} /></span>}
          </a></li>;
        })))}
      </ul>
      {line}
      <button type="button" className={`${TOOL} text-dim`} aria-label={t.search} title={withKey(t.search, "search")} onClick={find}><Search size={16} /></button>
      <SettingsLink size={16} on={pcs.some(({ connection }) => connection === "live")} />
    </nav>
  );
}
