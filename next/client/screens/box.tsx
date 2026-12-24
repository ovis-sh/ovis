import { ChevronLeft } from "lucide-react";
import { useEffect } from "react";
import { fixed } from "../box/files.ts";
import { change, placeOf, withOpen } from "../box/open.ts";
import { cameFrom, go } from "../go.ts";
import { later } from "../later.ts";
import type { ScreenProps } from "../main.tsx";
import { TOOL, useNarrow } from "../parts.tsx";
import { linkTo, paneOf, workspacesOf } from "../pcs.ts";
import { t } from "../words.ts";

const useBoxes = later(() => import("../box/boxes.tsx"));

/** The box that its address names: alone on a phone, and on a PC beside its pane, whose address it then takes. */
export function BoxScreen({ pcs, at }: ScreenProps) {
  const pc = pcs.find(({ address }) => address === (at["pc"] === undefined ? "" : `/pc/${encodeURIComponent(at["pc"])}`)), pane = pc && paneOf(pc, at["pane"]!);
  const place = placeOf(location.pathname), boxes = useBoxes(), narrow = useNarrow();
  const workspace = pane && workspacesOf(pc).find(({ panes }) => panes.includes(pane.id)), beside = !narrow && place && workspace && `${pc.address}|${workspace.id}`;
  useEffect(() => {
    if (!beside) return;
    change(beside, (all) => withOpen(all, { pane: pane.id, at: fixed(pane, place.at) }));
    go(linkTo(pc, place.pane), true);
  }, [beside]);
  // the file it was opened for, wherever the pane goes: a save must not reach one of the same name in its next folder
  const whole = place && pane && fixed(pane, place.at);
  useEffect(() => { if (narrow && place && pane && whole && whole !== place.at) go(linkTo(pc!, place.pane, whole), true); }, [narrow, whole]);
  if (!place || !pc || !pane || !whole || !boxes || beside) return <main className="grid h-full place-items-center bg-panel p-8 text-center text-dim">{!place || (pcs[0]!.seen !== null && !(pc && pane)) ? t.gone : t.opening}</main>;
  // back to what was there before: the chat, or the folder it was opened from
  return <main className="h-full min-w-0"><boxes.Box pc={pc} pane={pane} at={whole} ends={{
    before: <a className={`back ${TOOL}`} href={cameFrom() ?? linkTo(pc, pane.id)} aria-label={t.back} title={t.back}><ChevronLeft size={20} /></a>, show: (at) => go(linkTo(pc, pane.id, at), true),
  }} /></main>;
}
