import { ChevronLeft, ExternalLink, Folder as FolderIcon, FolderOpen, History } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { type Agents, type Change, Changed, type Conversations, Failure, type Folder, type Workspace } from "../protocol/v1.ts";
import { nameOf, read } from "./box/files.ts";
import { ROW } from "./box/frame.tsx";
import { cameFrom, go } from "./go.ts";
import type { ScreenProps } from "./main.tsx";
import { Mark, TOOL, useNow } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { linkTo, paneOf, panesOf, pcOf, workspacesOf } from "./pcs.ts";
import { recall, remember } from "./remember.ts";
import { age, t } from "./words.ts";
import { viewed } from "./workspaces.ts";

/** The agent that was started last on this device, by its id; "" for a plain terminal. */
const AGENT = "ovis:next-agent";
type Earlier = Conversations["conversations"][number];

const FIELD = "h-10 w-full rounded-md border border-line-strong bg-input px-3 text-text outline-none focus:border-accent touch:h-11 touch:text-lg";

/** New work: an agent, or a plain terminal, in a workspace of its own in some folder, or in a new tab of the workspace its address names. */
export function NewWork({ pcs, at, covered }: ScreenProps) {
  const [address, setAddress] = useState(at["pc"] !== undefined ? `/pc/${encodeURIComponent(at["pc"])}` : at["workspace"] !== undefined ? "" : null);
  // a PC this device may only watch starts nothing for it
  const may = pcs.filter(({ watch }) => !watch), pc = may.find((one) => one.address === address), workspace = pc && workspacesOf(pc).find(({ id }) => id === at["workspace"]);
  const named = at["workspace"] === undefined || workspace;
  // where nobody chose it is the first one, and stays that one: when it is gone somebody has to choose
  if (address === null && may[0]) setAddress(may[0].address);
  const choice = at["workspace"] === undefined && may.length > (pc ? 1 : 0) && <Field label={t.pc}><div className="flex flex-wrap gap-2" role="group" aria-label={t.pc}>
    {may.map((one) => <button key={one.address} type="button" aria-pressed={one === pc} className={CHOICE} onClick={() => setAddress(one.address)}>{pcOf(one)?.name ?? one.address}</button>)}
  </div></Field>;
  return (
    <main className="flex h-full min-w-0 flex-col bg-panel">
      <header className="flex-none border-b border-hair bg-chrome pt-safe">
        <div className="flex h-12.75 items-center gap-1 px-safe-3 wide:h-10.25">
          <a className={TOOL} href={cameFrom() ?? "/next/"} aria-label={t.back} title={t.back}><ChevronLeft size={20} /></a>
          <h1 className="min-w-0 truncate font-semibold tracking-tight text-strong">{workspace ? t.newIn(workspace.name) : t.newWork}</h1>
        </div>
      </header>
      {pc && named ? <Form key={pc.address} pc={pc} workspace={workspace} covered={covered}>{choice}</Form>
        : choice && pcs[0]!.seen !== null ? <div className="mx-auto w-full max-w-176 px-safe-4 py-5">{choice}</div>
        : <p className="m-auto p-8 text-center text-dim">{pcs[0]!.seen === null ? t.connecting : pc || may.length === pcs.length ? t.goneWorkspace : t.onlyWatches}</p>}
    </main>
  );
}

const CHOICE = "flex min-h-9 max-w-full items-center gap-2 rounded-md border border-line px-3 text-sm hover:bg-hover aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:text-strong touch:min-h-11";

const Field = ({ label, children }: { label: string; children: ReactNode }) => <section className="flex min-w-0 flex-col gap-2"><h2 className="text-sm text-dim">{label}</h2>{children}</section>;

function Form({ pc, workspace, covered, children }: { pc: PcView; workspace: Workspace | undefined; covered: boolean; children: ReactNode }) {
  const known = recent(pc);
  const [folder, setFolder] = useState(workspace ? workFolder(pc, workspace) : known[0] ?? "~"), [browsing, setBrowsing] = useState(false);
  const agents = useAnswer<Agents>(pc, "/v1/agents")?.agents ?? null, [picked, setPicked] = useState(() => recall(AGENT));
  // the one that was started last may not be on this PC; null until that is known
  const agent = picked === "" ? "" : agents === null ? null : agents.some(({ id }) => id === picked) ? picked : agents[0]?.id ?? "";
  const [state, setState] = useState<null | "sending" | { pane: string } | { failed: string; unsure?: boolean }>(null);
  const live = pc.connection === "live", failed = state !== null && typeof state === "object" && "failed" in state ? state : null, starting = state !== null && !failed;
  const made = state !== null && typeof state === "object" && "pane" in state ? state.pane : null, stands = made !== null && paneOf(pc, made) !== undefined;
  // the terminal is shown as soon as the PC tells of it, but not to somebody who has left
  useEffect(() => { if (stands && !covered) go(linkTo(pc, made!), true); });
  // one that ended at once is never told of
  useEffect(() => {
    if (made === null || stands || !live) return;
    const timer = setTimeout(() => setState({ failed: t.startedAndGone, unsure: true }), 10_000);
    return () => clearTimeout(timer);
  }, [made, stands, live]);

  const start = async (earlier?: Earlier): Promise<void> => {
    const chosen = earlier ? { agent: earlier.agent.id, resume: earlier.resume } : agent ? { agent } : undefined;
    const change: Change = { ...workspace ? { do: "new_tab", workspace: workspace.id, ...folder ? { folder } : {} } : { do: "new_workspace", folder }, ...chosen ? { start: chosen } : {} };
    setState("sending");
    if (!earlier) remember(AGENT, agent!);
    try {
      const answer = await fetch(`${pc.address}/v1/layout`, { method: "POST", body: JSON.stringify(change) }), said: unknown = await answer.json().catch(() => null);
      if (answer.ok) return setState({ pane: Changed.parse(said).pane ?? "" });
      const why = Failure.safeParse(said).data?.error.message;
      if (why !== undefined) return setState({ failed: why });
      // it is not the PC that says no, but what stands before it that got no answer
      throw new Error(String(answer.status));
    } catch { setState({ failed: t.maybeStarted, unsure: true }); }
  };

  return (
    <form className="flex min-h-0 flex-1 flex-col" onSubmit={(event) => { event.preventDefault(); void start(); }}>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <fieldset disabled={starting} className="mx-auto flex max-w-176 min-w-0 flex-col gap-6 px-safe-4 py-5">
          {children}
          {!workspace && <Field label={t.folder}>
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
          {live && <Talks pc={pc} folder={folder} onPick={(earlier) => void start(earlier)} />}
        </fieldset>
      </div>
      <footer className="flex-none border-t border-hair bg-chrome pb-safe">
        <div className="mx-auto flex max-w-176 items-center gap-3 px-safe-4 py-2.5">
          <p className="min-w-0 flex-1 text-sm text-dim" role="status">{starting ? t.starting : failed ? <span className="text-blocked">{failed.failed}</span> : !live && t.noConnection}</p>
          <button type="submit" className="h-9 flex-none rounded-md bg-primary px-5 text-sm font-semibold text-on-primary disabled:opacity-50 touch:h-11" disabled={starting || !live || (!folder && !workspace) || agent === null}>{failed?.unsure ? t.startAnyway : t.start}</button>
        </div>
      </footer>
    </form>
  );
}

/** Where a workspace works; "" where neither it nor a terminal in it says so. */
const workFolder = (pc: PcView, workspace: Workspace): string => workspace.folder ?? panesOf(pc, workspace)[0]?.folder ?? "";

/** The folders that are open on a PC, the one that was looked at last first. */
function recent(pc: PcView): string[] {
  const seen = viewed(), rank = (panes: readonly string[]): number => { const at = seen.findIndex((key) => panes.some((pane) => key === `${pc.address}|${pane}`)); return at < 0 ? seen.length : at; };
  const all = workspacesOf(pc).map((one) => ({ folder: workFolder(pc, one), rank: rank(one.panes) })).sort((a, b) => a.rank - b.rank);
  return [...new Set(all.flatMap(({ folder }) => folder ? [folder] : []))];
}

/** What a PC answers, and again once it is connected or `fresh` is another; null until then. */
function useAnswer<T>(pc: PcView, path: string | null, fresh = ""): T | null {
  const [answer, setAnswer] = useState<{ path: string; value: T } | null>(null), [lost, setLost] = useState(0), live = pc.connection === "live";
  useEffect(() => {
    if (path === null || !live) return;
    const stop = new AbortController(), again = (): void => { if (!stop.signal.aborted) timer = setTimeout(() => setLost((times) => times + 1), 3_000); };
    // somebody may still be typing it
    let timer = setTimeout(() => {
      fetch(pc.address + path, { signal: stop.signal }).then(async (got) => { if (got.ok) setAnswer({ path, value: await got.json() as T }); else if (got.status >= 500) again(); }).catch(again);
    }, answer ? 300 : 0);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [pc.address, path, fresh, live, lost]);
  return answer?.path === path ? answer!.value : null;
}

/** What was talked about in this folder before: a tap goes on with it, or to where it is open. */
function Talks({ pc, folder, onPick }: { pc: PcView; folder: string; onPick: (earlier: Earlier) => void }) {
  const now = useNow(60_000), [all, setAll] = useState(false);
  // where one is open changes with the panes
  const panes = [...pc.entities.values()].flatMap((one) => one.kind === "pane" ? [`${one.id} ${one.agent?.id}`] : []).join();
  const found = useAnswer<Conversations>(pc, folder ? `/v1/conversations?${new URLSearchParams({ folder })}` : null, panes)?.conversations ?? [];
  if (found.length === 0) return null;
  return <Field label={t.goOnWith}><ul className="flex flex-col">
    {(all ? found : found.slice(0, 6)).map((one) => {
      const inside = <><Mark agent={one.agent} tint="text-text" /><span className="min-w-0 flex-1 truncate">{one.title}</span><small className="flex-none text-xs text-dim">{one.pane === null ? age(now - one.at) : t.openNow}</small>{one.pane === null ? <History size={14} className="flex-none text-dim" /> : <ExternalLink size={14} className="flex-none text-dim" />}</>;
      return <li key={`${one.agent.id} ${one.resume}`}>{one.pane === null ? <button type="button" className={`${ROW} pl-2`} onClick={() => onPick(one)}>{inside}</button> : <a className={`${ROW} pl-2`} href={linkTo(pc, one.pane)} data-replace>{inside}</a>}</li>;
    })}
    {!all && found.length > 6 && <li><button type="button" className={`${ROW} pl-2 text-dim`} onClick={() => setAll(true)}>{t.showMore(found.length - 6)}</button></li>}
  </ul></Field>;
}

/** The folders in a folder: a tap goes into one, which is then the one that is meant. */
function Browse({ pc, at, onPick }: { pc: PcView; at: string; onPick: (folder: string) => void }) {
  const [{ of, folder }, setFolder] = useState<{ of: string; folder: Folder | null }>({ of: at, folder: null }), [why, setWhy] = useState<string | null>(null), live = pc.connection === "live";
  useEffect(() => {
    const stop = new AbortController(), timer = setTimeout(() => {
      read(pc.address, null, at || "~", stop.signal).then((opened) => {
        setWhy(opened.kind === "folder" ? null : opened.kind === "none" ? opened.why : "no_folder");
        if (opened.kind === "folder") setFolder({ of: at, folder: opened.folder });
      }, () => { if (!stop.signal.aborted) setWhy("connection"); });
    }, folder ? 200 : 0);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [pc.address, at, live]);
  // a name on Linux may hold a `\`
  const windows = folder !== null && /^(?:[a-z]:|\\\\)/i.test(folder.path), slash = windows ? "\\" : "/";
  const above = folder && (windows ? /^(.*[\\/])[^\\/]+[\\/]?$/ : /^(.*\/)[^/]+\/?$/).exec(folder.path)?.[1];
  // those of the folder before go nowhere while the next one is on its way
  return <fieldset disabled={of !== at} className="max-h-72 overflow-y-auto overscroll-contain rounded-md border border-line p-1">
    {why && <p className="p-2 text-sm text-dim" role="alert">{t.noFile[why as keyof typeof t.noFile] ?? t.noFile.failed}</p>}
    {!why && folder && <>
      {above && <button type="button" className={`${ROW} pl-2 text-dim`} onClick={() => onPick(above.length > 1 && !/^[a-z]:\\$/i.test(above) ? above.slice(0, -1) : above)}><FolderIcon size={16} className="flex-none" />{t.folderAbove}</button>}
      {folder.entries.filter((entry) => entry.folder && !entry.name.startsWith(".")).map(({ name }) => <button key={name} type="button" className={`${ROW} pl-2`} onClick={() => onPick(`${folder.path.replace(windows ? /[\\/]$/ : /\/$/, "")}${slash}${name}`)}><FolderIcon size={16} className="flex-none text-dim" /><span className="truncate">{name}</span></button>)}
      {folder.cut && <p className="p-2 text-sm text-dim">{t.andMore}</p>}
    </>}
  </fieldset>;
}
