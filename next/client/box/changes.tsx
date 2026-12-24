import { ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import type { Changes } from "../../protocol/v1.ts";
import { TOOL } from "../parts.tsx";
import { t } from "../words.ts";
import { changesOf, folderOf, linkToFile, nameOf, patchOf } from "./files.ts";
import { type BoxProps, Note, PART_OF_SWITCH, ROW, Switch } from "./frame.tsx";

type Changed = Changes["files"][number];
/** Git's letter for what happened to a file, and its colour. */
const SIGNS: Record<Changed["what"], [letter: string, tint: string]> = {
  new: ["U", "bg-done-soft text-done"], added: ["A", "bg-done-soft text-done"], changed: ["M", "bg-working-soft text-working"], renamed: ["R", "bg-key text-dim"], deleted: ["D", "bg-blocked-soft text-blocked"], conflict: ["!", "bg-blocked-soft text-blocked"],
};

/** What changed in the pane's repository, now or since the branch began; each file opens in its place. */
export function ChangesList({ pc, pane }: Pick<BoxProps, "pc" | "pane">) {
  const [branch, setBranch] = useState(false), [found, setFound] = useState<{ of: boolean; changes: Changes | { why: string } } | null>(null);
  useEffect(() => {
    const stop = new AbortController();
    changesOf(pc.address, pane.id, branch, stop.signal).then((changes) => setFound({ of: branch, changes }), () => { if (!stop.signal.aborted) setFound((before) => before ?? { of: branch, changes: { why: "connection" } }); });
    return () => stop.abort();
  }, [branch, pc.address, pc.connection === "live", pane.id, pane.status]);
  const changes = found?.of === branch ? found.changes : null, files = changes && "files" in changes ? changes.files : null;
  const count = (which: "added" | "removed"): number => files?.reduce((sum, file) => sum + (file[which] ?? 0), 0) ?? 0;
  return <>
    <div className="flex flex-none flex-wrap items-center gap-2 border-b border-hair px-safe-3 py-2 text-sm">
      <Switch label={t.changes}>{[false, true].map((of) => <button key={String(of)} type="button" className={PART_OF_SWITCH} aria-pressed={branch === of} onClick={() => setBranch(of)}>{of ? t.wholeBranch : t.notCommitted}</button>)}</Switch>
      {files && <span className="ml-auto text-xs text-dim">{t.filesChanged(files.length)} <b className="font-medium text-done">+{count("added")}</b> <b className="font-medium text-blocked">−{count("removed")}</b></span>}
    </div>
    {!changes ? <Note>{t.opening}</Note> : !files ? <Note>{t.noFile[("why" in changes ? changes.why : "failed") as keyof typeof t.noFile] ?? t.noFile.failed}</Note>
      : files.length === 0 ? <Note>{t.nothingChanged}</Note>
      : <ul className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-safe-2 py-2 pb-safe">{files.map((file) => <ChangedFile key={file.path} pc={pc} pane={pane} changes={changes as Changes} file={file} />)}{(changes as Changes).cut && <li className="p-2 text-sm text-dim">{t.andMore}</li>}</ul>}
  </>;
}

function ChangedFile({ pc, pane, changes: { root, from }, file }: Pick<BoxProps, "pc" | "pane"> & { changes: Changes; file: Changed }) {
  const { path, what, added, removed } = file, [letter, tint] = SIGNS[what], href = linkToFile(pc, pane.id, `${root}/${path}`);
  const [open, setOpen] = useState(false), [patch, setPatch] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    const stop = new AbortController();
    patchOf(pc.address, pane.id, from, file, stop.signal).then(setPatch, (error: Error) => { if (!stop.signal.aborted) setPatch(`\n@@ ${t.noFile[error.message as keyof typeof t.noFile] ?? t.noFile.connection}`); });
    return () => stop.abort();
  }, [open, pc.address, pane.id, from, path, added, removed]);
  const row = <><b className={`grid size-5 flex-none place-items-center rounded-xs font-mono text-xs ${tint}`} title={t.what[what]}>{letter}</b><span className="flex min-w-0 flex-1 items-baseline gap-2"><span className="max-w-full flex-none truncate">{nameOf(path)}</span><small className="min-w-0 truncate font-mono text-xs text-dim">{folderOf(path)}</small></span>
    {added !== null && removed !== null && <span className="flex-none font-mono text-xs"><span className="text-done">+{added}</span> <span className="text-blocked">−{removed}</span></span>}</>;
  // of a new one all is new: the file itself says it best
  if (what === "new") return <li><a className={`${ROW} pl-2`} href={href}>{row}</a></li>;
  return <li>
    <div className="flex items-center"><button type="button" className={`${ROW} min-w-0 flex-1 pl-2`} aria-expanded={open} onClick={() => setOpen(!open)}>{row}</button>{what !== "deleted" && <a className={`${TOOL} text-dim`} href={href} aria-label={t.openFile(nameOf(path))} title={t.openFile(nameOf(path))}><ExternalLink size={14} /></a>}</div>
    {open && patch !== null && <Patch text={patch} />}
  </li>;
}

/** What Git writes of one file, without the lines that only name it. */
function Patch({ text }: { text: string }) {
  const start = text.search(/^@@/m), lines = (start < 0 ? text : text.slice(start)).replace(/\n$/, "").split("\n");
  return <pre className="mx-2 mb-2 max-h-[70vh] overflow-auto overscroll-x-contain rounded-lg border border-hair-strong bg-code py-1 text-sm/5"><code className="block w-max min-w-full">{lines.map((line, i) => (
    <span key={i} className={`block px-3 ${line.startsWith("@@") ? "text-dim" : line.startsWith("+") ? "bg-done-soft" : line.startsWith("-") ? "bg-blocked-soft" : ""}`}>{line || " "}</span>
  ))}</code></pre>;
}
