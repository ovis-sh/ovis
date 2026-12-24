import { ChevronLeft } from "lucide-react";
import { later } from "../later.ts";
import type { ScreenProps } from "../main.tsx";
import { TOOL } from "../parts.tsx";
import { linkTo, paneOf } from "../pcs.ts";
import { t } from "../words.ts";

const useBoxes = later(async () => ({ ...await import("../box/file.tsx"), ...await import("../box/folder.tsx") }));

/** A file, a folder or what changed, of the pane that its address names. */
export function BoxScreen({ pcs, at }: ScreenProps) {
  const pc = pcs.find(({ address }) => address === (at["pc"] === undefined ? "" : `/pc/${encodeURIComponent(at["pc"])}`)), pane = pc && paneOf(pc, at["pane"]!);
  const boxes = useBoxes();
  if (!pc || !pane || !boxes) return <main className="grid h-full place-items-center bg-panel p-8 text-center text-dim">{pcs[0]!.seen === null || (pc && pane) ? t.opening : t.gone}</main>;
  // back to what was there before: the chat, or the folder it was opened from
  const { from = linkTo(pc, pane.id) } = (history.state ?? {}) as { from?: string };
  const ends = { before: <a className={`back ${TOOL}`} href={from} aria-label={t.back} title={t.back}><ChevronLeft size={20} /></a> }, path = at["path"];
  return <main className="h-full min-w-0">{path === undefined ? <boxes.FolderBox pc={pc} pane={pane} ends={ends} /> : <boxes.FileBox key={path} pc={pc} pane={pane} at={path} ends={ends} />}</main>;
}
