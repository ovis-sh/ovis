import { ChevronDown, ChevronRight, FileText, Folder as FolderIcon, FolderOpen } from "lucide-react";
import { useEffect, useState } from "react";
import type { Folder } from "../../protocol/v1.ts";
import { linkTo } from "../pcs.ts";
import { t } from "../words.ts";
import { ChangesList } from "./changes.tsx";
import { linkToFile, nameOf, read } from "./files.ts";
import { type BoxProps, Frame, PART_OF_SWITCH, ROW, Switch } from "./frame.tsx";

const HERE = "./.";

/** The files of a folder, or with no `folder` what changed in the pane's repository: today's two lists, one tap apart. */
export function FolderBox({ pc, pane, ends, folder }: BoxProps & { folder?: Folder }) {
  return <Frame icon={FolderOpen} name={nameOf(folder?.path ?? pane.folder)} {...ends} tools={<Switch label={t.files}>
    <a data-replace className={PART_OF_SWITCH} href={linkToFile(pc, pane.id, HERE)} aria-current={folder ? "page" : undefined}>{t.files}</a>
    <a data-replace className={PART_OF_SWITCH} href={linkTo(pc, pane.id, "changes")} aria-current={folder ? undefined : "page"}>{t.changes}</a>
  </Switch>}>
    {folder ? <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-safe-2 py-2 pb-safe">
      {parentOf(folder.path) && <a className={`${ROW} pl-2 text-dim`} href={linkToFile(pc, pane.id, parentOf(folder.path)!)}><FolderIcon size={16} className="flex-none" />{t.folderAbove}</a>}
      <Entries pc={pc} pane={pane} folder={folder} depth={0} />
    </div> : <ChangesList pc={pc} pane={pane} />}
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
  const [open, setOpen] = useState(false), [folder, setFolder] = useState<Folder | string | null>(null);
  useEffect(() => {
    if (!open) return;
    const stop = new AbortController();
    read(pc.address, pane.id, path, stop.signal).then((opened) => setFolder(opened.kind === "folder" ? opened.folder : opened.kind === "none" ? opened.why : "failed"), () => { if (!stop.signal.aborted) setFolder("connection"); });
    return () => stop.abort();
  }, [open, pc.address, pane.id, pane.status, path]);
  const Turn = open ? ChevronDown : ChevronRight, Icon = open ? FolderOpen : FolderIcon;
  return <>
    <button type="button" className={ROW} style={{ paddingLeft: `${.5 + depth}rem` }} aria-expanded={open} onClick={() => setOpen(!open)}><Turn size={14} className="flex-none text-dim" /><Icon size={16} className="flex-none text-dim" /><span className="truncate">{nameOf(path)}</span></button>
    {open && (typeof folder === "string" ? <p className="py-1 text-sm text-dim" style={{ paddingLeft: `${1.5 + depth}rem` }}>{t.noFile[folder as keyof typeof t.noFile] ?? t.noFile.failed}</p> : folder && <Entries pc={pc} pane={pane} folder={folder} depth={depth + 1} />)}
  </>;
}
