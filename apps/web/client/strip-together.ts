import type { PcView } from "./pc.ts";
import { sameNamed } from "./same-named.ts";
import { pinnedOn, stripPcs, type StripPc, type StripProject } from "./strip-groups.ts";

/** The projects of the folded strip where workspaces of one name are one, whichever PCs they are on: in the order of the open list, which has them so too. */
export function stripTogether(pcs: readonly PcView[], chosen?: string): StripPc[] {
  const rows = sameNamed(stripPcs(pcs, chosen).flatMap(({ projects }) => projects), ({ workspace }) => workspace, ({ pc, workspace }) => pinnedOn(pcs, pc).includes(workspace.id));
  return [{ projects: rows.map(({ key, those }): StripProject => {
    const [first] = those;
    return those.length === 1 ? first : { key: `together|${key}`, tag: key, workspace: first.workspace, under: those.flatMap(({ under }) => under), items: those.flatMap(({ items }) => items) };
  }) }];
}
