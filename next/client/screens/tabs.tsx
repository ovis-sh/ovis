import { ChevronDown, Columns2, Ellipsis, Pencil, Plus, Rows2, SquareTerminal, Terminal, X } from "lucide-react";
import { type ComponentProps, type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { panesIn } from "../../protocol/shape.ts";
import type { Change, Pane, Tab, Workspace } from "../../protocol/v1.ts";
import { go } from "../go.ts";
import { composes } from "../keys.ts";
import { later } from "../later.ts";
import { change as ask } from "../layout.ts";
import type { ScreenProps } from "../main.tsx";
import { type Choice, More } from "../more.tsx";
import { joins } from "../moves.ts";
import { Mark, SMALL, StatusSign, TOOL, useNarrow } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { linkTo, paneOf, tabsOf } from "../pcs.ts";
import { isRead } from "../read.ts";
import { screenAt } from "../way.ts";
import { t } from "../words.ts";
import { lastOf, viewed } from "../workspaces.ts";

const useSure = later(() => import("../sure.tsx"));
const useAhead = later(() => import("../typed-ahead.ts"));
export function Ask(asked: ComponentProps<NonNullable<ReturnType<typeof useSure>>["Sure"]>) {
  const part = useSure();
  return part && <part.Sure {...asked} />;
}

/** What went wrong, until somebody has read it. */
export const Failed = ({ why, onClose }: { why: string; onClose: () => void }): ReactNode => <p className="flex flex-none items-center gap-2 border-b border-hair px-safe-3 py-1 text-xs text-blocked" role="alert"><span className="min-w-0 flex-1">{why}</span>
  <button type="button" className="grid size-7 flex-none place-items-center text-dim touch:size-11" aria-label={t.dismiss} onClick={onClose}><X size={14} /></button></p>;

/** What a person does to the tabs of a workspace and to the panes in them, for everybody who looks at that PC. */
export interface Layout {
  /** A device that may only watch changes nothing. */
  may: boolean;
  /** Whether it was done. null: nobody can say. */
  change(what: Change): Promise<boolean | null>;
  /** Closes a tab, or one pane of it. Asked first where an agent ends with it, or the workspace. */
  close(tab: Tab, pane?: string): void;
  /** The tab or the pane whose name is written now, by its key. */
  naming: string | null;
  name(key: string | null): void;
  /** What went wrong, and what is asked. */
  said: ReactNode;
}

export function useLayout(pc: PcView | undefined, workspace: Workspace | undefined, shown: Pane | undefined): Layout {
  const [made, setMade] = useState<{ pane: string; from: string } | null>(null), [naming, name] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null), [asked, setAsked] = useState<{ tab: Tab; pane: string | undefined; ending: string } | null>(null);
  /** What is being closed, tabs and panes, until the PC says that it is gone: it does not count for what is left. */
  const [going, setGoing] = useState<readonly string[]>([]), ahead = useAhead();
  // the pane it made is opened as soon as the PC tells of it, for somebody who still is where it was asked for
  useEffect(() => {
    if (!made || !pc || (made.from === screenAt(location.href) && !paneOf(pc, made.pane))) return;
    setMade(null);
    if (made.from !== screenAt(location.href)) return ahead?.letGo(made.from);
    const link = linkTo(pc, made.pane, "terminal");
    go(link, true, ahead?.leadTo(`${pc.address}/v1/panes/${encodeURIComponent(made.pane)}`, made.from, screenAt(link)) === false);
  });
  // one that ended at once is never told of
  const live = pc?.connection === "live";
  useEffect(() => {
    if (!made || !live) return;
    const timer = setTimeout(() => { setMade(null); ahead?.letGo(made.from); setFailed(t.startedAndGone); }, 10_000);
    return () => clearTimeout(timer);
  }, [made, live, ahead]);
  useEffect(() => () => setAsked(null), [pc?.address, shown?.id]);

  const change = async (what: Change): Promise<boolean | null> => {
    setFailed(null);
    const from = screenAt(location.href), makes = what.do === "new_tab" || what.do === "split";
    if (makes) ahead?.typeAhead(from);
    const outcome = await ask(pc!.address, what);
    if (makes && !("pane" in outcome && outcome.pane)) ahead?.letGo(from);
    if ("unsure" in outcome) setFailed(t.maybeDone);
    else if ("failed" in outcome) setFailed(`${t.notDone} ${outcome.failed}`);
    else if (outcome.pane !== null) setMade({ pane: outcome.pane, from });
    return "unsure" in outcome ? null : "pane" in outcome;
  };
  /** What closing it does as things are now. null: there is no such tab any more. `text`: what is to be asked first. */
  const closing = (id: string, pane?: string) => {
    const tabs = pc && workspace ? tabsOf(pc, workspace).filter((tab) => tab.id === id || !going.includes(tab.id)) : [], at = tabs.findIndex((tab) => tab.id === id), tab = tabs[at];
    if (!pc || !workspace || !tab) return null;
    const all = panesIn(tab.shape).filter((id) => id === pane || !going.includes(id)), whole = pane === undefined || all.length === 1, ending = whole ? all : [pane], last = whole && tabs.length === 1;
    const agents = ending.some((id) => paneOf(pc, id)?.agent), beside = whole ? tabs[at + 1] ?? tabs[at - 1] : tab;
    return {
      ending, title: t.closeWhat((whole ? tab.name : null) ?? paneOf(pc, ending[0]!)?.title ?? ""), text: last ? t.closesWorkspace(workspace.name) : agents ? t.closesAgent : null,
      next: beside && lastOf(pc.address, panesIn(beside.shape).filter((id) => !ending.includes(id) && !going.includes(id))), what: (whole ? { do: "close_tab", tab: id } : { do: "close", pane }) satisfies Change,
    };
  };
  const end = async (id: string, pane?: string): Promise<void> => {
    const { ending, next, what } = closing(id, pane)!, here = shown !== undefined && ending.includes(shown.id), back = screenAt(location.href), gone = [...ending, ...what.do === "close_tab" ? [id] : []];
    setAsked(null);
    setGoing((all) => [...all, ...gone]);
    // a phone's own back is not to lead to what is closed. Where nothing is left to go to, that waits: here it is said why it was not closed
    const to = next && linkTo(pc!, next);
    if (here && to) go(to, true);
    const done = await change(what), stays = screenAt(location.href) === (to ? screenAt(to) : back);
    if (!done) setGoing((all) => all.filter((one) => !gone.includes(one)));
    // where nobody can say, the neighbour stays: going back could lead to what is gone
    if (here && stays && done === false && to) go(back, true);
  };
  const close = (tab: Tab, pane?: string): void => {
    // what is shown of a PC that is away may be long gone, and an agent run where a shell was
    if (pc?.connection !== "live") return setFailed(`${t.notDone} ${t.connection.lost}`);
    const it = closing(tab.id, pane);
    if (it?.text) setAsked({ tab, pane, ending: it.ending.join() }); else if (it) void end(tab.id, pane);
  };
  const sureOf = asked && closing(asked.tab.id, asked.pane);
  // another pane or agent came to it while it was asked: that is another question
  const stale = asked !== null && (sureOf?.text ?? null) === null || asked !== null && sureOf?.ending.join() !== asked.ending;
  useEffect(() => { if (stale) setAsked(null); }, [stale]);
  return { may: pc?.watch === false, change, close, naming, name, said: <>
    {failed !== null && <Failed why={failed} onClose={() => setFailed(null)} />}
    {asked && sureOf?.text && !stale && <Ask title={sureOf.title} text={sureOf.text} yes={t.close} act={() => void end(asked.tab.id, asked.pane)} onClose={() => setAsked(null)} />}
  </> };
}

/** The new name of something, written where the old one stands. Escape leaves the old one. Who typed before goes on there. */
export function Naming({ label, name, onName }: { label: string; name: string; onName: (name: string | null) => void }) {
  const over = useRef(false), before = useRef(document.activeElement);
  const done = (given: string | null, left = false): void => {
    if (over.current) return;
    over.current = true;
    onName(given === name ? null : given);
    if (!left) (before.current as HTMLElement | null)?.focus();
  };
  return (
    <form className="contents" onSubmit={(event) => { event.preventDefault(); done(event.currentTarget.querySelector("input")!.value.trim()); }}>
      <input autoFocus defaultValue={name} aria-label={label} maxLength={200} onFocus={(event) => event.target.select()} onBlur={(event) => done(event.target.value.trim(), true)} onKeyDown={(event) => { if (event.key === "Escape" && !composes(event.nativeEvent)) done(null); }}
        className="min-w-0 flex-1 rounded-xs border border-line-strong bg-input px-1 text-xs text-strong outline-none focus:border-accent touch:h-9 touch:text-[16px]" />
    </form>
  );
}

/** What a tab is called, by itself after the agent in it. */
export const nameOfTab = (pc: PcView, tab: Tab, place: number, agent = panesIn(tab.shape).map((id) => paneOf(pc, id)).find((pane) => pane?.agent)): string => tab.name ?? agent?.title ?? t.tab(place + 1);

const PRESSING = ["blocked", "working", "done"] as const;

/** What puts the tabs in another order, with a mouse and by the keys: it comes with the first of them that is near. */
const useOrder = later(() => import("./order.ts"));

/** The tabs of a workspace, one tap apart. A tab shows the pane of it that was looked at last. */
export function Strip({ pc, away, workspace, pane, read, layout }: { pc: PcView; away: boolean; workspace: Workspace; pane: Pane; read: ScreenProps["read"]; layout: Layout }) {
  const seen = useSyncExternalStore(read.subscribe, read.panes), narrow = useNarrow(), row = useRef<HTMLDivElement>(null), were = viewed(), part = useOrder(false);
  /** The order somebody gave them here, until the PC tells it: over a slow line the next press goes on from there. It is of these tabs only. */
  const [given, give] = useState<readonly string[]>([]), told = tabsOf(pc, workspace), place = (tab: Tab): number => given.indexOf(`${pc.address} ${tab.id}`), asked = useRef<Promise<void>>(Promise.resolve());
  const stand = given.length === told.length && told.every((tab) => place(tab) >= 0) ? [...told].sort((a, b) => place(a) - place(b)) : told;
  const tabs = stand.flatMap((tab, place) => {
    const ids = panesIn(tab.shape), on = ids.includes(pane.id), panes = ids.flatMap((id) => paneOf(pc, id) ?? []), front = on ? pane : paneOf(pc, lastOf(pc.address, ids, were)!);
    if (!front) return [];
    const states = panes.filter(({ agent }) => agent).map((one) => isRead(seen, `${pc.address}|${one.id}`, one) ? "idle" : one.status);
    const agent = front.agent ? front : panes.find((one) => one.agent), background = panes.every((one) => one.status !== "working" || one.background);
    return [{ tab, ids, on, panes, front, agent, label: nameOfTab(pc, tab, place, agent), sign: away ? null : <StatusSign status={PRESSING.find((state) => states.includes(state)) ?? "idle"} failed={panes.some((one) => one.failed)} background={background} /> }];
  });
  /** The tabs that are out of sight, or stand there only in part. */
  const [out, setOut] = useState(""), rest = narrow ? [] : tabs.filter(({ tab }) => out.split("\n").includes(tab.id));
  const measure = (): void => {
    const on = row.current!, { left, right } = on.getBoundingClientRect(), button = on.parentElement!.querySelector<HTMLElement>("[data-rest]")?.offsetWidth ?? 0;
    // with room for all, but for the button that lists them, none is missing
    setOut(on.scrollWidth <= on.clientWidth + button ? "" : [...on.children].filter((tab) => { const at = tab.getBoundingClientRect(); return at.left < left - 2 || at.right > right + 2; }).map((tab) => (tab as HTMLElement).dataset["tab"]).join("\n"));
  };
  useEffect(measure);
  /** Somebody has moved the row away from the open tab. Until then that stays in sight, also when the row gets less room or another order. */
  const looks = useRef(false), /** The tab that has the focus was given another place by the keys, and is followed there. */ byKeys = useRef(false), order = tabs.map(({ tab }) => tab.id).join();
  const bring = (tab = row.current!.querySelector("[data-on]")): void => { tab?.scrollIntoView({ block: "nearest", inline: "nearest" }); };
  useEffect(() => { looks.current = false; bring(); }, [pane.id]);
  useEffect(() => { bring((byKeys.current ? row.current!.querySelector("[data-tab]:focus-within") : null) ?? (looks.current ? null : undefined)); byKeys.current = false; }, [order]);
  useEffect(() => {
    const on = row.current!, stop = new AbortController(), { signal } = stop;
    let width = 0;
    const sizes = new ResizeObserver(() => {
      const { left, right } = on.getBoundingClientRect(), before = left + width + 1;
      width = on.clientWidth;
      // what stands beside the row takes room of it, be it for a longer number: the last tab that was in sight is not cut
      if (on.scrollLeft > 0) bring([...on.children].findLast((tab) => { const at = tab.getBoundingClientRect(); return at.right > right + 1 && at.right <= before; }) ?? null);
      if (!looks.current) bring();
      measure();
    });
    sizes.observe(on);
    on.addEventListener("scroll", () => {
      const open = on.querySelector("[data-on]")?.getBoundingClientRect(), { left, right } = on.getBoundingClientRect();
      if (open && on.clientWidth === width) looks.current = open.left < left - 2 || open.right > right + 2;
      measure();
    }, { signal, passive: true });
    // a mouse has a wheel that goes up and down. What goes sideways too comes from a trackpad, and the browser follows that by itself
    on.addEventListener("wheel", (event) => {
      if (event.ctrlKey || event.deltaX !== 0 || on.scrollWidth <= on.clientWidth) return;
      event.preventDefault();
      on.scrollLeft += event.deltaY * [1, 20, on.clientWidth][event.deltaMode]!;
    }, { signal, passive: false });
    return () => { stop.abort(); sizes.disconnect(); };
  }, []);
  const put = useRef<(tab: string, before: string | null, keys: boolean) => void>(undefined);
  put.current = (tab, before, keys) => {
    const others = stand.flatMap(({ id }) => id === tab ? [] : id), at = before === null ? others.length : others.indexOf(before), now = [...others.slice(0, at), tab, ...others.slice(at)].map((id) => `${pc.address} ${id}`);
    const over = (): void => give((last) => last === now ? [] : last);
    byKeys.current = keys;
    give(now);
    // one after the other, as each goes on from the one before. The PC tells the order beside its answer, and maybe a moment after it
    asked.current = asked.current.then(async () => { if (await layout.change({ do: "place_tab", tab, before })) setTimeout(over, 1_000); else over(); });
  };
  useEffect(() => part?.orders(row.current!, layout.may && ((...given) => put.current!(...given))), [part, layout.may]);
  return (
    <nav className="flex bg-chrome max-wide:flex-none max-wide:border-b max-wide:border-line wide:items-center" aria-label={workspace.name}>
      <div ref={row} onPointerEnter={useOrder.want} onFocus={useOrder.want} className="flex min-w-0 gap-1 overflow-x-auto [scrollbar-width:none] max-wide:px-safe-3">
        {tabs.map(({ tab, ids, on, panes, front, agent, label, sign }) => {
          const key = `tab:${tab.id}`, named = layout.naming === key;
          const choices: Choice[] = [
            ...narrow && panes.length > 1 ? panes.map((one, at): Choice => ({ icon: SquareTerminal, label: one.title, hint: `${at + 1}/${panes.length}`, href: linkTo(pc, one.id), replace: true })) : [],
            ...layout.may ? [
              { icon: Pencil, label: t.renameTab, act: () => layout.name(key) },
              ...narrow || tab.fixed ? [] : splits(front.id, layout),
              ...narrow && panes.length > 1 ? [{ icon: X, label: t.closePane, act: () => layout.close(tab, front.id) }] : [],
              { icon: X, label: t.closeTab, act: () => layout.close(tab) },
            ] : [],
          ];
          return (
            <div key={`${pc.address} ${tab.id}`} ref={joins} data-on={on || undefined} data-tab={tab.id} data-fixed={tab.fixed}
              data-menu={layout.may ? key : undefined}
              className={`group relative flex h-11 max-w-56 flex-none items-center text-sm text-dim data-drawn:opacity-55 data-on:bg-tab data-on:font-semibold data-on:text-strong data-line:before:absolute data-line:before:inset-y-1 data-line:before:w-0.5 data-line:before:bg-accent data-[line=after]:before:right-0 data-[line=before]:before:left-0 wide:h-7.25 wide:min-w-30 wide:rounded-sm wide:border wide:border-transparent wide:tracking-tight wide:hover:bg-row-hover wide:data-on:border-hair-strong wide:data-on:shadow-edge ${named ? "" : "wide:shrink"}`}>
              {named ? <span className="flex w-40 px-1.5"><Naming label={t.renameTab} name={label} onName={(name) => { layout.name(null); if (name) void layout.change({ do: "name_tab", tab: tab.id, name }); }} /></span> : <>
                <a href={linkTo(pc, front.id)} data-replace title={narrow ? undefined : label} aria-current={on ? "page" : undefined} onMouseDown={(event) => { if (event.button !== 1) event.preventDefault(); }} onDoubleClick={layout.may ? () => layout.name(key) : undefined}
                  // the second press of a double one could close the next tab. Linux pastes with this button into what has the focus, which is this link by then
                  onAuxClick={layout.may ? (event) => { if (event.button !== 1) return; event.preventDefault(); if (event.detail < 2) layout.close(tab); } : undefined} className="flex h-full min-w-0 flex-1 items-center gap-1 pl-2 wide:gap-1.5">
                  {agent ? <Mark agent={agent.agent} size={14} /> : !narrow && <Terminal size={14} className="flex-none" aria-hidden />}<span className="truncate">{label}</span>
                  {panes.length > 1 && <small className="flex-none text-xs font-normal text-dim tabular-nums">{ids.indexOf(front.id) + 1}/{ids.length}</small>}
                  <span className="grid flex-none place-items-center empty:hidden wide:ml-auto">{sign}</span>
                </a>
                {choices.length > 0 && (!narrow || on) && <span className="flex-none wide:-mr-1 wide:w-0 wide:overflow-hidden wide:group-hover:w-auto wide:focus-within:w-auto wide:has-aria-expanded:w-auto"><More label={t.tabActions(label)} head={narrow ? label : undefined} choices={choices} trigger={<Ellipsis size={14} />} look={SMALL} /></span>}
                {layout.may && !narrow && on && <button type="button" className={SMALL} aria-label={t.closeTab} title={t.closeTab} onClick={() => layout.close(tab)}><X size={14} /></button>}
                {!(on && layout.may) && <span className="w-2 flex-none" />}
              </>}
            </div>
          );
        })}
      </div>
      {layout.may && <button type="button" className={`${TOOL} wide:ml-1 wide:size-7.25`} aria-label={t.newTab} title={t.newTab} onMouseDown={(event) => event.preventDefault()} onClick={() => void layout.change({ do: "new_tab", workspace: workspace.id })}><Plus size={16} /></button>}
      {rest.length > 0 && <span data-rest className="flex-none"><More label={t.moreTabs(rest.length)} look="flex h-7.25 flex-none items-center gap-0.5 rounded-sm px-1.5 text-xs text-dim tabular-nums hover:bg-hover hover:text-strong aria-expanded:bg-hover touch:h-11" trigger={<><ChevronDown size={14} />{rest.length}</>}
        choices={rest.map(({ front, agent, label, sign, on }): Choice => ({ icon: agent ? () => <Mark agent={agent.agent} size={16} /> : Terminal, label, sign, ...on ? { on, act: () => bring() } : { href: linkTo(pc, front.id), replace: true } }))} /></span>}
    </nav>
  );
}

export const splits = (pane: string, layout: Layout): Choice[] => [
  { icon: Columns2, label: t.splitRight, act: () => void layout.change({ do: "split", pane, to: "right" }) },
  { icon: Rows2, label: t.splitDown, act: () => void layout.change({ do: "split", pane, to: "down" }) },
];
