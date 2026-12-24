import { ChevronDown, ChevronRight, FileText, Folder as FolderIcon, FolderOpen } from "lucide-react";
import { useEffect, useState } from "react";
import type { Folder } from "../../protocol/v1.ts";
import { t } from "../words.ts";
import { linkToFile, nameOf, read } from "./files.ts";
import { type BoxProps, Frame, ROW } from "./frame.tsx";

/** The files of a folder, each folder in it opens in its place. */
export function FolderBox({ pc, pane, ends, folder }: BoxProps & { folder: Folder }) {
  const above = parentOf(folder.path);
  return <Frame icon={FolderOpen} name={nameOf(folder.path)} {...ends}>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-safe-2 py-2 pb-safe">
      {above && <a className={`${ROW} pl-2 text-dim`} href={linkToFile(pc, pane.id, above)}><FolderIcon size={16} className="flex-none" />{t.folderAbove}</a>}
      <Entries pc={pc} pane={pane} folder={folder} depth={0} />
    </div>
  </Frame>;
}

const parentOf = (path: string): string | null => /^(.*[\\/])[^\\/]+[\\/]?$/.exec(path)?.[1] ?? null;

function Entries({ pc, pane, folder: { path, entries, cut }, depth }: Pick<BoxProps, "pc" | "pane"> & { folder: Folder; depth: number }) {
  const at = path.includes("\\") ? "\\" : "/", room = { paddingLeft: `${.5 + depth}rem` };
  if (entries.length === 0) return <p className="py-1 text-sm text-dim" style={room}>{t.emptyFolder}</p>;
  return <ul>{entries.map(({ name, folder }) => {
    const whole = `${path.replace(/[\\/]$/, "")}${at}${name}`;
    return <li key={name}>{folder ? <Branch pc={pc} pane={pane} path={whole} depth={depth} /> : <a className={ROW} style={room} href={linkToFile(pc, pane.id, whole)}><i className="w-3.5 flex-none" /><FileText size={16} className="flex-none text-dim" /><span className="truncate">{name}</span></a>}</li>;
  })}{cut && <li className="py-1 text-sm text-dim" style={room}>{t.andMore}</li>}</ul>;
}

/** A folder that opens in its place. */
function Branch({ pc, pane, path, depth }: Pick<BoxProps, "pc" | "pane"> & { path: string; depth: number }) {
  const [open, setOpen] = useState(false), [folder, setFolder] = useState<Folder | string | null>(null), live = pc.connection === "live";
  useEffect(() => {
    if (!open) return;
    const stop = new AbortController();
    read(pc.address, pane.id, path, stop.signal).then((opened) => setFolder(opened.kind === "folder" ? opened.folder : opened.kind === "none" ? opened.why : "failed"), () => { if (!stop.signal.aborted) setFolder("connection"); });
    return () => stop.abort();
  }, [open, pc.address, pane.id, pane.status, path, live]);
  const Turn = open ? ChevronDown : ChevronRight, Icon = open ? FolderOpen : FolderIcon;
  return <>
    <button type="button" className={ROW} style={{ paddingLeft: `${.5 + depth}rem` }} aria-expanded={open} onClick={() => setOpen(!open)}><Turn size={14} className="flex-none text-dim" /><Icon size={16} className="flex-none text-dim" /><span className="truncate">{nameOf(path)}</span></button>
    {open && (typeof folder === "string" ? <p className="py-1 text-sm text-dim" style={{ paddingLeft: `${1.5 + depth}rem` }}>{t.noFile[folder as keyof typeof t.noFile] ?? t.noFile.failed}</p> : folder && <Entries pc={pc} pane={pane} folder={folder} depth={depth + 1} />)}
  </>;
}
