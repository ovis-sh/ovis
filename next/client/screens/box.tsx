import { ChevronLeft } from "lucide-react";
import { useEffect } from "react";
import { Awaited } from "../awaited.tsx";
import { Helps } from "../away.tsx";
import { fixed } from "../box/files.ts";
import { change, placeOf, withOpen } from "../box/open.ts";
import { cameFrom, go } from "../go.ts";
import { later } from "../later.ts";
import type { ScreenProps } from "../main.tsx";
import { TOOL, useNarrow } from "../parts.tsx";
import { linkTo, paneOf, troubleAt, whyNone, workspacesOf } from "../pcs.ts";
import { HOME } from "../way.ts";
import { t } from "../words.ts";

const useBoxes = later(() => import("../box/boxes.tsx"));

/** The box that its address names: alone on a phone, and on a PC beside its pane, whose address it then takes. */
export function BoxScreen({ pcs, at, path, covered }: ScreenProps) {
  const pc = pcs.find(({ address }) => address === at["pc"]), pane = pc && paneOf(pc, at["pane"]!);
  const place = placeOf(HOME + path), boxes = useBoxes(), narrow = useNarrow();
  // the file it was opened for, wherever the pane goes: a save must not reach one of the same name in its next folder.
  // Where the pane is now is known only of a PC that is connected
  const there = place && pane && fixed(pane, place.at), whole = there === place?.at || pc?.connection === "live" ? there : undefined;
  const workspace = pane && workspacesOf(pc).find(({ panes }) => panes.includes(pane.id)), beside = !narrow && place && whole && workspace && `${pc.address}|${workspace.id}`;
  useEffect(() => {
    if (!beside) return;
    change(beside, (all) => withOpen(all, { pane: pane.id, at: whole }));
    go(linkTo(pc, place.pane), true);
  }, [beside]);
  useEffect(() => { if (narrow && !covered && pc && place && whole && whole !== place.at) go(linkTo(pc, place.pane, whole), true); }, [narrow, covered, whole]);
  if (!place || !pc || !pane || !boxes || beside) return <main className="grid h-full place-items-center bg-panel p-8 text-center text-dim">{!place ? t.gone : pc && pane ? <Awaited part={useBoxes} /> : <span>{whyNone(pcs, pc)} {pc && <Helps pc={troubleAt(pcs, pc).at} />}</span>}</main>;
  // back to what was there before: the chat, or the folder it was opened from
  return <main className="h-full min-w-0 bg-panel wide:pt-safe"><boxes.Box pc={pc} pane={pane} at={whole ?? place.at} ends={{
    before: <a className={`back ${TOOL}`} href={cameFrom() ?? linkTo(pc, pane.id)} aria-label={t.back} title={t.back}><ChevronLeft size={20} /></a>, show: (at) => go(linkTo(pc, pane.id, at), true),
  }} /></main>;
}
