import type { Pane, Workspace } from "../../../packages/wire/v1.ts";
import type { PcView } from "./pc.ts";
import { isGraph, listedOf, panesOf, pinsIn, shownOf } from "./pcs.ts";
import { pinnedFirst, treeOf } from "./workspaces.ts";

/** One pane in a project of the folded strip, with the workspace or worktree it stands in. */
export interface StripItem { pc: PcView; workspace: Workspace; pane: Pane; key: string }
/** A project of the folded strip: a workspace and its worktrees, with the panes they hold. `tag` gives it its colour, as in the open list. */
export interface StripProject { key: string; tag: string; /** That of one PC; none where several PCs have a part in it. */ pc?: PcView; workspace: Workspace; under: readonly Workspace[]; items: readonly StripItem[] }
/** A PC's projects in the folded strip, in the order of the open list; or those of all PCs, without one. */
export interface StripPc { pc?: PcView; projects: readonly StripProject[] }

export const pinnedOn = (pcs: readonly PcView[], pc: PcView): string[] => pinsIn(pcs).flatMap(({ on, kind, id }) => on === pc && kind === "workspace" ? [id] : []);

/**
 * Every shown PC's panes grouped by project (a workspace with its worktrees, pinned first),
 * matching the order and grouping of the open list. One with the graph of the OmO before it is there only for
 * who is in it (`chosen`), as the tabs count it only for them. Where workspaces of one name stand together, `stripTogether` has them so.
 */
export function stripPcs(pcs: readonly PcView[], chosen?: string): { pc: PcView; projects: readonly (StripProject & { pc: PcView })[] }[] {
  return shownOf(pcs).flatMap((pc) => {
    const projects = pinnedFirst(treeOf(listedOf(pc)), pinnedOn(pcs, pc)).map(({ workspace, under }) => ({
      key: `${pc.address}|${workspace.id}`, tag: workspace.id, pc, workspace, under,
      items: [workspace, ...under].flatMap((one) => panesOf(pc, one).map((pane): StripItem => ({ pc, workspace: one, pane, key: `${pc.address}|${pane.id}` })).filter(({ pane, key }, at) => !at || !isGraph(pane) || key === chosen)),
    }));
    return projects.length > 0 ? [{ pc, projects }] : [];
  });
}
