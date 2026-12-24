import { ChevronDown, ChevronRight, Ellipsis, Eye, EyeOff, FilePlus, FileText, Folder as FolderIcon, FolderOpen, FolderPlus, Link, Search } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import type { Folder } from "../../protocol/v1.ts";
import { copy } from "../copy.ts";
import { composes } from "../keys.ts";
import { go } from "../go.ts";
import { keep } from "../kept.ts";
import { More } from "../more.tsx";
import { t } from "../words.ts";
import { editOf, folderOf, linkToFile, MOST_NAMED, make, nameOf, namedIn, read } from "./files.ts";
import { type BoxProps, Frame, ROW } from "./frame.tsx";

/** How somebody left a folder: a file was opened from it, and they come back. */
interface View { words: string; hidden: boolean; /** The folders that stand open in it, the one opened last at the end. */ open: readonly string[] }
const views = new Map<string, View>();

const why = (code: string): string => t.noFile[code as keyof typeof t.noFile] ?? t.noFile.failed;
const startsWithDot = (path: string): boolean => path.split("/").some((name) => name.startsWith("."));
const joined = (folder: string, path: string): string => `${folder.replace(/[\\/]$/, "")}${folder.includes("\\") ? "\\" : "/"}${path}`;

/** The files of a folder, each folder in it opens in its place; those of a name that is typed, from all folders below it. `again` reads it anew. */
export function FolderBox({ pc, pane, ends, folder, takes, again }: BoxProps & { folder: Folder; /** New ones may be made in it. */ takes: boolean; again: () => void }) {
  const key = `${pc.address}|${folder.path}`, [view, setView] = useState<View>(() => views.get(key) ?? { words: "", hidden: false, open: [] });
  const change = (more: Partial<View>): void => { const next = { ...view, ...more }; views.set(key, next); setView(next); };
  const [naming, setNaming] = useState<"file" | "folder" | null>(null);
  const above = parentOf(folder.path), words = view.words.trim(), found = useRef<HTMLUListElement>(null);
  const turn = (path: string): void => change({ open: view.open.includes(path) ? view.open.filter((other) => other !== path) : [...view.open, path] });
  const name = (what: "file" | "folder"): void => { change({ words: "" }); setNaming(what); };
  /** Where a new one is likely meant: in the folder that was opened last. */
  const last = view.open.at(-1), into = last ? `${last.slice(joined(folder.path, "").length)}${folder.path.includes("\\") ? "\\" : "/"}` : "";
  return <Frame icon={FolderOpen} name={nameOf(folder.path)} {...ends} tools={<More label={t.more} head={folder.path} trigger={<Ellipsis size={18} />} choices={[
    ...takes ? [{ icon: FilePlus, label: t.newFile, act: () => name("file") }, { icon: FolderPlus, label: t.newFolder, act: () => name("folder") }] : [],
    { icon: view.hidden ? EyeOff : Eye, label: view.hidden ? t.hideHidden : t.showHidden, act: () => change({ hidden: !view.hidden }) },
    { icon: Link, label: t.copyPath, act: () => void copy(folder.path) },
  ]} />}>
    <div className="flex-none px-safe-2 pt-2"><label className="flex h-8 items-center gap-2 rounded-md border border-hair-strong bg-input px-2 text-dim focus-within:border-accent touch:h-11"><Search size={16} className="flex-none" />
      <input type="search" value={view.words} aria-label={t.findFile} placeholder={t.findFile} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="go" className="min-w-0 flex-1 bg-transparent text-sm text-text outline-none touch:text-lg"
        onChange={({ target }) => { setNaming(null); change({ words: target.value }); }}
        onKeyDown={({ key, nativeEvent }) => { if (key === "Enter" && !composes(nativeEvent)) found.current?.querySelector("a")?.click(); }} />
    </label></div>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-safe-2 py-2 pb-safe">
      {words ? <Found pc={pc} pane={pane} folder={folder} words={words} hidden={view.hidden} list={found} /> : <>
        {naming && <NewOne key={naming} pc={pc} pane={pane} folder={folder.path} what={naming} into={into} onEnd={(path) => {
          setNaming(null);
          if (!path) return;
          if (naming === "folder") change({ open: [...view.open, path] });
          again();
        }} />}
        {above && <a className={`${ROW} pl-2 text-dim`} href={linkToFile(pc, pane.id, above)}><FolderIcon size={16} className="flex-none" />{t.folderAbove}</a>}
        <Entries pc={pc} pane={pane} folder={folder} depth={0} view={view} turn={turn} />
      </>}
    </div>
  </Frame>;
}

const parentOf = (path: string): string | null => /^(.*[\\/])[^\\/]+[\\/]?$/.exec(path)?.[1] ?? null;
const Line = ({ depth = 0, children }: { depth?: number; children: ReactNode }) => <p className="py-1 text-sm text-dim" style={{ paddingLeft: `${.5 + depth}rem` }}>{children}</p>;

/** What has `words` in its name below the folder, the likeliest first. */
function Found({ pc, pane, folder, words, hidden, list }: Pick<BoxProps, "pc" | "pane"> & { folder: Folder; words: string; hidden: boolean; list: RefObject<HTMLUListElement | null> }) {
  const [found, setFound] = useState<readonly string[] | string | null>(null);
  useEffect(() => {
    const over = new AbortController(), wait = setTimeout(() => void namedIn(pc.address, pane.id, folder.path, words, over.signal).then(setFound, () => { if (!over.signal.aborted) setFound("connection"); }), 150);
    return () => { clearTimeout(wait); over.abort(); };
  }, [pc.address, pane.id, folder, words]);
  if (found === null || typeof found === "string") return <Line>{found === null ? t.opening : why(found)}</Line>;
  const shown = hidden ? found : found.filter((path) => !startsWithDot(path));
  return <>
    {shown.length === 0 && <Line>{t.noneNamed}</Line>}
    <ul ref={list}>{shown.map((path) => <li key={path}><a className={`${ROW} pl-2`} href={linkToFile(pc, pane.id, joined(folder.path, path))} title={path}><FileText size={16} className="flex-none text-dim" /><span className="max-w-full flex-none truncate">{nameOf(path)}</span><small className="min-w-0 truncate text-xs text-dim">{folderOf(path)}</small></a></li>)}</ul>
    {found.length >= MOST_NAMED && <Line>{t.bestNamed(MOST_NAMED)}</Line>}
  </>;
}

/** The name of a new file or folder. `onEnd` is told where a folder was made; a file is opened to be written. */
function NewOne({ pc, pane, folder, what, into, onEnd }: Pick<BoxProps, "pc" | "pane"> & { folder: string; what: "file" | "folder"; into: string; onEnd: (path?: string) => void }) {
  const [name, setName] = useState(into), [state, setState] = useState<"making" | { why: string } | null>(null), label = what === "file" ? t.newFile : t.newFolder;
  async function store(): Promise<void> {
    const path = joined(folder, name.trim().replace(/[\\/]+$/, ""));
    if (state === "making" || !nameOf(name.trim()) || name.trim() === into) return;
    setState("making");
    const made = await make(pc.address, pane.id, path, what === "folder").catch(() => ({ why: "connection" }));
    if ("why" in made) return setState(made);
    if (what === "file") {
      await keep(editOf(pc, pane, path), { tag: made.tag, text: "" }).catch(() => {});
      go(linkToFile(pc, pane.id, path));
    }
    onEnd(path);
  }
  return <form className="mb-1" onSubmit={(event) => { event.preventDefault(); void store(); }}>
    <label className="flex items-center gap-2 pl-2 text-dim">{what === "file" ? <FilePlus size={16} className="flex-none" /> : <FolderPlus size={16} className="flex-none" />}
      <input autoFocus value={name} readOnly={state === "making"} aria-label={label} placeholder={t.nameOfNew} maxLength={1000} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="done"
        className="h-7 min-w-0 flex-1 rounded-sm border border-line-strong bg-input px-1.5 text-sm text-strong outline-none focus:border-accent touch:h-11 touch:text-lg"
        onChange={({ target }) => { setName(target.value); setState(null); }} onKeyDown={(event) => { if (event.key === "Escape" && !composes(event.nativeEvent)) { event.stopPropagation(); onEnd(); } }} onBlur={() => { if (name.trim() === into || !name.trim()) onEnd(); }} />
    </label>
    {state && state !== "making" && <p role="alert" className="py-1 pl-8 text-sm text-blocked">{why(state.why)}</p>}
  </form>;
}

type Tree = Pick<BoxProps, "pc" | "pane"> & { view: View; turn: (path: string) => void; depth: number };

function Entries({ folder: { path, entries, cut }, ...tree }: Tree & { folder: Folder }) {
  const { pc, pane, view, depth } = tree, shown = view.hidden ? entries : entries.filter(({ name }) => !startsWithDot(name));
  if (shown.length === 0 && !cut) return <Line depth={depth}>{t.emptyFolder}</Line>;
  return <ul>{shown.map(({ name, folder }) => {
    const whole = joined(path, name);
    return <li key={name}>{folder ? <Branch {...tree} path={whole} of={entries} /> : <a className={ROW} style={{ paddingLeft: `${.5 + depth}rem` }} href={linkToFile(pc, pane.id, whole)}><i className="w-3.5 flex-none" /><FileText size={16} className="flex-none text-dim" /><span className="truncate">{name}</span></a>}</li>;
  })}{cut && <li><Line depth={depth}>{t.andMore}</Line></li>}</ul>;
}

/** A folder that opens in its place. It is read again whenever the one that has it was: `of` is another then. */
function Branch({ path, of, ...tree }: Tree & { path: string; of: Folder["entries"] }) {
  const { pc, pane, view, turn, depth } = tree, open = view.open.includes(path), [folder, setFolder] = useState<Folder | string | null>(null);
  useEffect(() => {
    if (!open) return;
    const stop = new AbortController();
    read(pc.address, pane.id, path, stop.signal).then((opened) => setFolder(opened.kind === "folder" ? opened.folder : opened.kind === "none" ? opened.why : "failed"), () => { if (!stop.signal.aborted) setFolder("connection"); });
    return () => stop.abort();
  }, [open, pc.address, pane.id, path, of]);
  const Turn = open ? ChevronDown : ChevronRight, Icon = open ? FolderOpen : FolderIcon;
  return <>
    <button type="button" className={ROW} style={{ paddingLeft: `${.5 + depth}rem` }} aria-expanded={open} onClick={() => turn(path)}><Turn size={14} className="flex-none text-dim" /><Icon size={16} className="flex-none text-dim" /><span className="truncate">{nameOf(path)}</span></button>
    {open && (typeof folder === "string" ? <Line depth={depth + 1}>{why(folder)}</Line> : folder && <Entries {...tree} folder={folder} depth={depth + 1} />)}
  </>;
}
