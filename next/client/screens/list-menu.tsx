import { Bell, BellOff, Bot, ChevronDown, ChevronRight, FolderOpen, GitBranch, History, Pencil, Trash2, X } from "lucide-react";
import { useState } from "react";
import { panesIn } from "../../protocol/shape.ts";
import type { Mute, Tab, Workspace } from "../../protocol/v1.ts";
import { AskedMenu, type Subject, useAsked } from "../asked.tsx";
import type { PcView } from "../pc.ts";
import { linkToNew, paneOf, tabOf, tabsOf, workspacesOf } from "../pcs.ts";
import { Rename } from "../rename.tsx";
import { isReached } from "../way.ts";
import { t } from "../words.ts";
import { nameOf, treeOf } from "../workspaces.ts";
import { CloseWorkspace } from "./close.tsx";
import { DeleteWorktree } from "./delete-worktree.tsx";
import { words } from "./menu-words.ts";
import { toWorkspace } from "./moves.tsx";
import { usePcChoices } from "./pc-choices.tsx";
import { useLayout } from "./tabs.tsx";

/** The menu of a row of the list: a workspace, an agent or a PC. `isOpen` says whether the worktrees under a row show, and nothing while somebody looks for something. */
export function ListMenu({ pcs, chosen, isOpen, fold }: { pcs: readonly PcView[]; chosen: string | undefined; isOpen: ((pc: PcView, workspace: Workspace) => boolean) | undefined; fold: (key: string, open: boolean) => void }) {
  const [asked, close] = useAsked("pc", "workspace", "agent"), [renamed, rename] = useState<Tab | Workspace | null>(null), [closes, setCloses] = useState<string | null>(null), [deletes, setDeletes] = useState<string | null>(null);
  const [, kind, address, id = ""] = /^([a-z]+):([^|]*)\|(.*)$/s.exec(asked?.key ?? "") ?? [], key = `${address}|${id}`;
  const pc = pcs.find((one) => one.address === address), pane = pc && kind === "agent" ? paneOf(pc, id) : undefined;
  const workspace = pc && workspacesOf(pc).find((one) => pane ? one.panes.includes(pane.id) : one.id === id), tab = pc && pane && tabOf(pc, pane);
  const shown = chosen?.startsWith(`${address}|`) ? chosen.slice(address!.length + 1) : undefined, layout = useLayout(pc, workspace, pc && shown !== undefined ? paneOf(pc, shown) : undefined);
  const [ofPc, tell, asksOfPc] = usePcChoices(pcs, layout);
  const under = pc && workspace ? treeOf(workspacesOf(pc)).find((branch) => branch.workspace === workspace)?.under ?? [] : [], open = pc && workspace && isOpen?.(pc, workspace);

  const subject = (): Subject | null => {
    if (!pc) return null;
    if (kind === "pc") return { title: pc.name, choices: ofPc(pc) };
    if (!workspace) return null;
    const begin = { icon: Bot, label: words.newAgentTab, href: linkToNew(pc, workspace.id) };
    if (kind === "workspace") return { title: nameOf(workspace), place: <span className="font-mono">{[workspace.branch, workspace.folder].filter(Boolean).join(" · ")}</span>, choices: [
      begin,
      // nor is it named here where somebody else says which tab a terminal is in
      ...workspace.loose || tabsOf(pc, workspace).every(({ fixed }) => fixed) ? [] : [{ icon: Pencil, label: words.renameWorkspace, act: () => rename(workspace) }],
      { icon: History, label: words.earlier, href: `${linkToNew(pc, workspace.id)}/earlier` },
      ...workspace.loose ? [] : [{ icon: X, label: under.length > 0 ? words.closeGroup : t.closeWorkspace, ends: true as const, act: () => setCloses(key) }],
      ...workspace.worktrees === "starts" ? [{ icon: GitBranch, label: words.newWorktree, href: `${linkToNew(pc, workspace.id)}/worktree` }, { icon: FolderOpen, label: words.openWorktree, href: `${linkToNew(pc, workspace.id)}/worktrees` }] : [],
      ...workspace.worktrees === "deletes" ? [{ icon: Trash2, label: words.deleteWorktree, ends: true as const, act: () => setDeletes(key) }] : [],
      ...under.length > 0 && open !== undefined ? [{ icon: open ? ChevronDown : ChevronRight, label: open ? words.fold : words.unfold, act: () => fold(key, !open) }] : [],
    ] };
    const panes = tab ? panesIn(tab.shape).length : 0;
    if (!pane) return null;
    // a PC calls for those behind it too, and knows each pane as today's Ovis does
    const itself = isReached(pc.address), mute = pane.agent ? [{ icon: pane.quiet ? Bell : BellOff, label: pane.quiet ? words.unmute : words.mute, act: () => void tell(`${itself ? pc.address : ""}/v1/mute`, "POST", { pane: pane.own ?? pane.id, on: !pane.quiet, ...!itself && { pc: pc.id! } } satisfies Mute) }] : [];
    const [next, ...rest] = [...tab ? toWorkspace(pc, layout, workspace, tab, pane.title) : [], begin, ...tab ? [
      { icon: Pencil, label: t.renameTab, act: () => rename(tab) },
      { icon: X, label: panes > 1 ? words.closePanes(panes) : t.closeTab, ends: true as const, act: () => layout.close(tab) },
    ] : []];
    return { title: pane.title, place: nameOf(workspace), choices: [...mute, { ...next!, ...mute.length > 0 && { part: "" } }, ...rest] };
  };
  return <>
    {asked?.open && <AskedMenu asked={asked} subject={subject()} onClose={close} />}
    {layout.said}
    {asksOfPc}
    {renamed && <Rename {...renamed.kind === "tab" ? { title: t.renameTab, label: words.tabName } : { title: words.renameWorkspace, label: words.workspaceName }} save={words.save} name={renamed.name ?? pane?.title ?? ""}
      onName={(name) => void layout.change(renamed.kind === "tab" ? { do: "name_tab", tab: renamed.id, name } : { do: "name_workspace", workspace: renamed.id, name })} onClose={() => rename(null)} />}
    {closes === key && pc && workspace && <CloseWorkspace key={key} {...{ pc, workspace, under, shown }} onClose={() => setCloses(null)} />}
    {deletes === key && pc && workspace && <DeleteWorktree key={key} {...{ pc, workspace, shown }} onClose={() => setDeletes(null)} />}
  </>;
}
