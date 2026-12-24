import { ChevronLeft, ExternalLink, Folder as FolderIcon, FolderOpen, History } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type Agents, type Change, type Conversations, type Folder, type Start, type Workspace } from "../protocol/v1.ts";
import { nameOf, read } from "./box/files.ts";
import { ROW } from "./box/frame.tsx";
import { cameFrom, go } from "./go.ts";
import { change as ask } from "./layout.ts";
import type { ScreenProps } from "./main.tsx";
import { within } from "./outbox.ts";
import { Mark, TOOL, useNow } from "./parts.tsx";
import { isSaid, type PcView } from "./pc.ts";
import { linkTo, ownOf, paneOf, panesOf, shownOf, workspacesOf } from "./pcs.ts";
import { recall, remember } from "./remember.ts";
import { fetch, HOME, isOwn } from "./way.ts";
import { age, t } from "./words.ts";
import { viewed } from "./workspaces.ts";

/** The agent that was started last on this device, by its id; "" for a plain terminal. */
const AGENT = "ovis:next-agent";
type Earlier = Conversations["conversations"][number];
/** How long something is waited for that a PC knows. */
const PATIENCE_MS = 20_000;

const FIELD = "h-10 w-full rounded-md border border-line-strong bg-input px-3 text-text outline-none focus:border-accent touch:h-11 touch:text-lg";

/** New work: an agent, or a plain terminal, in a workspace of its own in some folder, or in a new tab of the workspace its address names. */
export function NewWork({ pcs, at, covered }: ScreenProps) {
  const [address, setAddress] = useState(at["pc"] || at["workspace"] !== undefined ? at["pc"]! : null);
  // nothing starts for a device that may only watch
  const may = ownOf(pcs).watch ? [] : pcs.filter(({ watch }) => !watch), shown = shownOf(may), pc = may.find((one) => one.address === address), workspace = pc && workspacesOf(pc).find(({ id }) => id === at["workspace"]);
  const named = at["workspace"] === undefined || workspace;
  // where nobody chose it is the one this address is of, or else the first one, and stays that one: when it is gone somebody has to choose
  const there = shown.filter((one) => !isSaid(one)), first = there.find((one) => isOwn(one.address)) ?? there[0] ?? shown[0];
  if (address === null && first) setAddress(first.address);
  // one that is off, or whose Ovis is too old for this, is not offered, but whoever had chosen it keeps what they wrote
  const offered = may.filter((one) => one === pc || (shown.includes(one) && !isSaid(one)));
  // the only one there is needs no name, but one that stands in for a PC that is off or hidden does
  const choice = at["workspace"] === undefined && offered.length > 0 && (!pc || may.length > 1) && <Field label={t.pc}><div className="flex flex-wrap gap-2" role="group" aria-label={t.pc}>
    {offered.map((one) => <button key={one.address} type="button" aria-pressed={one === pc} className={CHOICE} onClick={() => setAddress(one.address)}>{one.name || one.address}</button>)}
  </div></Field>;
  return (
    <main className="flex h-full min-w-0 flex-col bg-panel">
      <header className="flex-none border-b border-hair bg-chrome pt-safe">
        <div className="flex h-12.75 items-center gap-1 px-safe-3 wide:h-10.25">
          <a className={TOOL} href={cameFrom() ?? `${HOME}/`} aria-label={t.back} title={t.back}><ChevronLeft size={20} /></a>
          <h1 className="min-w-0 truncate font-semibold tracking-tight text-strong">{workspace ? t.newIn(workspace.name) : t.newWork}</h1>
        </div>
      </header>
      {/* its folders are known once it has told them */ pc && pc.seen !== null && named ? <Form key={pc.address} pc={pc} workspace={workspace} covered={covered} earlier={at["earlier"] !== undefined}>{choice}</Form>
        : choice && pcs[0]!.seen !== null ? <div className="mx-auto w-full max-w-176 px-safe-4 py-5">{choice}</div>
        : <p className="m-auto p-8 text-center text-dim">{pcs[0]!.seen === null || pc?.seen === null ? t.connection.connecting : pc || may.length === pcs.length ? t.goneWorkspace : t.onlyWatches}</p>}
    </main>
  );
}

const CHOICE = "flex min-h-9 max-w-full items-center gap-2 rounded-md border border-line px-3 text-sm hover:bg-hover aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:text-strong touch:min-h-11";

const Field = ({ label, children }: { label: string; children: ReactNode }) => <section className="flex min-w-0 flex-col gap-2"><h2 className="text-sm text-dim">{label}</h2>{children}</section>;

function Form({ pc, workspace, covered, earlier, children }: { pc: PcView; workspace: Workspace | undefined; covered: boolean; /** Somebody came for a conversation there was before. */ earlier: boolean; children: ReactNode }) {
  const known = recent(pc);
  const [folder, pickFolder] = useState(workspace ? workFolder(pc, workspace) : known[0] ?? "~"), [browsing, setBrowsing] = useState(false);
  const agents = useAnswer<Agents>(pc, "/v1/agents")?.agents ?? null, [picked, pickAgent] = useState(() => recall(AGENT));
  // the one that was started last may not be on this PC; null until that is known
  const agent = picked === "" ? "" : agents === null ? null : agents.some(({ id }) => id === picked) ? picked : agents[0]?.id ?? "";
  // `maybe`: what nobody answered for. It is begun once more only as it was, and by somebody who was told
  const [state, setState] = useState<{ sending?: true; pane?: string; failed?: string; maybe?: Change }>({});
  const { pane: made = null, failed, maybe } = state, starting = state.sending || (made !== null && pc.connection === "live"), stands = made !== null && paneOf(pc, made) !== undefined;
  const live = pc.connection === "live", choose = <T,>(before: T, pick: (value: T) => void) => (value: T): void => { pick(value); if (value !== before) setState({}); }, setFolder = choose(folder, pickFolder), setPicked = choose(agent, pickAgent);
  // the terminal is shown as soon as the PC tells of it, but not to somebody who has left: they find it in the list
  useEffect(() => { if (made !== null && covered) setState({}); else if (stands) go(linkTo(pc, made!), true); });
  // one that ended at once is never told of
  useEffect(() => {
    if (made === null || stands || !live) return;
    const timer = setTimeout(() => setState({ failed: t.startedAndGone }), 10_000);
    return () => clearTimeout(timer);
  }, [made, stands, live]);

  const start = async (change: Change): Promise<void> => {
    setState({ sending: true });
    // what may have been started once may be so still, whatever comes of this
    const again = change === maybe ? { maybe } : {}, wanted = resumed(change), path = talksIn(folder);
    // it may be open by now, where another device went on with it or an agent changed to it
    const talks = wanted && path ? await get<Conversations>(pc, path).catch(() => null) : { conversations: [] };
    if (!talks) return setState({ failed: t.connection.lost, ...again });
    const open = talks.conversations.find((one) => one.pane !== null && keyOf(one) === wanted);
    if (open) return setState({ pane: open.pane! });
    const outcome = await ask(pc.address, change);
    setState("unsure" in outcome ? { failed: t.maybeStarted, maybe: change } : "failed" in outcome ? { ...outcome, ...again } : { pane: outcome.pane ?? "" });
  };
  const begin = (chosen: Start | undefined): void => void start({ ...workspace ? { do: "new_tab", workspace: workspace.id, ...folder ? { folder } : {} } : { do: "new_workspace", folder }, ...chosen ? { start: chosen } : {} });
  // terminals that are in no workspace have no folder in common
  const asks = workspace?.folder === undefined;

  return (
    <form className="flex min-h-0 flex-1 flex-col" onSubmit={(event) => {
      event.preventDefault();
      if (maybe) return void start(maybe);
      remember(AGENT, agent!);
      begin(agent ? { agent } : undefined);
    }}>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <fieldset disabled={starting} className="mx-auto flex max-w-176 min-w-0 flex-col gap-6 px-safe-4 py-5">
          {children}
          {asks && <Field label={t.folder}>
            <div className="flex gap-2">
              <input className={`${FIELD} font-mono text-sm`} value={folder} aria-label={t.folder} required onChange={({ target }) => setFolder(target.value)} autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false} />
              <button type="button" className={`${CHOICE} flex-none`} aria-pressed={browsing} onClick={() => setBrowsing(!browsing)}><FolderOpen size={16} />{t.browse}</button>
            </div>
            {browsing ? <Browse pc={pc} at={folder} onPick={setFolder} />
              : known.length > 1 && <ul className="flex flex-wrap gap-2" aria-label={t.recentFolders}>{known.slice(0, 6).map((one) => <li key={one} className="min-w-0"><button type="button" title={one} aria-pressed={one === folder} className={CHOICE} onClick={() => setFolder(one)}><FolderIcon size={14} className="flex-none text-dim" /><span className="truncate">{nameOf(one)}</span></button></li>)}</ul>}
          </Field>}
          <Field label={t.agent}>
            <div className="grid grid-cols-2 gap-2 wide:grid-cols-3" role="group" aria-label={t.agent}>
              {agents === null && <p className="col-span-full text-sm text-dim">{t.lookingForAgents}</p>}
              {agents?.map((one) => <button key={one.id} type="button" aria-pressed={one.id === agent} className={CHOICE} onClick={() => setPicked(one.id)}><Mark agent={one} tint="text-text" /><span className="truncate">{one.name}</span></button>)}
              <button type="button" aria-pressed={agent === ""} className={CHOICE} onClick={() => setPicked("")}><Mark agent={null} /><span className="truncate">{t.onlyTerminal}</span></button>
            </div>
          </Field>
          {live && <Talks pc={pc} folder={folder} maybe={maybe} sought={earlier} onPick={({ agent, resume }) => begin({ agent: agent.id, resume })} />}
        </fieldset>
      </div>
      <footer className="flex-none border-t border-hair bg-chrome pb-safe">
        <div className="mx-auto flex max-w-176 items-center gap-3 px-safe-4 py-2.5">
          <p className="min-w-0 flex-1 text-sm text-dim" role="status">{starting ? t.starting : failed ? <span className="text-blocked">{failed}</span> : !live && t.connection[pc.connection]}</p>
          <button type="submit" className="h-9 flex-none rounded-md bg-primary px-5 text-sm font-semibold text-on-primary disabled:opacity-50 touch:h-11" disabled={starting || !live || (!folder && asks) || agent === null}>{maybe ? t.startAnyway : t.start}</button>
        </div>
      </footer>
    </form>
  );
}

const looked = (pc: PcView, panes: readonly string[]): number => { const seen = viewed(), at = seen.findIndex((key) => panes.some((pane) => key === `${pc.address}|${pane}`)); return at < 0 ? seen.length : at; };
/** Where a workspace works, or the terminal in it that was looked at last; "" where neither says so. */
const workFolder = (pc: PcView, workspace: Workspace): string => workspace.folder ?? panesOf(pc, workspace).sort((a, b) => looked(pc, [a.id]) - looked(pc, [b.id]))[0]?.folder ?? "";

/** The folders that are open on a PC, the one that was looked at last first. */
function recent(pc: PcView): string[] {
  const all = workspacesOf(pc).map((one) => ({ folder: workFolder(pc, one), rank: looked(pc, one.panes) })).sort((a, b) => a.rank - b.rank);
  return [...new Set(all.flatMap(({ folder }) => folder ? [folder] : []))];
}

/** One question to a PC, which is lost rather than waited for without end. */
async function get<T>(pc: PcView, path: string, left?: AbortSignal): Promise<T | null> {
  const got = await fetch(pc.address + path, { signal: within(PATIENCE_MS, left) });
  if (got.status >= 500) throw new Error(String(got.status));
  return got.ok ? await got.json() as T : null;
}

/** What a PC answers, and again once it is connected or `fresh` is another; null until then. */
function useAnswer<T>(pc: PcView, path: string | null, fresh = ""): T | null {
  const [answer, setAnswer] = useState<{ path: string; value: T } | null>(null), [lost, setLost] = useState(0), live = pc.connection === "live";
  useEffect(() => {
    if (path === null || !live) return;
    const stop = new AbortController(), again = (): void => { if (!stop.signal.aborted) timer = setTimeout(() => setLost((times) => times + 1), 3_000); };
    // somebody may still be typing it
    let timer = setTimeout(() => {
      get<T>(pc, path, stop.signal).then((value) => { if (value) setAnswer({ path, value }); }, again);
    }, answer ? 300 : 0);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [pc.address, path, fresh, live, lost]);
  return answer?.path === path ? answer!.value : null;
}

const keyOf = ({ agent, resume }: Earlier): string => `${agent.id} ${resume}`;
/** The earlier conversation a change goes on with. */
const resumed = (change: Change): string | null => "start" in change && change.start?.resume !== undefined ? `${change.start.agent} ${change.start.resume}` : null;
const talksIn = (folder: string): string | null => folder ? `/v1/conversations?${new URLSearchParams({ folder })}` : null;

/** What was talked about in this folder before: a tap goes on with it, or to where it is open. */
function Talks({ pc, folder, maybe, sought, onPick }: { pc: PcView; folder: string; sought: boolean; /** What may have been started already. */ maybe: Change | undefined; onPick: (earlier: Earlier) => void }) {
  const now = useNow(60_000), [all, setAll] = useState(false);
  // where one is open changes with the panes
  const panes = [...pc.entities.values()].flatMap((one) => one.kind === "pane" ? [`${one.id} ${one.agent?.id}`] : []).join();
  const answer = useAnswer<Conversations>(pc, talksIn(folder), panes), found = answer?.conversations ?? [], list = useRef<HTMLUListElement>(null), some = found.length > 0;
  // who came for them sees them, below however many agents
  useEffect(() => { if (sought && some) list.current?.parentElement?.scrollIntoView({ block: "start" }); }, [sought, some]);
  if (!some) return sought && answer && <Field label={t.goOnWith}><p className="text-sm text-dim">{t.nothingFound}</p></Field>;
  return <Field label={t.goOnWith}><ul ref={list} className="flex flex-col">
    {(all ? found : found.slice(0, 6)).map((one) => {
      const inside = <><Mark agent={one.agent} tint="text-text" /><span className="min-w-0 flex-1 truncate">{one.title}</span><small className="flex-none text-xs text-dim">{one.pane === null ? age(now - one.at) : t.openNow}</small>{one.pane === null ? <History size={14} className="flex-none text-dim" /> : <ExternalLink size={14} className="flex-none text-dim" />}</>;
      return <li key={keyOf(one)}>{one.pane === null ? <button type="button" className={`${ROW} pl-2 disabled:opacity-50`} disabled={maybe && keyOf(one) === resumed(maybe)} onClick={() => onPick(one)}>{inside}</button> : <a className={`${ROW} pl-2`} href={linkTo(pc, one.pane)} data-replace>{inside}</a>}</li>;
    })}
    {!all && found.length > 6 && <li><button type="button" className={`${ROW} pl-2 text-dim`} onClick={() => setAll(true)}>{t.showMore} +{found.length - 6}</button></li>}
  </ul></Field>;
}

/** The folders in a folder: a tap goes into one, which is then the one that is meant. */
function Browse({ pc, at, onPick }: { pc: PcView; at: string; onPick: (folder: string) => void }) {
  const [{ of, folder }, setFolder] = useState<{ of: string; folder: Folder | null }>({ of: at, folder: null }), [why, setWhy] = useState<string | null>(null), live = pc.connection === "live";
  useEffect(() => {
    const stop = new AbortController(), timer = setTimeout(() => {
      read(pc.address, null, at || "~", within(PATIENCE_MS, stop.signal)).then((opened) => {
        setWhy(opened.kind === "folder" ? null : opened.kind === "none" ? opened.why : "failed");
        if (opened.kind === "folder") setFolder({ of: at, folder: opened.folder });
      }, () => { if (!stop.signal.aborted) setWhy("connection"); });
    }, folder ? 200 : 0);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [pc.address, at, live]);
  // a name on Linux may hold a `\`
  const windows = folder !== null && /^(?:[a-z]:|\\\\)/i.test(folder.path), slash = windows ? "\\" : "/";
  // out of one that cannot be read too
  const above = folder && (windows ? /^(.*[\\/])[^\\/]+[\\/]?$/ : /^(.*\/)[^/]+\/?$/).exec(why ? at : folder.path)?.[1];
  // those of the folder before go nowhere while the next one is on its way
  return <fieldset disabled={of !== at && !why} className="max-h-72 min-w-0 overflow-y-auto overscroll-contain rounded-md border border-line p-1">
    {why && <p className="p-2 text-sm text-dim" role="status">{t.noFile[why as keyof typeof t.noFile] ?? t.noFile.failed}</p>}
    {above && <button type="button" className={`${ROW} pl-2 text-dim`} onClick={() => onPick(above.length > 1 && !/^[a-z]:\\$/i.test(above) ? above.slice(0, -1) : above)}><FolderIcon size={16} className="flex-none" />{t.folderAbove}</button>}
    {!why && folder && <>
      {folder.entries.filter((entry) => entry.folder && !entry.name.startsWith(".")).map(({ name }) => <button key={name} type="button" className={`${ROW} pl-2`} onClick={() => onPick(`${folder.path.replace(windows ? /[\\/]$/ : /\/$/, "")}${slash}${name}`)}><FolderIcon size={16} className="flex-none text-dim" /><span className="truncate">{name}</span></button>)}
      {folder.cut && <p className="p-2 text-sm text-dim">{t.andMore}</p>}
    </>}
  </fieldset>;
}
