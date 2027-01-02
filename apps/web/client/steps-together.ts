import type { Workspace } from "../../../packages/wire/v1.ts";
import type { PcView } from "./pc.ts";
import { sameNamed } from "./same-named.ts";
import { type Branch, lastOf, viewed, workspaceAt } from "./workspaces.ts";

interface Stop { pc: PcView; workspace: Workspace }
/** A row of the list: of one that several share all workspaces in it, also folded away, and from its top the workspaces (`workspaceAt`) and the panes (`paneIn`) that it shows. */
export interface Row { several: readonly string[] | undefined; shows: readonly string[] }
export const paneIn = (key: string): string => `pane ${key}`;

const stopsOf = (those: readonly { pc: PcView; branch: Branch }[]): Stop[] => those.flatMap(({ pc, branch }) => [branch.workspace, ...branch.under].map((workspace) => ({ pc, workspace })));

/** Where the keys for the next workspace stop where those of one name stand together, over all PCs: as the list stands, `rows`, or without one in the order it would have. A row that is folded, or has its agents alone, is one stop, where one was last in any of it. */
export function stopsTogether(each: readonly { pc: PcView; branch: Branch }[], rows: readonly Row[] | null, isPinned: (one: { pc: PcView; branch: Branch }) => boolean, isHere: (one: Stop) => boolean): Stop[] {
  if (!rows) return sameNamed(each, ({ branch }) => branch.workspace, isPinned).flatMap(({ those }) => stopsOf(those));
  const all = stopsOf(each), last = viewed();
  const latest = (those: readonly Stop[]): Stop[] => [those.find(isHere) ?? last.map((key) => those.find((one) => holds(one, key))).find(Boolean) ?? those[0]].filter((one) => one !== undefined);
  return rows.flatMap(({ several, shows }) => {
    const drawnAt = ({ pc, workspace }: Stop): number => shows.indexOf(workspaceAt(pc, workspace));
    if (several === undefined) return all.filter((one) => drawnAt(one) >= 0).sort((a, b) => drawnAt(a) - drawnAt(b));
    // where the agent stands that would open, else the first of them
    const agentsAt = ({ pc, workspace }: Stop): number => {
      const opens = shows.indexOf(paneIn(`${pc.address}|${lastOf(pc.address, workspace.panes, last)}`));
      return opens >= 0 ? opens : shows.findIndex((key) => workspace.panes.some((id) => key === paneIn(`${pc.address}|${id}`)));
    };
    const placeIn = (one: Stop): number => drawnAt(one) >= 0 ? drawnAt(one) : agentsAt(one);
    // of those that show by their agents alone one is a stop, beside the worktrees
    const stops = [...all.filter((one) => drawnAt(one) >= 0), ...latest(all.filter((one) => drawnAt(one) < 0 && agentsAt(one) >= 0))].sort((a, b) => placeIn(a) - placeIn(b));
    return stops.length > 0 ? stops : latest(all.filter(({ pc, workspace }) => several.includes(workspaceAt(pc, workspace))));
  });
}
const holds = ({ pc, workspace }: Stop, key: string): boolean => workspace.panes.some((id) => key === `${pc.address}|${id}`);
