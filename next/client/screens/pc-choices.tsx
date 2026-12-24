import { ArrowDownAZ, EyeOff, Pencil, Plug, Plus, Trash2, Unplug } from "lucide-react";
import { type ReactNode, useLayoutEffect, useState } from "react";
import { leave } from "../go.ts";
import type { Choice } from "../more.tsx";
import type { PcView } from "../pc.ts";
import { canBegin, isOn, ownOf, pcOf, shownOf, tabsOf, workspacesOf } from "../pcs.ts";
import { refused } from "../refused.ts";
import { Rename } from "../rename.tsx";
import { hidePc } from "../settings.ts";
import { Sure } from "../sure.tsx";
import { fetch, HOME, isReached, screenAt } from "../way.ts";
import { t } from "../words.ts";
import { nameOf, treeOf } from "../workspaces.ts";
import { words } from "./menu-words.ts";
import { Failed, type Layout } from "./tabs.tsx";

/** What can be done with a PC, and what that asks. The PC the page belongs to keeps those behind it, and is told by today's address for it; one that this device reaches by itself is not among them. */
export function usePcChoices(pcs: readonly PcView[], layout: Layout): [choices: (pc: PcView) => Choice[], tell: (path: string, method: string, what?: object) => Promise<boolean>, asks: ReactNode] {
  const [asks, ask] = useState<{ pc: PcView; name?: string } | null>(null), [failed, setFailed] = useState<string | null>(null), [removed, setRemoved] = useState<string>();
  // whoever stands at one of its panes leaves once the list is told: until then those are still among what was looked at last, and one would be led back
  useLayoutEffect(() => {
    if (removed === undefined || (screenAt(location.href).startsWith(`${HOME}${removed}/`) && pcs.some(({ address }) => address === removed))) return;
    leave(removed);
    setRemoved(undefined);
  }, [removed, pcs]);
  /** Tells a PC something, and says why where it did not do so. */
  const tell = async (path: string, method: string, what?: object): Promise<boolean> => {
    setFailed(null);
    try {
      const answer = await fetch(path, { method, headers: { "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" }, ...what && { body: JSON.stringify(what) } });
      if (answer.ok) return true;
      setFailed(`${t.notDone} ${(await refused(await answer.json())).message}`);
    } catch { setFailed(t.maybeDone); }
    return false;
  };

  const pathOf = ({ id }: PcView): string => `/api/machines/${encodeURIComponent(id!)}`;
  const choices = (pc: PcView): Choice[] => {
    const own = workspacesOf(pc), byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }), shown = shownOf(pcs), begins = isOn(pc) && canBegin(pcs, pc), kept = !isReached(pc.address) && pc.way !== "hc" && !ownOf(pcs).watch;
    const inOrder = treeOf(own).map(({ workspace, under }) => [workspace, ...[...under].sort((a, b) => byName.compare(nameOf(a), nameOf(b)))]).sort(([a], [b]) => byName.compare(nameOf(a!), nameOf(b!))).flat();
    return [
      ...begins ? [
        { icon: Plus, label: words.newWorkspace, href: `${HOME}${pc.address}/new` },
        // where somebody else says which tab a terminal is in, there is no order to change here
        ...own.length > 1 && own.some((workspace) => tabsOf(pc, workspace).some((tab) => !tab.fixed)) ? [{ icon: ArrowDownAZ, label: words.sortWorkspaces, act: () => void layout.change({ do: "order_workspaces", workspaces: inOrder.map(({ id }) => id) }) }] : [],
      ] : [],
      ...kept ? [
        { ...begins && { part: "" }, icon: Pencil, label: words.rename, act: () => ask({ pc, name: pcOf(ownOf(pcs))?.others?.find(({ id }) => id === pc.id)?.name ?? pc.name }) },
        { icon: pc.cut ? Plug : Unplug, label: pc.cut ? words.connect : words.disconnect, act: () => void tell(pathOf(pc), "PATCH", { enabled: pc.cut === true }) },
      ] : [],
      ...pc.id !== null && shown.includes(pc) && shown.length > 1 ? [{ ...begins && !kept && { part: "" }, icon: EyeOff, label: words.hidePc, act: () => { leave(pc.address); hidePc(pc.id!, shown.map(({ id }) => id ?? "local")); } }] : [],
      ...kept ? [{ part: "", icon: Trash2, label: `${words.removePc}…`, ends: true as const, act: () => ask({ pc }) }] : [],
    ];
  };
  return [choices, tell, <>
    {failed !== null && <Failed why={failed} onClose={() => setFailed(null)} />}
    {asks?.name !== undefined && <Rename title={words.renamePc} label={words.pcName} save={words.save} name={asks.name} most={100} onName={(name) => void tell(pathOf(asks.pc), "PATCH", { name })} onClose={() => ask(null)} />}
    {asks && asks.name === undefined && <Sure title={words.removeWhat(asks.pc.name)} text={words.removes} yes={words.removePc} act={() => { ask(null); void tell(pathOf(asks.pc), "DELETE").then((done) => { if (done) setRemoved(asks.pc.address); }); }} onClose={() => ask(null)} />}
  </>];
}
